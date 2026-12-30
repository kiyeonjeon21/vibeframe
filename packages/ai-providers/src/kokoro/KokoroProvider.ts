import type { AICapability, AIProvider, ProviderConfig } from "../interface/types.js";
import { ensureModelFiles, type ModelDownloadEvent } from "../local-model/model-files.js";
import { ProviderError, isProviderError } from "../shared/errors.js";
import type { SpeechGenerator, SpeechRequest, SpeechResult, SpeechSynthesisOptions } from "../speech/contract.js";
import { splitSpeechText } from "../speech/split-text.js";
import { recordUsage } from "../usage/meter.js";
import { resolveCatalogModel } from "../video/models.js";
import { KOKORO_SAMPLE_RATE, openKokoroEngine, type KokoroEngine } from "./kokoro-engine.js";
import { KOKORO_VOICES, kokoroModel, type KokoroVoice } from "./kokoro-model.js";
import { encodeFloatWav } from "./wav.js";

/** American English, the best graded voice in the model card. */
export const KOKORO_DEFAULT_VOICE: KokoroVoice = "af_heart";

/**
 * The model hears at most 510 tokens, roughly 25 seconds of speech, and drops
 * the rest without a word, so long narration is spoken in chunks of whole
 * sentences and joined.
 */
export const KOKORO_MAX_CHUNK_CHARS = 300;

/** The voice to speak with. An unknown name is refused before anything is downloaded or loaded. */
function resolveKokoroVoice(voice: string = KOKORO_DEFAULT_VOICE): KokoroVoice {
  const known = KOKORO_VOICES.find((name) => name === voice.trim().toLowerCase());
  if (known) return known;
  throw new ProviderError({
    kind: "invalid-request",
    provider: "kokoro",
    message: `Unknown Kokoro voice "${voice}". Available voices: ${KOKORO_VOICES.join(", ")}.`,
  });
}

let enginePromise: Promise<KokoroEngine> | undefined;
let engineForTests: KokoroEngine | undefined;
/** Narrations made at the same time share one download. */
let preparing: Promise<unknown> = Promise.resolve();

/** Test-only: use a stand-in, so no model is downloaded or loaded. */
export function __setKokoroEngineForTests(engine: KokoroEngine | undefined): void {
  engineForTests = engine;
}

function loadEngine(voice: KokoroVoice, onDownload?: (event: ModelDownloadEvent) => void): Promise<KokoroEngine> {
  if (engineForTests) return Promise.resolve(engineForTests);
  const engine = preparing.then(async () => {
    await ensureModelFiles(kokoroModel(voice), onDownload);
    enginePromise ??= openKokoroEngine(() => {
      // The model died with its process; the next call loads a new one.
      enginePromise = undefined;
    });
    return enginePromise.catch((error: unknown) => {
      enginePromise = undefined;
      throw error;
    });
  });
  preparing = engine.catch(() => {});
  return engine;
}

/**
 * Local text-to-speech with Kokoro-82M (Apache 2.0): no key and no cost. The
 * first call downloads about 93 MB, and every new voice 0.5 MB.
 */
export class KokoroProvider implements AIProvider, SpeechGenerator {
  id = "kokoro";
  readonly speechProvider = "kokoro";
  name = "Kokoro (local)";
  description = "Local text-to-speech via Kokoro-82M (Apache 2.0)";
  capabilities: AICapability[] = ["text-to-speech"];
  iconUrl = "/icons/kokoro.svg";
  isAvailable = true;

  async initialize(_config: ProviderConfig): Promise<void> {
    // No configuration needed - the model lives on disk.
  }

  isConfigured(): boolean {
    return true;
  }

  async synthesize(request: SpeechRequest, options: SpeechSynthesisOptions = {}): Promise<SpeechResult> {
    const text = request.text;
    if (!text || !text.trim()) {
      throw new ProviderError({ kind: "invalid-request", provider: this.speechProvider, message: "Empty text" });
    }
    const model = resolveCatalogModel(this.speechProvider, "speech", request.model).id;
    const voice = resolveKokoroVoice(request.voice);
    try {
      const engine = await loadEngine(voice, options.onDownload);
      const parts: Float32Array[] = [];
      for (const chunk of splitSpeechText(text, KOKORO_MAX_CHUNK_CHARS)) {
        parts.push(await engine.speak(chunk, voice, request.speed ?? 1));
      }
      const samples = new Float32Array(parts.reduce((length, part) => length + part.length, 0));
      let offset = 0;
      for (const part of parts) {
        samples.set(part, offset);
        offset += part.length;
      }
      // Local and free; recorded so a narration reports a priced $0, not an unknown.
      recordUsage({ provider: this.speechProvider, kind: "speech", model, amount: { unit: "characters", count: text.length } });
      return {
        bytes: new Uint8Array(encodeFloatWav(samples, KOKORO_SAMPLE_RATE)),
        mimeType: "audio/wav",
        extension: "wav",
        model,
        characters: text.length,
      };
    } catch (error) {
      if (isProviderError(error)) throw error;
      throw new ProviderError({
        kind: "provider",
        provider: this.speechProvider,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export const kokoroProvider = new KokoroProvider();
