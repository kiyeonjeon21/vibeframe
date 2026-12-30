import { modelDirName } from "../local-model/model-files.js";
import { OPEN_TRANSFORMERS, findTransformers, openModel, type TransformersRuntime } from "../local-model/transformers.js";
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

/** Samples per encoder frame: 20 ms at 16 kHz. */
const SAMPLES_PER_FRAME = 320;
/** The model's output limit of 448 tokens, less the start, language, task and timestamp tokens. */
const MAX_NEW_TOKENS = 444;

const WHISPER_PROGRAM = `
${OPEN_TRANSFORMERS}
let tf, asr, frames, languageToken;
export default () => ({
  async load({ name, ...runtime }) {
    tf = await openTransformers(runtime);
    asr = await tf.pipeline("automatic-speech-recognition", name, { dtype: "q8" });
    // This version gives every word the time of the next one: it skips one
    // row too many of the attention, whose row i is about token i + 1
    // (https://github.com/huggingface/transformers.js/pull/1809).
    // It also looks for words in the padding after the audio.
    const extract = asr.model._extract_token_timestamps.bind(asr.model);
    asr.model._extract_token_timestamps = (outputs, heads, numFrames, precision, promptLength) => {
      const times = extract(outputs, heads, frames, precision, promptLength - 1);
      times.data.copyWithin(promptLength, promptLength - 1);
      return times;
    };
    // It also cuts the language off the output, and then takes a sentence
    // without spaces (Japanese, Chinese, Thai) for one word.
    const decode = asr.tokenizer._decode_asr.bind(asr.tokenizer);
    asr.tokenizer._decode_asr = (parts, options) => {
      for (const part of parts) {
        part.tokens.unshift(languageToken);
        part.token_timestamps.unshift(0);
      }
      return decode(parts, options);
    };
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
    const [noSpeechId] = asr.tokenizer.convert_tokens_to_ids(["<|nocaptions|>"]);
    return {
      language: token.slice(2, -2),
      languageProbability: probability(id),
      noSpeechProbability: probability(noSpeechId),
    };
  },
  async transcribe({ samples, language }) {
    languageToken = asr.model.generation_config.lang_to_id["<|" + language + "|>"];
    if (languageToken === undefined) {
      throw Object.assign(new Error("unknown language"), { code: "${UNSUPPORTED_LANGUAGE}" });
    }
    frames = Math.max(1, Math.floor(samples.length / ${SAMPLES_PER_FRAME}));
    const { chunks } = await asr(samples, {
      language,
      task: "transcribe",
      return_timestamps: "word",
      // Also keeps it to one pass: a second one would run over the padding.
      max_new_tokens: ${MAX_NEW_TOKENS},
    });
    return chunks.map(({ text, timestamp: [start, end] }) => ({ text, start, end: end ?? undefined }));
  },
});
`;

/** A long-lived server gives the model's memory (about 2 GB) back after this long without work. */
const IDLE_MS = 60_000;

/** Load the model from disk. `onClosed` reports that it ended and a new one is needed. */
export async function openWhisperEngine(
  onClosed: () => void,
  runtime: TransformersRuntime = findTransformers("local", "Local Whisper", "set ELEVENLABS_API_KEY to transcribe with ElevenLabs Scribe")
): Promise<WhisperEngine> {
  const host = await openModel(WHISPER_PROGRAM, runtime, { name: modelDirName(WHISPER_MODEL) }, { label: "Whisper", onClosed, idleMs: IDLE_MS });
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
