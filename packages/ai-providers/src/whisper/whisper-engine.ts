import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import nodePath, { join, sep, type PlatformPath } from "node:path";
import { pathToFileURL } from "node:url";

import { modelDirName, modelRoot } from "../local-model/model-files.js";
import { openModelProcess, openModelWorker } from "../local-model/model-host.js";
import { ProviderError } from "../shared/errors.js";
import { WHISPER_MODEL } from "./whisper-model.js";

/** A piece of text as Whisper times it: a word with the space before it, if its language uses spaces. */
export interface WhisperChunk {
  text: string;
  start: number;
  /** Missing for a last word that runs into the end of the audio. */
  end?: number;
}

/** What Whisper makes of audio before writing anything down. */
export interface WhisperImpression {
  /** The two-letter code of the most likely language. */
  language: string;
  /** 0-1. */
  languageProbability: number;
  /** 0-1: how likely it is that nobody speaks. */
  noSpeechProbability: number;
}

/** The loaded model. Audio is at most 30 seconds of 16 kHz mono samples. */
export interface WhisperEngine {
  listen(samples: Float32Array): Promise<WhisperImpression>;
  transcribe(samples: Float32Array, language: string): Promise<WhisperChunk[]>;
}

const UNSUPPORTED_LANGUAGE = "UNSUPPORTED_LANGUAGE";

const WHISPER_PROGRAM = `
import { readFile } from "node:fs/promises";
let tf, asr;
export default () => ({
  async load({ entry, root, name, wasmPaths }) {
    const module = await import(entry);
    tf = module.pipeline ? module : module.default;
    const { env } = tf;
    // The files are already on disk, checked against their pinned hashes.
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.useBrowserCache = false;
    env.useFSCache = false;
    env.localModelPath = root;
    if (wasmPaths) {
      env.backends.onnx.wasm.wasmPaths = wasmPaths;
      // The web build has no file access of its own.
      env.useCustomCache = true;
      env.customCache = {
        match: (path) => readFile(path).then((bytes) => new Response(bytes), () => undefined),
        put: async () => {},
      };
    }
    asr = await tf.pipeline("automatic-speech-recognition", name, { dtype: "q8", device: "cpu" });
  },
  async listen({ samples }) {
    // Whisper's first token after "start of transcript" is the language, or "nobody speaks".
    const { decoder_start_token_id: start, lang_to_id: ids } = asr.model.generation_config;
    const { input_features } = await asr.processor(samples);
    const { logits } = await asr.model({
      input_features,
      decoder_input_ids: new tf.Tensor("int64", [BigInt(start)], [1, 1]),
    });
    const max = logits.data.reduce((a, b) => Math.max(a, b), -Infinity);
    const total = logits.data.reduce((sum, value) => sum + Math.exp(value - max), 0);
    const probability = (id) => Math.exp(logits.data[id] - max) / total;
    const [token, id] = Object.entries(ids).reduce((a, b) => (logits.data[b[1]] > logits.data[a[1]] ? b : a));
    const [noSpeechId] = asr.tokenizer.model.convert_tokens_to_ids(["<|nocaptions|>"]);
    return {
      language: token.slice(2, -2),
      languageProbability: probability(id),
      noSpeechProbability: probability(noSpeechId),
    };
  },
  async transcribe({ samples, language }) {
    if (!("<|" + language + "|>" in asr.model.generation_config.lang_to_id)) {
      throw Object.assign(new Error("unknown language"), { code: "${UNSUPPORTED_LANGUAGE}" });
    }
    const { chunks } = await asr(samples, { language, task: "transcribe", return_timestamps: "word" });
    return chunks.map(({ text, timestamp: [start, end] }) => ({ text, start, end: end ?? undefined }));
  },
});
`;

/** A long-lived server gives the model's memory (about 2 GB) back after this long without work. */
const IDLE_MS = 60_000;

interface TransformersRuntime {
  /** URL of the module to import. */
  entry: string;
  /** Set for the web build, which runs on WASM. */
  wasmPaths?: string;
}

/**
 * Whether `file` is somewhere in `folder`. The two may be spelled
 * differently: with a symbolic link on the way, or on Windows with other
 * slashes, as Claude Desktop writes the extension's folder.
 */
export function isInsideFolder(folder: string, file: string, path: PlatformPath = nodePath): boolean {
  const real = (name: string) => {
    try {
      return realpathSync.native(name);
    } catch {
      return name;
    }
  };
  const way = path.relative(real(folder), real(file));
  return way !== "" && way !== ".." && !way.startsWith(".." + path.sep) && !path.isAbsolute(way);
}

/**
 * Find transformers.js: the copy kokoro-js brings, from this install, then
 * the workspace's, then the WASM build inside the Claude Desktop extension
 * (`VIBE_KOKORO_RUNTIME`).
 */
export function findTransformers(
  bundled = process.env.VIBE_KOKORO_RUNTIME?.trim(),
  origins = [import.meta.url, join(process.cwd(), "package.json"), ...(bundled ? [join(bundled, "package.json")] : [])]
): TransformersRuntime {
  for (const origin of origins) {
    let path: string;
    try {
      const kokoro = createRequire(origin).resolve("kokoro-js");
      path = createRequire(kokoro).resolve("@huggingface/transformers");
    } catch {
      continue;
    }
    const entry = pathToFileURL(path).href;
    if (!bundled || !isInsideFolder(bundled, path)) return { entry };
    return {
      entry,
      wasmPaths: pathToFileURL(join(bundled, "node_modules", "onnxruntime-web", "dist") + sep).href,
    };
  }
  throw new ProviderError({
    kind: "unsupported",
    provider: "local",
    message:
      "Local Whisper is unavailable: its engine (@huggingface/transformers, installed with kokoro-js) could not be found. " +
      "Install it with `npm i kokoro-js` in your workspace folder, or set ELEVENLABS_API_KEY to transcribe with ElevenLabs Scribe.",
  });
}

/** Load the model from disk. `onClosed` reports that it ended and a new one is needed. */
export async function openWhisperEngine(
  onClosed: () => void,
  runtime: TransformersRuntime = findTransformers()
): Promise<WhisperEngine> {
  const open = process.versions.electron ? openModelWorker : openModelProcess;
  const host = open(WHISPER_PROGRAM, { label: "Whisper", onClosed, idleMs: IDLE_MS });
  try {
    await host.call("load", { ...runtime, root: modelRoot(), name: modelDirName(WHISPER_MODEL) });
  } catch (error) {
    host.close(error as Error);
    throw error;
  }
  return {
    listen: (samples) => host.call("listen", { samples }),
    transcribe: (samples, language) =>
      host.call<WhisperChunk[]>("transcribe", { samples, language }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== UNSUPPORTED_LANGUAGE) throw error;
        throw new ProviderError({
          kind: "invalid-request",
          provider: "local",
          message: `Whisper does not know the language "${language}". Use a two-letter code such as en or ko, or leave it out to detect it.`,
        });
      }),
  };
}
