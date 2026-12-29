import { openModelProcess } from "../local-model/model-host.js";
import type { KokoroFactory, KokoroLoadOptions, KokoroModel } from "./runtime-types.js";
import { encodeFloatWav } from "./wav.js";

const KOKORO_PROGRAM = `
let KokoroTTS, model;
export default (progress) => ({
  async import({ entry }) {
    ({ KokoroTTS } = await import(entry));
    if (!KokoroTTS) throw new Error("kokoro-js has no KokoroTTS export");
  },
  async load({ modelId, options }) {
    model = await KokoroTTS.from_pretrained(modelId, { ...options, progress_callback: progress });
  },
  async generate({ text, options }) {
    const speech = await model.generate(text, options);
    return { audio: speech.audio, sampling_rate: speech.sampling_rate };
  },
});
`;

/**
 * Import kokoro-js from `entryUrl` in a child process. Rejects with the
 * import's own error (its `code` included) when kokoro-js cannot load there.
 * `onClosed` reports that a working child died and a new one is needed.
 */
export async function openKokoroProcess(entryUrl: string, onClosed: () => void): Promise<KokoroFactory> {
  const host = openModelProcess(KOKORO_PROGRAM, { label: "Kokoro", onClosed });
  const orClose = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      // Never became usable; the caller already has the error.
      host.close(error as Error);
      throw error;
    }
  };
  await orClose(host.call("import", { entry: entryUrl }));

  return {
    async from_pretrained(modelId: string, options: KokoroLoadOptions = {}): Promise<KokoroModel> {
      const { progress_callback, ...plainOptions } = options;
      host.onProgress = progress_callback;
      await orClose(host.call("load", { modelId, options: plainOptions }));
      return {
        async generate(text, voiceOptions) {
          const speech = await host.call<{ audio: Float32Array; sampling_rate: number }>("generate", {
            text,
            options: voiceOptions,
          });
          return {
            ...speech,
            toWav: () => new Uint8Array(encodeFloatWav(speech.audio, speech.sampling_rate)).buffer,
          };
        },
      };
    },
  };
}
