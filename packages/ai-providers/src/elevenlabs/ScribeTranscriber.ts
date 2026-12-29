/**
 * ElevenLabs Scribe speech-to-text behind the transcription contract.
 *
 * Scribe returns one flat token list (`words[]`) of words, the spacing
 * between them, and tagged audio events, each with its own timing. The
 * contract also promises segments, which Scribe does not send, so they are
 * built from the words (transcription/tokens.ts).
 */

import type { ProviderConfig } from "../interface/types.js";
import { ProviderError } from "../shared/errors.js";
import { providerRequest } from "../shared/http.js";
import { audioFilename, type Transcriber, type Transcript, type TranscriptionRequest } from "../transcription/contract.js";
import { segmentsFromTokens, wordsFromTokens, type TranscriptToken } from "../transcription/tokens.js";
import { recordTranscriptionUsage } from "../usage/audio-duration.js";
import { resolveCatalogModel } from "../video/models.js";

interface ScribeResponse {
  text: string;
  language_code?: string;
  words?: TranscriptToken[];
  /** Billed length of the upload. */
  audio_duration_secs?: number;
}

/** ElevenLabs Scribe (`POST /v1/speech-to-text`). */
export class ScribeTranscriber implements Transcriber {
  readonly transcriptionProvider = "elevenlabs";

  /** The upload limit the speech-to-text overview documents (the API reference allows 5 GB). */
  private static readonly MAX_BYTES = 3 * 1024 * 1024 * 1024;

  private apiKey?: string;
  private baseUrl = "https://api.elevenlabs.io/v1";

  async initialize(config: ProviderConfig): Promise<void> {
    this.apiKey = config.apiKey;
    if (config.baseUrl) this.baseUrl = config.baseUrl;
  }

  async transcribeAudio(request: TranscriptionRequest): Promise<Transcript> {
    if (!this.apiKey) {
      throw new ProviderError({ kind: "auth", provider: this.transcriptionProvider, message: "ElevenLabs API key not configured for Scribe" });
    }
    if (request.audio.byteLength > ScribeTranscriber.MAX_BYTES) {
      throw new ProviderError({
        kind: "invalid-request",
        provider: this.transcriptionProvider,
        message: `Scribe takes audio up to 3 GB, not ${(request.audio.byteLength / 1024 ** 3).toFixed(1)} GB. Extract a lower-bitrate audio track first.`,
      });
    }
    const model = resolveCatalogModel(this.transcriptionProvider, "transcription", request.model).id;
    const granularity = request.granularity ?? "segment";

    const form = new FormData();
    form.append("model_id", model);
    form.append("file", new Blob([new Uint8Array(request.audio)]), request.filename ?? audioFilename(request.audio));
    // Segments are built from word timings, so words are always requested.
    form.append("timestamps_granularity", "word");
    // "(laughter)" tokens would otherwise land in captions and transcripts.
    form.append("tag_audio_events", "false");
    if (request.language) form.append("language_code", request.language);

    const response = await providerRequest(this.transcriptionProvider, `${this.baseUrl}/speech-to-text`, {
      method: "POST",
      headers: { "xi-api-key": this.apiKey },
      body: form,
    }, { timeoutMs: 30 * 60_000 });
    const data = (await response.json()) as ScribeResponse;
    const tokens = data.words ?? [];
    recordTranscriptionUsage({
      provider: this.transcriptionProvider,
      model,
      reportedSeconds: data.audio_duration_secs,
      audio: request.audio,
      lastTimestamp: Math.max(0, ...tokens.map((t) => t.end ?? 0)) || undefined,
    });
    return {
      text: data.text,
      language: data.language_code,
      model,
      segments: granularity === "segment" || granularity === "both" ? segmentsFromTokens(tokens) : undefined,
      words: granularity === "word" || granularity === "both" ? wordsFromTokens(tokens) : undefined,
    };
  }
}
