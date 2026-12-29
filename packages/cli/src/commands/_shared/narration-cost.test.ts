import { describe, expect, it } from "vitest";
import { findModel, listPriceUsd } from "@vibeframe/ai-providers";

import { narrationCostUsd } from "./narration-cost.js";

describe("narrationCostUsd", () => {
  it("charges nothing for local Kokoro, a referenced file, or no provider", () => {
    // A flat per-narration charge once made zero-key builds report spend.
    for (const provider of ["kokoro", "local", undefined]) expect(narrationCostUsd(provider, "x".repeat(5000))).toBe(0);
  });

  it("prices ElevenLabs by the characters it bills", () => {
    // eleven_v3 is $0.08 per 1K characters, Flash $0.04: a long beat costs more than the old flat $0.05.
    expect(narrationCostUsd("elevenlabs", "x".repeat(1000))).toBe(0.08);
    expect(narrationCostUsd("elevenlabs", "x".repeat(4000))).toBe(0.32);
    expect(narrationCostUsd("elevenlabs", "x".repeat(1000), "flash")).toBe(0.04);
    expect(narrationCostUsd("elevenlabs", "안녕하세요")).toBe(0.0004);
  });

  it("prices Gemini by how long the text takes to say, in any script", () => {
    const perMinute = listPriceUsd(findModel("gemini", "speech")!.price!);
    const minute = "a".repeat(750);
    expect(narrationCostUsd("gemini", minute)).toBeGreaterThanOrEqual(perMinute);
    expect(narrationCostUsd("gemini", minute)).toBeLessThan(perMinute * 2);
    // 250 Hangul syllables take about as long as 750 Latin letters.
    expect(narrationCostUsd("gemini", "가".repeat(250))).toBe(narrationCostUsd("gemini", minute));
  });
});
