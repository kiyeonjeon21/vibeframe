/**
 * The `finishReason`s with which generateContent says it will not answer this
 * request, as opposed to failing to (ai.google.dev/api/generate-content, read
 * 2026-12-28). Sending the same request again does not help.
 */
const REFUSALS = new Set([
  "SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
]);

export const isRefusal = (finishReason: string | undefined): boolean => finishReason !== undefined && REFUSALS.has(finishReason);
