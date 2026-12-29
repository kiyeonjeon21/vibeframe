/**
 * Whisper on this computer, behind the transcription contract: no key, no
 * cost, and the audio is not sent anywhere.
 *
 * Four things the model gets wrong on its own are handled here:
 *   - It needs to be told the language, and otherwise writes everything as
 *     English, so the language is detected first.
 *   - It hears 30 seconds at a time, so longer audio is cut at pauses.
 *   - It makes up words for noise, so parts where nobody speaks are skipped.
 *   - It starts many words inside the pause before them, so starts are moved
 *     to where the sound begins.
 */

import { ensureModelFiles } from "../local-model/model-files.js";
import { ProviderError, isProviderError } from "../shared/errors.js";
import type { Transcriber, Transcript, TranscriptionOptions, TranscriptionRequest } from "../transcription/contract.js";
import { segmentsFromTokens, wordsFromTokens, type TranscriptToken } from "../transcription/tokens.js";
import { recordTranscriptionUsage } from "../usage/audio-duration.js";
import { resolveCatalogModel } from "../video/models.js";
import { SAMPLE_RATE, decodeAudio, loudness, snapToSound, splitAtPauses } from "./speech-audio.js";
import { openWhisperEngine, type WhisperChunk, type WhisperEngine, type WhisperImpression } from "./whisper-engine.js";
import { WHISPER_MODEL } from "./whisper-model.js";

let enginePromise: Promise<WhisperEngine> | undefined;
let engineForTests: WhisperEngine | undefined;
/** One transcription at a time: each already uses every core and about 2 GB. */
let queue: Promise<unknown> = Promise.resolve();

/** Test-only: use a stand-in, so no model is downloaded or loaded. */
export function __setWhisperEngineForTests(engine: WhisperEngine | undefined): void {
  engineForTests = engine;
}

async function loadEngine(options: TranscriptionOptions): Promise<WhisperEngine> {
  if (engineForTests) return engineForTests;
  enginePromise ??= (async () => {
    await ensureModelFiles(WHISPER_MODEL, options.onDownload);
    return openWhisperEngine(() => {
      enginePromise = undefined;
    });
  })().catch((error: unknown) => {
    // The next call tries again.
    enginePromise = undefined;
    throw error;
  });
  return enginePromise;
}

/** Drop each run of whole chunks that together read `open`...`close`, such as " [BLANK" "_AUDIO]". */
function withoutBracketed(chunks: readonly WhisperChunk[], open: string, close: string): WhisperChunk[] {
  const kept: WhisperChunk[] = [];
  for (let i = 0; i < chunks.length; i++) {
    if (chunks[i].text.trim().startsWith(open)) {
      const end = chunks.findIndex((chunk, j) => j >= i && chunk.text.includes(close));
      if (end >= 0 && chunks[end].text.trim().endsWith(close)) {
        i = end;
        continue;
      }
    }
    kept.push(chunks[i]);
  }
  return kept;
}

/**
 * Drop what Whisper writes for sounds that are not speech: music notes,
 * "[BLANK_AUDIO]", and "(wind blowing)" when nothing else was heard. Next to
 * words, round brackets may be something that was said, and a sound name too
 * many in a caption is better than a lost sentence, so they stay.
 */
export function withoutSoundTags(chunks: readonly WhisperChunk[]): WhisperChunk[] {
  const kept = withoutBracketed(chunks, "[", "]").filter(({ text }) => !/^[♪♫\s]*$/.test(text));
  return withoutBracketed(kept, "(", ")").length > 0 ? kept : [];
}

/** Words with the spaces between them, as the shared segment builder reads them. */
function toTokens(words: readonly { text: string; start: number; end: number }[]): TranscriptToken[] {
  return words.flatMap(({ text, start, end }) => [
    ...(/^\s/.test(text) ? [{ type: "spacing" as const, text: " " }] : []),
    { type: "word" as const, text: text.trim(), start, end },
  ]);
}

/**
 * Nobody speaks here. Both signs are needed: a very short remark can look like
 * no speech, but its language is still recognised (measured: 0.25 and up
 * for speech, 0.11 and down for noise and music).
 */
function isNotSpeech({ noSpeechProbability, languageProbability }: WhisperImpression): boolean {
  return noSpeechProbability > 0.6 && languageProbability < 0.2;
}

/** "ko-KR" is "ko" to Whisper. */
function whisperLanguage(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_]/)[0];
}

export class LocalWhisperTranscriber implements Transcriber {
  readonly transcriptionProvider = "local";

  async transcribeAudio(request: TranscriptionRequest, options: TranscriptionOptions = {}): Promise<Transcript> {
    const model = resolveCatalogModel(this.transcriptionProvider, "transcription", request.model).id;
    const run = queue.then(() => this.transcribe(request, options));
    queue = run.catch(() => {});
    try {
      const { tokens, language, seconds } = await run;
      const text = tokens.map((token) => token.text).join("").trim();
      const granularity = request.granularity ?? "segment";
      // Free; recorded so a run reports a priced $0, not an unknown.
      recordTranscriptionUsage({ provider: this.transcriptionProvider, model, reportedSeconds: seconds, audio: request.audio });
      return {
        text,
        language,
        model,
        segments: granularity === "word" ? undefined : segmentsFromTokens(tokens),
        words: granularity === "segment" ? undefined : wordsFromTokens(tokens),
      };
    } catch (error) {
      if (isProviderError(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ProviderError({ kind: "provider", provider: this.transcriptionProvider, message });
    }
  }

  private async transcribe(
    request: TranscriptionRequest,
    options: TranscriptionOptions
  ): Promise<{ tokens: TranscriptToken[]; language?: string; seconds: number }> {
    // Decoding first: a file that cannot be read should not cost a model download.
    const samples = await decodeAudio(request.audio);
    const seconds = samples.length / SAMPLE_RATE;
    const frames = loudness(samples);
    const parts = splitAtPauses(samples, frames);
    let language = request.language ? whisperLanguage(request.language) : undefined;
    if (parts.length === 0) return { tokens: [], language, seconds };

    const engine = await loadEngine(options);
    const words: { text: string; start: number; end: number }[] = [];
    for (const { startSeconds, samples: part } of parts) {
      const impression = await engine.listen(part);
      if (isNotSpeech(impression)) continue;
      language ??= impression.language;
      const partEnd = startSeconds + part.length / SAMPLE_RATE;
      for (const chunk of withoutSoundTags(await engine.transcribe(part, language))) {
        if (!chunk.text.trim()) continue;
        const start = Math.min(startSeconds + chunk.start, partEnd);
        const end = chunk.end === undefined ? partEnd : Math.min(startSeconds + chunk.end, partEnd);
        words.push({ text: chunk.text, start, end: Math.max(start, end) });
      }
    }
    return { tokens: toTokens(snapToSound(words, frames)), language, seconds };
  }
}
