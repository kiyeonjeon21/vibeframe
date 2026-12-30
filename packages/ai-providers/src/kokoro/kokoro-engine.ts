import { join } from "node:path";

import { modelDirName, modelRoot } from "../local-model/model-files.js";
import { OPEN_TRANSFORMERS, findTransformers, openModel, type TransformersRuntime } from "../local-model/transformers.js";
import { kokoroModel, type KokoroVoice } from "./kokoro-model.js";
import { phonemize } from "./phonemize.js";

export const KOKORO_SAMPLE_RATE = 24_000;

/** The loaded model. */
export interface KokoroEngine {
  /** One passage of at most about 25 seconds, as mono samples at {@link KOKORO_SAMPLE_RATE}. */
  speak(text: string, voice: KokoroVoice, speed: number): Promise<Float32Array>;
}

const KOKORO_PROGRAM = `
${OPEN_TRANSFORMERS}
// A voice is one 256-number style for each length of input, up to 510 tokens.
const STYLE_SIZE = 256;
let tf, espeak, model, tokenizer, voiceDir;
const voices = new Map();
export default () => ({
  async load({ name, voices, phonemizer, ...runtime }) {
    voiceDir = voices;
    espeak = (await import(phonemizer)).phonemize;
    tf = await openTransformers(runtime);
    model = await tf.StyleTextToSpeech2Model.from_pretrained(name, { dtype: "q8" });
    tokenizer = await tf.AutoTokenizer.from_pretrained(name);
  },
  async phonemes({ texts, language }) {
    const spoken = [];
    for (const text of texts) spoken.push((await espeak(text, language)).join(" "));
    return spoken;
  },
  async speak({ phonemes, voice, speed }) {
    if (!voices.has(voice)) {
      const bytes = await readFile(voiceDir + "/" + voice + ".bin");
      voices.set(voice, new Float32Array(new Uint8Array(bytes).buffer));
    }
    const { input_ids } = tokenizer(phonemes, { truncation: true });
    const row = Math.min(Math.max(input_ids.dims.at(-1) - 2, 0), 509);
    const style = voices.get(voice).slice(row * STYLE_SIZE, (row + 1) * STYLE_SIZE);
    const { waveform } = await model({
      input_ids,
      style: new tf.Tensor("float32", style, [1, STYLE_SIZE]),
      speed: new tf.Tensor("float32", [speed], [1]),
    });
    return new Float32Array(waveform.data);
  },
});
`;

/** Load the model from disk. `onClosed` reports that it ended and a new one is needed. */
export async function openKokoroEngine(
  onClosed: () => void,
  runtime: TransformersRuntime = findTransformers("kokoro", "Local Kokoro narration", "set GOOGLE_API_KEY or ELEVENLABS_API_KEY to use a cloud voice"),
): Promise<KokoroEngine> {
  const name = modelDirName(kokoroModel("af_heart"));
  const host = await openModel(KOKORO_PROGRAM, runtime, { name, voices: join(modelRoot(), name, "voices") }, { label: "Kokoro", onClosed });
  const espeak = (texts: string[], language: string) => host.call<string[]>("phonemes", { texts, language });
  return {
    async speak(text, voice, speed) {
      const phonemes = await phonemize(text, voice.startsWith("a") ? "american" : "british", espeak);
      return host.call<Float32Array>("speak", { phonemes, voice, speed });
    },
  };
}
