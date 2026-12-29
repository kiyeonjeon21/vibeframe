/** The Whisper program in a real child process and a real worker thread, with a stand-in for transformers.js. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findTransformers, isInsideFolder, openWhisperEngine } from "./whisper-engine.js";

const FAKE_TRANSFORMERS = `
export const env = { backends: { onnx: { wasm: {} } } };
export class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
export async function pipeline(task, name, options) {
  if (env.allowRemoteModels) throw new Error("must not go to the network");
  const asr = async (samples, options) => ({
    chunks: [{ text: " " + options.language + samples.length, timestamp: [0, 0.5] }, { text: " end", timestamp: [0.5, null] }],
  });
  asr.processor = async (samples) => ({ input_features: samples });
  asr.tokenizer = { model: { convert_tokens_to_ids: () => [3] } };
  // Token 1 is English, 2 is Korean, 3 is "nobody speaks".
  asr.model = async ({ decoder_input_ids }) => ({
    logits: { data: Float32Array.from([-50, Math.log(0.1), Math.log(0.7), Math.log(0.2)]), start: decoder_input_ids.data[0] },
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

describe("isInsideFolder", () => {
  it("compares folders, not spellings, on Windows", () => {
    // As Claude Desktop fills in "${__dirname}/server/kokoro-runtime".
    const folder = "C:\\Users\\k\\AppData\\Claude Extensions\\vibeframe/server/kokoro-runtime";
    const file = "C:\\Users\\k\\AppData\\Claude Extensions\\vibeframe\\server\\kokoro-runtime\\node_modules\\t.js";
    expect(isInsideFolder(folder, file, win32)).toBe(true);
    expect(isInsideFolder(folder.toLowerCase(), file, win32)).toBe(true);
    expect(isInsideFolder(folder, "C:\\Users\\k\\node_modules\\t.js", win32)).toBe(false);
    expect(isInsideFolder(folder, "D:\\node_modules\\t.js", win32)).toBe(false);
  });

  it("does not take a longer name for a folder inside", () => {
    expect(isInsideFolder("/ext/runtime", "/ext/runtime/a.js", posix)).toBe(true);
    expect(isInsideFolder("/ext/runtime/", "/ext/runtime/..a/b.js", posix)).toBe(true);
    expect(isInsideFolder("/ext/runtime", "/ext/runtime-old/a.js", posix)).toBe(false);
    expect(isInsideFolder("/ext/runtime", "/ext/runtime", posix)).toBe(false);
  });
});

describe("findTransformers", () => {
  it("uses the extension's WASM files when its folder is reached through a link", () => {
    const real = join(dir, "real-runtime");
    for (const name of ["kokoro-js", "@huggingface/transformers"]) {
      mkdirSync(join(real, "node_modules", name), { recursive: true });
      writeFileSync(join(real, "node_modules", name, "package.json"), JSON.stringify({ name, main: "index.js" }));
      writeFileSync(join(real, "node_modules", name, "index.js"), "");
    }
    const link = join(dir, "linked-runtime");
    symlinkSync(real, link, "junction");

    const found = findTransformers(link, [join(link, "package.json")]);
    expect(found.entry).toBe(pathToFileURL(join(realpathSync(real), "node_modules/@huggingface/transformers/index.js")).href);
    expect(found.wasmPaths).toBe(pathToFileURL(join(link, "node_modules/onnxruntime-web/dist/")).href);
    expect(findTransformers(undefined, [join(link, "package.json")]).wasmPaths).toBeUndefined();
  });
});

describe.each(["child process", "worker thread"])("openWhisperEngine in a %s", (where) => {
  // Under Electron there is no Node to spawn, so a worker runs it.
  beforeAll(() => {
    if (where === "worker thread") Object.defineProperty(process.versions, "electron", { value: "30", configurable: true });
  });
  afterAll(() => {
    if (where === "worker thread") delete (process.versions as Record<string, string>).electron;
  });

  it("reads the language and whether anybody speaks from the model's first step", async () => {
    const engine = await openWhisperEngine(() => {}, { entry });
    const impression = await engine.listen(new Float32Array(10));
    expect(impression.language).toBe("ko");
    expect(impression.languageProbability).toBeCloseTo(0.7);
    expect(impression.noSpeechProbability).toBeCloseTo(0.2);
  });

  it("returns timed chunks, and refuses a language the model does not know", async () => {
    const engine = await openWhisperEngine(() => {}, { entry });
    expect(await engine.transcribe(new Float32Array(16), "en")).toEqual([
      { text: " en16", start: 0, end: 0.5 },
      { text: " end", start: 0.5, end: undefined },
    ]);
    await expect(engine.transcribe(new Float32Array(16), "xx")).rejects.toMatchObject({
      kind: "invalid-request",
      message: expect.stringContaining('language "xx"'),
    });
  });

  it("rejects when the runtime cannot be imported", async () => {
    await expect(openWhisperEngine(() => {}, { entry: `${entry}.missing` })).rejects.toThrow(/Cannot find module/);
  });
});
