/** The Whisper program in a real child process and a real worker thread, with a stand-in for transformers.js. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openWhisperEngine } from "./whisper-engine.js";

const FAKE_TRANSFORMERS = `
export const env = { backends: { onnx: { wasm: {} } } };
export class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
export async function pipeline(task, name, options) {
  if (env.allowRemoteModels) throw new Error("must not go to the network");
  const asr = async (samples, options) => {
    // Prompt of 2 tokens, then 3 tokens; token i's attention is row i - 1.
    const [, , first, second] = asr.model._extract_token_timestamps({}, [], 1500, 0.02, 2).data;
    const [{ tokens, token_timestamps }] = asr.tokenizer._decode_asr([{ tokens: [7n], token_timestamps: [first] }], {});
    if (tokens.length !== token_timestamps.length) throw new Error("tokens without times");
    return { chunks: [{ text: " " + tokens.join() + ":" + samples.length, timestamp: [first, second] }, { text: " end", timestamp: [second, null] }] };
  };
  asr.processor = async (samples) => ({ input_features: samples });
  asr.tokenizer = { convert_tokens_to_ids: () => [3], _decode_asr: (parts) => parts };
  // Token 1 is English, 2 is Korean, 3 is "nobody speaks".
  asr.model = async ({ decoder_input_ids }) => ({
    logits: { data: Float32Array.from([-50, Math.log(0.1), Math.log(0.7), Math.log(0.2)]), start: decoder_input_ids.data[0] },
  });
  // As in 4.3.2: the rows after the prompt, each starting at its own number, and nothing past the audio.
  asr.model._extract_token_timestamps = (outputs, heads, frames, precision, prompt) => ({
    data: Float32Array.from([0, 1, 2, 3, 4], (row) => (row < prompt ? 0 : Math.min(row, frames))),
  });
  asr.model.generation_config = { decoder_start_token_id: 9, lang_to_id: { "<|en|>": 1, "<|ko|>": 2 } };
  return asr;
}
`;

let dir: string;
let entry: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-whisper-engine-"));
  writeFileSync(join(dir, "transformers.mjs"), FAKE_TRANSFORMERS);
  entry = pathToFileURL(join(dir, "transformers.mjs")).href;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.each(["child process", "worker thread"])("openWhisperEngine in a %s", (where) => {
  const runtime = () => ({ entry, ...(where === "worker thread" ? { wasmPaths: "file:///wasm/" } : {}) });

  it("reads the language and whether anybody speaks from the model's first step", async () => {
    const engine = await openWhisperEngine(() => {}, runtime());
    const impression = await engine.listen(new Float32Array(10));
    expect(impression.language).toBe("ko");
    expect(impression.languageProbability).toBeCloseTo(0.7);
    expect(impression.noSpeechProbability).toBeCloseTo(0.2);
  });

  it("returns timed chunks, and refuses a language the model does not know", async () => {
    const engine = await openWhisperEngine(() => {}, runtime());
    // The words are split with the language known (token 1), and the first has the time of the last prompt row, not of its own.
    expect(await engine.transcribe(new Float32Array(3200), "en")).toEqual([
      { text: " 1,7:3200", start: 1, end: 2 },
      { text: " end", start: 2, end: undefined },
    ]);
    // One frame of audio: nothing is found in the padding.
    expect((await engine.transcribe(new Float32Array(16), "en"))[0]).toMatchObject({ start: 1, end: 1 });
    await expect(engine.transcribe(new Float32Array(16), "xx")).rejects.toMatchObject({
      kind: "invalid-request",
      message: expect.stringContaining('language "xx"'),
    });
  });

  it("rejects when the runtime cannot be imported", async () => {
    await expect(openWhisperEngine(() => {}, { entry: `${entry}.missing` })).rejects.toThrow(/Cannot find module/);
  });
});
