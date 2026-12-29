import type {
  AIProvider,
  AICapability,
  ProviderConfig,
  MediaReference,
} from "../interface/types.js";
import { findModel, modelAliases } from "../catalog/catalog.js";
import type { VideoContinuation, VideoDownload, VideoGenerator, VideoJob, VideoJobState, VideoRequest } from "../video/contract.js";
import { ProviderError } from "../shared/errors.js";
import { fetchDeclaredBytes } from "../shared/http.js";
import { resolveVideoModel } from "../video/models.js";
import { FalQueue } from "./queue.js";

/**
 * fal.ai endpoints for ByteDance Seedance 2.0.
 *
 * "No API" on the Artificial Analysis leaderboard means there is no
 * direct ByteDance API — fal.ai is the gateway. Both quality and
 * `fast` variants are exposed; the fast tier trades fidelity for
 * latency and cost.
 *
 *   text-to-video         — Artificial Analysis ELO 1270 (#2)
 *   image-to-video        — Artificial Analysis ELO 1347 (#2)
 *
 * Reference: https://artificialanalysis.ai/video/leaderboard/text-to-video
 */
export type SeedanceVariant = "seedance-2.0" | "seedance-2.0-fast" | "seedance-2.5" | "seedance-2.5-flash";

// Endpoint ids match fal.ai's documented JS-client form exactly. They
// don't carry a `fal-ai/` prefix despite the URL slug suggesting one —
// see https://fal.ai/models/bytedance/seedance-2.0/text-to-video.
const ENDPOINT_TEXT_TO_VIDEO: Record<SeedanceVariant, string> = {
  "seedance-2.0":      "bytedance/seedance-2.0/text-to-video",
  "seedance-2.0-fast": "bytedance/seedance-2.0/fast/text-to-video",
  "seedance-2.5":      "bytedance/seedance-2.5/text-to-video",
  "seedance-2.5-flash": "bytedance/seedance-2.5/flash/text-to-video",
};

const ENDPOINT_IMAGE_TO_VIDEO: Record<SeedanceVariant, string> = {
  "seedance-2.0":      "bytedance/seedance-2.0/image-to-video",
  "seedance-2.0-fast": "bytedance/seedance-2.0/fast/image-to-video",
  "seedance-2.5":      "bytedance/seedance-2.5/image-to-video",
  "seedance-2.5-flash": "bytedance/seedance-2.5/flash/image-to-video",
};

const ENDPOINT_REFERENCE_TO_VIDEO: Record<SeedanceVariant, string> = {
  "seedance-2.0":      "bytedance/seedance-2.0/reference-to-video",
  "seedance-2.0-fast": "bytedance/seedance-2.0/fast/reference-to-video",
  "seedance-2.5":      "bytedance/seedance-2.5/reference-to-video",
  "seedance-2.5-flash": "bytedance/seedance-2.5/flash/reference-to-video",
};


/** Longest clip each variant accepts, in seconds (2.0: 4-15, 2.5: 4-30). */
const MAX_DURATION_SEC: Record<SeedanceVariant, number> = {
  "seedance-2.0": 15,
  "seedance-2.0-fast": 15,
  "seedance-2.5": 30,
  "seedance-2.5-flash": 30,
};

/**
 * Resolve a `--seedance-model` alias. `quality` and `2.0` are the default
 * Seedance 2.0, `fast` its cheaper tier, and `2.5` the opt-in Seedance 2.5
 * (30 s clips, about 1.5x the 2.0 price at 720p). Unknown aliases throw.
 */
export function resolveSeedanceVariant(alias?: string): SeedanceVariant {
  const model = findModel("seedance", "video", alias);
  if (model) return model.id as SeedanceVariant;
  throw new Error(`Unknown Seedance model "${alias}". Valid: ${modelAliases("seedance", "video").join(", ")}.`);
}

/** Resolutions Seedance 2.0 accepts. The API rejects everything else. */
const VALID_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
type SeedanceResolution = (typeof VALID_RESOLUTIONS)[number];

