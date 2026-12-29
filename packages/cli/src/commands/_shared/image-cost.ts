/**
 * Per-image cost estimates for `vibe generate image`, from model catalog prices.
 *
 * Without these, real runs reported `costUsd: 0`, which reads as "free" to
 * agents that gate spend on the JSON envelope. Values are estimates from
 * provider list prices (see `.agents/references/providers/`), not metered
 * billing:
 * - OpenAI: the requested quality and size, plus an allowance for each image
 *   sent in, whose token count OpenAI does not publish.
 * - Gemini: the requested size's price (1K when none is asked for).
 * - Grok: grok-imagine-image-2.0 at its 2K medium price.
 */

import { findModel, resolveGrokImageModel } from "@vibeframe/ai-providers";
import { lookupCostEstimateUpperBound } from "../output.js";
import { contractQuality } from "./image-jobs.js";
import { resolveOpenAIImageModel } from "./openai-image.js";

export interface ImageCostRequest {
  provider: string;
  model?: string;
  /** Images made. Default 1. */
  count?: number;
  /** Gemini "1K"/"2K"/"4K". */
  resolution?: string;
  /** OpenAI `WxH`. */
  size?: string;
  /** As the commands take it: low, medium, high, standard, hd. */
  quality?: string;
  /** Images sent in: the pictures an edit works on. */
  inputImages?: number;
}

/**
 * What one image sent to a GPT Image model may cost. OpenAI publishes the rate
 * ($8 per 1M tokens) but not the tokens per image; this is the most its last
 * published rule gave (high fidelity, 1024x1536: about 6,800 tokens).
 */
const OPENAI_INPUT_IMAGE_USD = 0.055;

/** One GPT Image output at the requested quality and size. */
function openAIImagePrice(request: ImageCostRequest): number | undefined {
  const price = findModel("openai", "image", resolveOpenAIImageModel(request.model).openaiModel)?.price;
  // Without a quality we send `medium`, but an edit leaves it to the provider: price that at the highest.
  const quality = contractQuality(request.quality) ?? (request.inputImages ? "high" : "medium");
  const rates = price?.byQuality?.[quality];
  if (!rates) return price?.usd;
  const match = request.size?.match(/^(\d+)x(\d+)$/);
  if (!match) return rates.square;
  if (request.size === "1536x1024" || request.size === "1024x1536") return rates.wide;
  // Only those sizes have a listed price; a larger one is scaled up by its pixels.
  return rates.square * Math.max(1, (Number(match[1]) * Number(match[2])) / (1024 * 1024));
}

/** Catalog list price of one image. */
function catalogPrice(request: ImageCostRequest): number | undefined {
  const { provider, model, resolution } = request;
  if (provider === "openai") {
    const output = openAIImagePrice(request);
    return output === undefined ? undefined : output + (request.inputImages ?? 0) * OPENAI_INPUT_IMAGE_USD;
  }
  if (provider === "gemini") {
    const price = (findModel("gemini", "image", model) ?? findModel("gemini", "image"))?.price;
    return (resolution && price?.bySize?.[resolution]) || price?.usd;
  }
  if (provider === "grok") return findModel("grok", "image", resolveGrokImageModel(model).model)?.price?.usd;
  return undefined;
}

/**
 * The catalog price of the requested images, or undefined when the catalog
 * has no price for the provider and model. No tier fallback: a caller that
 * needs a figure regardless decides what to do with undefined.
 */
export function catalogImageCostUsd(request: ImageCostRequest): number | undefined {
  const perImage = catalogPrice(request);
  return perImage === undefined ? undefined : Number((perImage * Math.max(1, request.count ?? 1)).toFixed(4));
}

export function estimateImageCostUsd(request: ImageCostRequest): { costUsd: number; warnings: string[]; basis: "estimate" | "upper-bound" } {
  const { provider } = request;
  const images = Math.max(1, request.count ?? 1);
  const costUsd = catalogImageCostUsd(request);
  if (costUsd === undefined) {
    return {
      costUsd: lookupCostEstimateUpperBound("generate image") ?? 5,
      basis: "upper-bound",
      warnings: [
        `costUsd is the tier upper bound for ${provider} - actual provider billing is typically lower and is not metered here.`,
      ],
    };
  }
  return {
    costUsd,
    basis: "estimate",
    warnings: [
      `costUsd is an estimate from ${provider} list prices for ${images} image(s) - not metered billing.`,
    ],
  };
}
