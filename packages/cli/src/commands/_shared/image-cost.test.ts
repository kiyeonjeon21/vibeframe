import { describe, expect, it } from "vitest";

import { estimateImageCostUsd, type ImageCostRequest } from "./image-cost.js";

const usd = (request: ImageCostRequest) => estimateImageCostUsd(request).costUsd;

describe("estimateImageCostUsd", () => {
  it("prices each provider and model per image instead of reporting zero", () => {
    expect(usd({ provider: "openai" })).toBe(0.0132);
    expect(usd({ provider: "gemini", model: "lite" })).toBe(0.034);
    expect(usd({ provider: "gemini", count: 3 })).toBe(0.1008);
    expect(usd({ provider: "grok", model: "pro" })).toBe(0.08);
    expect(usd({ provider: "grok" })).toBe(0.02);
  });

  it("prices OpenAI at the quality and size asked for", () => {
    // OpenAI image generation guide, 2026-12-29.
    expect(usd({ provider: "openai", quality: "low" })).toBe(0.0059);
    expect(usd({ provider: "openai", quality: "high" })).toBe(0.0527);
    expect(usd({ provider: "openai", quality: "high", size: "1536x1024" })).toBe(0.0412);
    expect(usd({ provider: "openai", quality: "high", size: "1024x1536", count: 2 })).toBe(0.0823);
    expect(usd({ provider: "openai", model: "2.6", quality: "medium" })).toBe(0.0435);
    expect(usd({ provider: "openai", model: "2", quality: "high" })).toBe(0.2107);
    // The storyboard's names for medium and high.
    expect(usd({ provider: "openai", quality: "standard" })).toBe(usd({ provider: "openai", quality: "medium" }));
    expect(usd({ provider: "openai", quality: "hd" })).toBe(usd({ provider: "openai", quality: "high" }));
  });

  it("scales a size OpenAI lists no price for by its pixels", () => {
    expect(usd({ provider: "openai", quality: "high", size: "2048x2048" })).toBe(0.2107);
    expect(usd({ provider: "openai", quality: "high", size: "auto" })).toBe(0.0527);
  });

  it("allows for the images an OpenAI edit sends in, at the highest quality it may pick", () => {
    expect(usd({ provider: "openai", inputImages: 2 })).toBeCloseTo(0.0527 + 2 * 0.055, 3);
  });

  it("prices Gemini at the requested size", () => {
    expect(usd({ provider: "gemini", resolution: "4K" })).toBe(0.113);
    expect(usd({ provider: "gemini", model: "3.1-flash", count: 2, resolution: "512px" })).toBe(0.09);
    expect(usd({ provider: "gemini", model: "pro", resolution: "4K" })).toBe(0.24);
    expect(usd({ provider: "gemini", model: "lite", resolution: "1K" })).toBe(0.034);
  });

  it("labels the figure as an estimate", () => {
    expect(estimateImageCostUsd({ provider: "grok" }).warnings[0]).toMatch(/is an estimate from grok list prices/);
  });

  it("falls back to the tier upper bound for providers without list prices", () => {
    const result = estimateImageCostUsd({ provider: "runway" });
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.warnings[0]).toMatch(/tier upper bound/);
  });
});
