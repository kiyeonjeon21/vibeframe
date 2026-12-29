/**
 * Words and caption-sized segments from a flat list of timed tokens, for
 * transcription providers that return words but no segments: a segment ends
 * at sentence punctuation, a pause, a speaker change, or when it grows too
 * long for one caption.
 */

import type { TranscriptSegment, TranscriptWord } from "../interface/types.js";

/** One word, the spacing between two words, or a tagged sound. The shape of an entry in Scribe's `words[]`. */
export interface TranscriptToken {
  text: string;
  type: "word" | "spacing" | "audio_event";
  start?: number | null;
  end?: number | null;
  speaker_id?: string | null;
  logprob?: number | null;
}

/** A pause at least this long between two words starts a new segment. */
const PAUSE_SECONDS = 0.8;
/** Past this length a segment ends at the next clause punctuation. */
const SOFT_MAX_SECONDS = 6;
/** Past this length a segment ends before the next word, punctuation or not. */
const HARD_MAX_SECONDS = 12;

const SENTENCE_END = /[.!?…。！？]["'”’)\]]*$/;
const CLAUSE_END = /[,;:、，；：]["'”’)\]]*$/;

function timed(token: TranscriptToken): token is TranscriptToken & { start: number; end: number } {
  return typeof token.start === "number" && typeof token.end === "number";
}

/** The timed words in the contract's word shape; spacing and audio events are dropped. */
export function wordsFromTokens(tokens: readonly TranscriptToken[]): TranscriptWord[] {
  return tokens
    .filter((t) => t.type === "word" && timed(t) && t.text.trim())
    .map((t) => ({ text: t.text.trim(), start: t.start as number, end: t.end as number }));
}

/**
 * Group tokens into caption-sized segments. The text keeps the provider's
 * own spacing tokens, so languages written without spaces stay intact.
 * Audio events never enter a segment.
 */
export function segmentsFromTokens(tokens: readonly TranscriptToken[]): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let parts: string[] = [];
  let start: number | undefined;
  let end: number | undefined;
  let speaker: string | undefined;
  let logprobs: number[] = [];

  const flush = () => {
    const text = parts.join("").replace(/\s+/g, " ").trim();
    if (text && start !== undefined && end !== undefined) {
      const mean = logprobs.length ? logprobs.reduce((a, b) => a + b, 0) / logprobs.length : 0;
      segments.push({
        id: `segment-${segments.length}`,
        startTime: start,
        endTime: end,
        text,
        confidence: Math.min(1, Math.max(0, Math.exp(mean))),
        ...(speaker !== undefined && { speaker }),
      });
    }
    parts = [];
    start = end = speaker = undefined;
    logprobs = [];
  };

  for (const token of tokens) {
    if (token.type === "audio_event") continue;
    if (token.type === "spacing") {
      if (parts.length) parts.push(token.text);
      continue;
    }
    if (!token.text.trim()) continue;
    if (timed(token) && start !== undefined && end !== undefined) {
      const pause = token.start - end >= PAUSE_SECONDS;
      const newSpeaker = token.speaker_id != null && speaker !== undefined && token.speaker_id !== speaker;
      const tooLong = token.end - start > HARD_MAX_SECONDS;
      if (pause || newSpeaker || tooLong) flush();
    }
    parts.push(token.text);
    if (timed(token)) {
      start ??= token.start;
      end = token.end;
    }
    if (token.speaker_id != null) speaker ??= token.speaker_id;
    if (typeof token.logprob === "number") logprobs.push(token.logprob);

    const text = token.text.trim();
    const length = start !== undefined && end !== undefined ? end - start : 0;
    if (SENTENCE_END.test(text) || (length >= SOFT_MAX_SECONDS && CLAUSE_END.test(text))) flush();
  }
  flush();
  return segments;
}