/** Aspect ratios Seedance 2.0 accepts. */
const VALID_ASPECTS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "auto"] as const;
type SeedanceAspect = (typeof VALID_ASPECTS)[number];

/**
 * Seedance 2.0 is billed per token on fal.ai, not per second:
 *   cost = (tokens / 1000) × $0.014,  tokens/sec = (width × height × 24) / 1024
 * The "p" in a resolution is the SHORT side (720p 16:9 → 1280×720). The `fast`
 * tier bills ≈ 0.8× standard (and tops out at 720p). With reference videos the
 * token rate drops to about 0.6×, but the seconds of those videos are billed
 * too. Verified against fal's published rates (720p 16:9 = $0.3024/s,
 * 1080p 16:9 = $0.682/s; reference rates read 2026-12-29):
 * https://fal.ai/models/bytedance/seedance-2.0/reference-to-video
 */
const SEEDANCE_USD_PER_1K_TOKENS = 0.014;
/** Seedance 2.5 per-1k-token rates on fal (2026-10-04): 480p/720p, and 1080p. */
const SEEDANCE_25_USD_PER_1K_TOKENS = 0.0214;
const SEEDANCE_25_1080P_USD_PER_1K_TOKENS = 0.0234;
const SEEDANCE_FAST_FACTOR = 0.8;
/** What a reference video does to each variant's token rate. */
const SEEDANCE_VIDEO_REF_FACTOR: Record<SeedanceVariant, number> = {
  "seedance-2.0": 0.6144,
  "seedance-2.0-fast": 0.6,
  "seedance-2.5": 0.0128 / 0.0214,
  "seedance-2.5-flash": 0.6144,
};
/** Most reference video each variant accepts, all files together, in seconds. */
const MAX_REFERENCE_VIDEO_SEC: Record<SeedanceVariant, number> = {
  "seedance-2.0": 15,
  "seedance-2.0-fast": 15,
  "seedance-2.5": 30.2,
  "seedance-2.5-flash": 30.2,
};
const SEEDANCE_SHORT_SIDE: Record<string, number> = { "480p": 480, "720p": 720, "1080p": 1080 };

/**
 * Estimate the fal.ai charge for a Seedance 2.0 generation from its token-based
 * pricing. Used by `generate video --dry-run` so the previewed `costUsd` is
 * accurate to resolution/ratio/duration/tier instead of a flat cost-tier upper
 * bound. Audio is included at no extra charge, so it is not modelled.
 */
export function estimateSeedanceVideoCostUsd(opts: {
  durationSec: number;
  resolution?: string;
  aspectRatio?: string;
  /** The Seedance model; Seedance 2.0 when unset. */
  variant?: SeedanceVariant;
  /**
   * Seconds of reference video sent in, all files together; `"unknown"` when
   * a length could not be read, which is priced at the most the model accepts.
   */
  referenceVideoSec?: number | "unknown";
}): number {
  const shortSide = SEEDANCE_SHORT_SIDE[opts.resolution ?? "720p"] ?? 720;
  const [a, b] = (opts.aspectRatio ?? "16:9").split(":").map(Number);
  const ratioFactor = a > 0 && b > 0 ? Math.max(a, b) / Math.min(a, b) : 16 / 9;
  const longSide = Math.round(shortSide * ratioFactor);
  const tokensPerSecond = (shortSide * longSide * 24) / 1024;
  const variant = opts.variant ?? "seedance-2.0";
  // 2.5 Flash bills at the 2.0 token rate (fal, 2026-12-13: $0.1345/s at
  // 480p, $0.3024/s at 720p), and tops out at 720p.
  const rate =
    variant === "seedance-2.5"
      ? shortSide >= 1080
        ? SEEDANCE_25_1080P_USD_PER_1K_TOKENS
        : SEEDANCE_25_USD_PER_1K_TOKENS
      : SEEDANCE_USD_PER_1K_TOKENS;
  let usdPerSecond = (tokensPerSecond / 1000) * rate;
  if (variant === "seedance-2.0-fast" && shortSide <= 720) usdPerSecond *= SEEDANCE_FAST_FACTOR;
  let seconds = Math.max(0, opts.durationSec);
  if (opts.referenceVideoSec !== undefined) {
    usdPerSecond *= SEEDANCE_VIDEO_REF_FACTOR[variant];
    seconds += opts.referenceVideoSec === "unknown" ? MAX_REFERENCE_VIDEO_SEC[variant] : opts.referenceVideoSec;
  }
  return Number((usdPerSecond * seconds).toFixed(2));
}

