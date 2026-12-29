/**
 * What speaking a text is expected to cost, before it is spoken: the
 * catalog's list price for the provider's speech model, times the length of
 * the text. Shared by the build plan, the build's cost cap, and the takes of
 * calls that were not metered.
 */

import { findModel, listPriceUsd } from "@vibeframe/ai-providers";

/** Speech runs at about 15 characters a second in alphabetic scripts, and 5 in Chinese, Japanese and Korean. */
const CHARS_PER_MINUTE = 750;
const CJK_CHARS_PER_MINUTE = 250;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** Gemini bills the audio it makes, and a rejected attempt is made again. */
const RETRY_HEADROOM = 1.5;

/** USD for one narration; 0 for local Kokoro and for no provider. */
export function narrationCostUsd(provider: string | undefined, text: string, model?: string): number {
  if (provider !== "elevenlabs" && provider !== "gemini") return 0;
  const price = findModel(provider, "speech", model)?.price ?? findModel(provider, "speech")?.price;
  if (!price) return 0;
  const usd = listPriceUsd(price);
  const characters = [...text].length;
  if (price.per === "1K characters") return round((characters / 1000) * usd);
  const cjk = text.match(CJK)?.length ?? 0;
  const minutes = (characters - cjk) / CHARS_PER_MINUTE + cjk / CJK_CHARS_PER_MINUTE;
  return round(minutes * usd * RETRY_HEADROOM);
}

const round = (usd: number) => Number(usd.toFixed(6));
