/** The Kokoro program in a real child process and a real worker thread, with stand-ins for transformers.js and eSpeak. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { modelDirName } from "../local-model/model-files.js";
import { openKokoroEngine } from "./kokoro-engine.js";
import { kokoroModel } from "./kokoro-model.js";

// One token per character, and two for start and end, as the real tokenizer.
const FAKE_TRANSFORMERS = `
export const env = { backends: { onnx: { wasm: {} } } };
export class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
export const AutoTokenizer = { from_pretrained: async () => (text) => ({ input_ids: { text, dims: [1, text.length + 2] } }) };
export const StyleTextToSpeech2Model = { from_pretrained: async (name, { dtype }) => {
  if (env.allowRemoteModels) throw new Error("must not go to the network");
  return async ({ input_ids, style, speed }) => ({
    waveform: { data: Float32Array.from([input_ids.text.length, style.data[0], style.data.length, speed.data[0]]) },
  });
} };
`;
const FAKE_PHONEMIZER = `export const phonemize = async (text, language) => [language === "en-us" ? text.toUpperCase() : text];`;

let dir: string;
let runtime: { entry: string; phonemizer: string };
const savedDir = process.env.VIBEFRAME_MODEL_DIR;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-kokoro-engine-"));
  process.env.VIBEFRAME_MODEL_DIR = dir;
  const url = (name: string, code: string) => {
    writeFileSync(join(dir, name), code);
    return pathToFileURL(join(dir, name)).href;
  };
  runtime = { entry: url("transformers.mjs", FAKE_TRANSFORMERS), phonemizer: url("phonemizer.mjs", FAKE_PHONEMIZER) };
  const voices = join(dir, modelDirName(kokoroModel("af_heart")), "voices");
  mkdirSync(voices, { recursive: true });
  // Row n of a voice holds the number n.
  writeFileSync(join(voices, "af_heart.bin"), new Uint8Array(Float32Array.from({ length: 510 * 256 }, (_, i) => Math.floor(i / 256)).buffer));
});
afterAll(() => {
  if (savedDir === undefined) delete process.env.VIBEFRAME_MODEL_DIR;
  else process.env.VIBEFRAME_MODEL_DIR = savedDir;
  rmSync(dir, { recursive: true, force: true });
});

describe.each(["child process", "worker thread"])("openKokoroEngine in a %s", (where) => {
  const engineRuntime = () => ({ ...runtime, ...(where === "worker thread" ? { wasmPaths: "file:///wasm/" } : {}) });

  it("gives the model the voice's style for the length of the input", async () => {
    const engine = await openKokoroEngine(() => {}, engineRuntime());
    expect(await engine.speak("Hello", "af_heart", 1.5)).toEqual(Float32Array.from([5, 5, 256, 1.5]));
    expect(await engine.speak("a".repeat(600), "af_heart", 1)).toEqual(Float32Array.from([600, 509, 256, 1]));
  });

  it("rejects when the engine cannot be imported", async () => {
    await expect(openKokoroEngine(() => {}, { ...engineRuntime(), entry: `${runtime.entry}.missing` })).rejects.toThrow(/Cannot find module/);
  });
});