/** Shape of the video object Seedance returns. */
interface SeedanceOutput {
  video?: { url?: string; content_type?: string; file_size?: number };
  seed?: number;
}

/**
 * ByteDance Seedance on fal.ai.
 *
 * This class knows Seedance: its endpoints, inputs and output. The queue,
 * uploads and errors, which every fal model shares, are in `FalQueue`.
 */
export class FalProvider implements AIProvider, VideoGenerator {
  id = "seedance";
  name = "fal.ai (Seedance 2.0)";
  description = "fal.ai hosting ByteDance Seedance 2.0 — Artificial Analysis #2 on both text-to-video and image-to-video leaderboards";
  capabilities: AICapability[] = ["text-to-video", "image-to-video", "reference-to-video"];
  iconUrl = "/icons/fal.svg";
  isAvailable = true;
  /** Data URIs are uploaded to fal storage on submit. */
  readonly imageInput = "either" as const;

  continuations(): readonly VideoContinuation[] {
    return [];
  }

  private queue?: FalQueue;

  async initialize(config: ProviderConfig): Promise<void> {
    this.queue = config.apiKey ? new FalQueue(this.id, config.apiKey) : undefined;
  }

  isConfigured(): boolean {
    return !!this.queue;
  }

  // ── VideoGenerator ────────────────────────────────────────────────────

  async submitVideo(request: VideoRequest): Promise<VideoJob> {
    const queue = this.requireQueue();
    if (request.from) {
      throw new ProviderError({
        kind: "unsupported",
        provider: this.id,
        message: `Seedance cannot ${request.from.kind} an earlier video.`,
      });
    }
    const variant = resolveVideoModel(this.id, request.model).id as SeedanceVariant;

    const references = await normaliseReferences(request.references, queue);
    const hasReferences = references.length > 0;
    const image = !hasReferences && request.image ? await queue.publicUrl(request.image) : undefined;
    const endpoint = hasReferences
      ? ENDPOINT_REFERENCE_TO_VIDEO[variant]
      : image
        ? ENDPOINT_IMAGE_TO_VIDEO[variant]
        : ENDPOINT_TEXT_TO_VIDEO[variant];

    const input: Record<string, unknown> = {
      prompt: request.prompt,
      aspect_ratio: normaliseAspect(request.aspectRatio),
      resolution: normaliseResolution(request.resolution),
      duration: normaliseDuration(request.durationSec, MAX_DURATION_SEC[variant]),
    };
    if (hasReferences) {
      const grouped = groupReferences(references);
      if (grouped.image_urls.length > 0) input.image_urls = grouped.image_urls;
      if (grouped.video_urls.length > 0) input.video_urls = grouped.video_urls;
      if (grouped.audio_urls.length > 0) input.audio_urls = grouped.audio_urls;
    } else if (image) {
      input.image_url = image;
    }
    // Seedance 2.5's schemas (2.5 and 2.5 Flash) have no negative_prompt or seed.
    if (variant !== "seedance-2.5" && variant !== "seedance-2.5-flash") {
      if (request.negativePrompt) input.negative_prompt = request.negativePrompt;
      if (typeof request.seed === "number") input.seed = request.seed;
    }
    if (typeof request.generateAudio === "boolean") input.generate_audio = request.generateAudio;
    if (typeof request.providerOptions?.endUserId === "string") input.end_user_id = request.providerOptions.endUserId;
    if (!hasReferences && request.lastFrame) {
      input.end_image_url = await queue.publicUrl(request.lastFrame);
    }

    return {
      provider: this.id,
      id: await queue.submit(endpoint, input),
      model: variant,
      submittedAt: new Date().toISOString(),
      meta: { endpoint },
    };
  }

