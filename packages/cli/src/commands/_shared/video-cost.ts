/**
 * The cost of a video generation no provider reported: Seedance from its
 * token formula, every other provider at the command's tier upper bound.
 */

import { resolve } from "node:path";

import { estimateSeedanceVideoCostUsd, resolveSeedanceVariant } from "@vibeframe/ai-providers";
import { ffprobeDuration } from "../../utils/exec-safe.js";
import { lookupCostEstimateUpperBound } from "../output.js";

/**
 * Seconds of the reference videos a generation sends in, which Seedance bills
 * along with the clip it makes. `"unknown"` when a file's length cannot be
 * read or is only a URL; undefined without reference videos.
 */
export async function referenceVideoSeconds(refVideos: string[] | undefined): Promise<number | "unknown" | undefined> {
  if (!refVideos?.length) return undefined;
  let total = 0;
  for (const video of refVideos) {
    try {
      // An absolute path: ffprobe would open a URL or a protocol such as `concat:` itself.
      total += await ffprobeDuration(resolve(video));
    } catch {
      return "unknown";
    }
  }
  return Number.isFinite(total) ? total : "unknown";
}

/**
 * Cost figure for a REAL (non-dry-run) generation envelope.
 *
 * Seedance has a token-accurate estimator; every other provider reports the
 * command's tier upper bound with a warning naming it an estimate. Without
 * this the success envelope defaulted to costUsd 0, which an agent budget
 * loop reads as "free" - the hybrid-brew dogfood run billed Runway twice
 * while reporting $0.
 */
export function realRunCost(provider: string, options: {
  duration?: string;
  resolution?: string;
  ratio?: string;
  seedanceModel?: string;
  /** From {@link referenceVideoSeconds}. */
  referenceVideoSec?: number | "unknown";
}): { costUsd: number; warnings: string[] } {
  if (provider === "seedance") {
    const variant = resolveSeedanceVariant(options.seedanceModel);
    return {
      costUsd: estimateSeedanceVideoCostUsd({
        durationSec: Number(options.duration) || 5,
        resolution: options.resolution,
        aspectRatio: options.ratio,
        variant,
        referenceVideoSec: options.referenceVideoSec,
      }),
      warnings: [],
    };
  }
  return {
    costUsd: lookupCostEstimateUpperBound("generate video") ?? 5,
    warnings: [
      `costUsd is the tier upper bound for ${provider} - actual provider billing is typically lower and is not metered here.`,
    ],
  };
}