  async getVideoJob(job: VideoJob): Promise<VideoJobState> {
    const queue = this.requireQueue();
    const state = await queue.poll(this.endpointOf(job), job.id);
    if (state.status !== "completed") return state;
    const url = (state.output as SeedanceOutput | undefined)?.video?.url;
    if (!url) {
      return {
        status: "failed",
        error: new ProviderError({ kind: "provider", provider: this.id, message: "Seedance finished without a video URL." }).toJSON(),
      };
    }
    return { status: "completed", progress: 100, videoUrl: url };
  }

  /** fal's cancel is best effort: an in-progress job may still finish. */
  async cancelVideoJob(job: VideoJob): Promise<void> {
    const queue = this.requireQueue();
    await queue.cancel(this.endpointOf(job), job.id);
  }

  async downloadVideo(job: VideoJob, state: VideoJobState): Promise<Uint8Array> {
    return (await this.fetchVideo(job, state)).bytes;
  }

  async fetchVideo(_job: VideoJob, state: VideoJobState): Promise<VideoDownload> {
    if (!state.videoUrl) {
      throw new ProviderError({ kind: "not-found", provider: this.id, message: "Seedance job has no video to download." });
    }
    return fetchDeclaredBytes(this.id, state.videoUrl);
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  private requireQueue(): FalQueue {
    if (!this.queue) {
      throw new ProviderError({ kind: "auth", provider: this.id, message: "fal.ai API key not configured. Set FAL_API_KEY in .env." });
    }
    return this.queue;
  }

  /**
   * The endpoint a job was submitted to. fal's status, result, and cancel
   * URLs are app-level (`bytedance/seedance-2.0/requests/{id}`), so a bare
   * request ID can fall back to its model's text-to-video endpoint.
   */
  private endpointOf(job: VideoJob): string {
    const endpoint = job.meta?.endpoint ?? ENDPOINT_TEXT_TO_VIDEO[job.model as SeedanceVariant];
    if (!endpoint) {
      throw new ProviderError({ kind: "invalid-request", provider: this.id, message: `Seedance job ${job.id} names no known model.` });
    }
    return endpoint;
  }
}

function isFalFileInput(value: string): boolean {
  return (
    value.startsWith("http://") ||
    value.startsWith("https://") ||
    value.startsWith("data:")
  );
}

async function normaliseReferences(
  input: MediaReference[] | undefined,
  queue: FalQueue,
): Promise<MediaReference[]> {
  if (!input) return [];
  const references: MediaReference[] = [];
  for (const ref of input) {
    if (!isFalFileInput(ref.url)) continue;
    references.push({ ...ref, url: await queue.publicUrl(ref.url) });
  }
  return references;
}

function groupReferences(references: MediaReference[]): {
  image_urls: string[];
  video_urls: string[];
  audio_urls: string[];
} {
  const image_urls: string[] = [];
  const video_urls: string[] = [];
  const audio_urls: string[] = [];
  for (const ref of references) {
    if (ref.kind === "image") image_urls.push(ref.url);
    if (ref.kind === "video") video_urls.push(ref.url);
    if (ref.kind === "audio") audio_urls.push(ref.url);
  }
  return { image_urls, video_urls, audio_urls };
}

function normaliseAspect(value?: string): SeedanceAspect {
  if (!value) return "auto";
  return (VALID_ASPECTS as readonly string[]).includes(value)
    ? (value as SeedanceAspect)
    : "auto";
}

function normaliseResolution(value?: string): SeedanceResolution {
  if (!value) return "720p";
  if ((VALID_RESOLUTIONS as readonly string[]).includes(value)) {
    return value as SeedanceResolution;
  }
  // Map common aliases the CLI surfaces elsewhere.
  if (value === "4k") return "1080p";
  return "720p";
}

/** Seedance takes duration as a string enum ("4".."30") or "auto". */
function normaliseDuration(value: number | undefined, maxSec: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "auto";
  return String(Math.max(4, Math.min(maxSec, Math.round(value))));
}

export const falProvider = new FalProvider();
