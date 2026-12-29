/**
 * @module manifest/generate
 * @description AI generation tools.
 *   generate_image, generate_video (+ status/cancel/extend lifecycle),
 *   generate_motion, generate_speech, generate_sound_effect, generate_music
 *   (+ generate_music_status), generate_storyboard, generate_thumbnail,
 *   generate_background.
 */

import { resolve } from "node:path";
import { z } from "zod";
import { defineTool, type AnyTool, failedTool } from "../define-tool.js";
import { ttsProviderSchema } from "../_shared/tts-schema.js";
import { executeMotion, MOTION_MODEL_CHOICES } from "../../commands/ai-motion.js";
import {
  executeSpeech,
  executeSoundEffect,
  executeMusic,
} from "../../commands/generate.js";
import { executeImageGenerate, executeThumbnailBestFrame } from "../../commands/ai-image.js";
import {
  executeVideoGenerate,
  executeVideoCancel,
  executeVideoExtend,
} from "../../commands/ai-video.js";
import { executeGenerateModel, generatedModelData, type GenerateModelSuccess } from "../../commands/_shared/model3d/generate.js";
import { executeGenerateRig, RIG_HEIGHT_M, RIG_NOTE } from "../../commands/_shared/model3d/rig.js";
import { modelSummaryLines } from "../../commands/_shared/model3d/inspect.js";
import { model3dChoices, model3dOptionChoices, rigPrice, viewsChoice } from "../../commands/_shared/model3d/choices.js";
import { createAndWriteJobRecord } from "../../commands/_shared/status-jobs.js";
import { estimateImageCostUsd } from "../../commands/_shared/image-cost.js";
import { upperBoundCost } from "../../commands/_shared/actual-cost.js";
import { lookupCostEstimateUpperBound } from "../../commands/output.js";
import { realRunCostFields } from "../../commands/generate/video.js";
import { videoDurationChoices, videoModelChoices } from "../../utils/model-lifecycle.js";
import { defaultOutputPath } from "../../commands/_shared/default-output.js";

/** Without an `output`, a paid result is saved under the working directory. */
const defaultOutputIn = (cwd: string, name: string, count = 1) => resolve(cwd, defaultOutputPath(name, count, cwd));

// ── generate_motion ─────────────────────────────────────────────────────────

export const generateMotionTool = defineTool({
  name: "generate_motion",
  category: "generate",
  cost: "high",
  title: "Generate Motion Graphics",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Generate standalone motion graphics using Claude or Gemini + Remotion. For overlays on an existing video, prefer edit_motion_overlay. Requires ANTHROPIC_API_KEY (Claude) or GOOGLE_API_KEY (Gemini).",
  schema: z.object({
    description: z.string().describe("Description of the motion graphic to generate"),
    duration: z.number().optional().describe("Duration in seconds (default: 5)"),
    width: z.number().optional().describe("Width in pixels (default: 1920)"),
    height: z.number().optional().describe("Height in pixels (default: 1080)"),
    fps: z.number().optional().describe("Frames per second (default: 30)"),
    style: z.string().optional().describe("Visual style guidance"),
    render: z
      .boolean()
      .optional()
      .describe("Render with Remotion (default: false, returns TSX only)"),
    video: z.string().optional().describe("Base video path to composite motion graphic onto"),
    image: z.string().optional().describe("Reference image for color/mood analysis"),
    understand: z
      .enum(["auto", "off", "required"])
      .optional()
      .describe(
        "Analyze the base video with Gemini before generating motion graphics: auto, off, or required (default: auto)"
      ),
    understandingPrompt: z
      .string()
      .optional()
      .describe("Custom prompt for video understanding when --video is provided"),
    model: z
      .enum(MOTION_MODEL_CHOICES)
      .optional()
      .describe("LLM model for code generation (default: sonnet)"),
    output: z.string().optional().describe("Output path (TSX if code-only, MP4 if rendered)"),
  }),
  async execute(args) {
    const result = await executeMotion(args);
    if (!result.success)
      return failedTool(result, "Motion generation failed");
    const out = result.compositedPath ?? result.renderedPath ?? result.codePath;
    return {
      success: true,
      data: {
        codePath: result.codePath,
        renderedPath: result.renderedPath,
        compositedPath: result.compositedPath,
        componentName: result.componentName,
      },
      humanLines: [`✅ Motion generated → ${out}`],
    };
  },
});

export const generateNarrationTool = defineTool({
  name: "generate_narration",
  category: "generate",
  cost: "low",
  title: "Generate Narration Audio",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Generate narration from text. Providers: elevenlabs (premium cloud voices), gemini (cloud voices on the Google API key), kokoro (free, local; first use downloads ~90 MB). Default auto: the first of ElevenLabs, Gemini whose key is set, else Kokoro.",
  schema: z.object({
    text: z.string().describe("Narration text to convert to speech"),
    provider: ttsProviderSchema.optional().describe("TTS provider (default: auto)"),
    output: z.string().optional().describe("Output audio file path (default: narration.mp3, or .wav for Gemini and Kokoro)"),
    voice: z.string().optional().describe("Voice: ElevenLabs name or ID, Gemini voice (e.g. Kore), or Kokoro voice (e.g. af_heart)"),
    model: z.string().optional().describe("Model alias for the provider (ElevenLabs: v3, multilingual, flash; Gemini: flash, lite)"),
  }),
  async execute(args, ctx) {
    const result = await executeSpeech({ ...args, cwd: ctx.workingDirectory, take: { via: "mcp", command: "generate_narration", cwd: ctx.workingDirectory } });
    if (!result.success) return failedTool(result, "Narration failed");
    return {
      success: true,
      data: {
        outputPath: result.outputPath,
        characterCount: result.characterCount,
        provider: result.provider,
        model: result.model,
        ...(result.takeId ? { takeId: result.takeId } : {}),
        ...(result.warnings || result.takeError ? { warnings: [...(result.warnings ?? []), ...(result.takeError ? [result.takeError] : [])] } : {}),
      },
      humanLines: [`✅ Narration → ${result.outputPath}`],
    };
  },
});

// ── generate_sound_effect ───────────────────────────────────────────────────

export const generateSoundEffectTool = defineTool({
  name: "generate_sound_effect",
  category: "generate",
  cost: "low",
  title: "Generate Sound Effect",
  annotations: { readOnly: false, openWorld: true },
  description: "Generate sound effects using ElevenLabs. Requires ELEVENLABS_API_KEY.",
  schema: z.object({
    prompt: z.string().describe("Description of the sound effect"),
    output: z.string().optional().describe("Output audio file path (default: sound-effect.mp3)"),
    duration: z.number().optional().describe("Duration in seconds (0.5-30, default: auto)"),
    promptInfluence: z.number().optional().describe("Prompt influence 0-1 (default: 0.3)"),
  }),
  async execute(args, ctx) {
    const result = await executeSoundEffect({ ...args, take: { via: "mcp", command: "generate_sound_effect", cwd: ctx.workingDirectory } });
    if (!result.success) return failedTool(result, "SFX failed");
    return {
      success: true,
      data: {
        outputPath: result.outputPath,
        ...(result.takeId ? { takeId: result.takeId } : {}),
        ...(result.takeError ? { warnings: [result.takeError] } : {}),
      },
      humanLines: [`✅ SFX → ${result.outputPath}`],
    };
  },
});

// ── generate_music ──────────────────────────────────────────────────────────

export const generateMusicTool = defineTool({
  name: "generate_music",
  category: "generate",
  cost: "low",
  title: "Generate Music",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Generate background music from text prompt. ElevenLabs (default, up to 10min) or Replicate MusicGen (max 30s). Requires ELEVENLABS_API_KEY or REPLICATE_API_TOKEN.",
  schema: z.object({
    prompt: z.string().describe("Description of the music to generate"),
    output: z.string().optional().describe("Output audio file path (default: music.mp3, or the next free music-N.mp3)"),
    duration: z
      .number()
      .optional()
      .describe("Duration in seconds (elevenlabs: 3-600, replicate: 1-30)"),
    provider: z
      .enum(["elevenlabs", "replicate"])
      .optional()
      .describe("Provider (default: elevenlabs)"),
    instrumental: z
      .boolean()
      .optional()
      .describe("Force instrumental, no vocals (ElevenLabs only)"),
    wait: z
      .boolean()
      .optional()
      .describe("Wait for Replicate completion. Set false to return a local job id."),
  }),
  async execute(args, ctx) {
    const output = args.output ?? defaultOutputIn(ctx.workingDirectory, "music.mp3");
    const result = await executeMusic({ ...args, output, take: { via: "mcp", command: "generate_music", cwd: ctx.workingDirectory } });
    if (!result.success) return failedTool(result, "Music gen failed");
    let job: Awaited<ReturnType<typeof createAndWriteJobRecord>> | undefined;
    if (result.provider === "replicate" && result.taskId) {
      job = await createAndWriteJobRecord({
        jobType: "generate-music",
        provider: "replicate",
        providerTaskId: result.taskId,
        status: "running",
        workingDirectory: ctx.workingDirectory,
        command: "generate_music",
        prompt: args.prompt,
        outputPath: output,
        takeId: result.takeId,
      });
    }
    const warnings = [result.uncollected, result.takeError].filter((w) => w !== undefined);
    return {
      success: true,
      data: {
        outputPath: result.outputPath,
        provider: result.provider,
        duration: result.duration,
        taskId: result.taskId,
        status: result.status,
        jobId: job?.id,
        ...(result.takeId ? { takeId: result.takeId } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
        statusCommand: job
          ? `vibe status job ${job.id} --project ${job.projectDir} --json`
          : undefined,
      },
      humanLines: [
        `✅ Music${result.provider ? ` (${result.provider})` : ""} → ${result.outputPath ?? job?.id ?? "(async)"}`,
      ],
    };
  },
});

// ── generate_image ──────────────────────────────────────────────────────────

export const generateImageTool = defineTool({
  name: "generate_image",
  category: "generate",
  cost: "high",
  title: "Generate Image",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Generate an image using AI. Supports Gemini, OpenAI GPT Image, or Grok Imagine; every provider bills per image. Requires GOOGLE_API_KEY (Gemini), OPENAI_API_KEY (OpenAI), or XAI_API_KEY (Grok).",
  schema: z.object({
    prompt: z.string().describe("Image description prompt"),
    provider: z
      .enum(["gemini", "openai", "grok"])
      .optional()
      .describe(
        "Image provider (default: openai when OPENAI_API_KEY is configured, otherwise first configured provider)"
      ),
    output: z.string().optional().describe("Output file path (default: image.png, or the next free image-N.png)"),
    size: z.string().optional().describe("Explicit OpenAI size (1024x1024, 1536x1024, 1024x1536); otherwise the ratio picks one"),
    ratio: z
      .string()
      .optional()
      .describe("Aspect ratio for any provider (1:1, 16:9, 9:16, 4:3, 3:4, ...)"),
    quality: z.string().optional().describe("Quality: low, medium, high (OpenAI and Grok)"),
    resolution: z.string().optional().describe("Gemini 1K/2K/4K (512px on 3.1 Flash, Lite 1K only) or Grok 1k/2k"),
    count: z.number().optional().describe("Number of images (default: 1)"),
    model: z.string().optional().describe("Image model. Gemini: flash (default), lite, pro. OpenAI: 2.5 (default), flare, 2, 1.5. Grok: pro"),
  }),
  async execute(args, ctx) {
    const output = args.output ?? defaultOutputIn(ctx.workingDirectory, "image.png", args.count ?? 1);
    const result = await executeImageGenerate({ ...args, output, take: { via: "mcp", command: "generate_image", cwd: ctx.workingDirectory } });
    if (!result.success)
      return failedTool(result, "Image generation failed");
    // Image providers are not metered: list price per image, as the CLI reports.
    const cost = estimateImageCostUsd({ provider: result.provider ?? args.provider ?? "gemini", model: args.model, count: result.images?.length, resolution: args.resolution, size: args.size, quality: args.quality });
    return {
      success: true,
      data: {
        outputPath: result.outputPath,
        provider: result.provider,
        model: result.model,
        ...(result.takeId ? { takeId: result.takeId } : {}),
        imageCount: result.images?.length,
        costUsd: cost.costUsd,
        costEstimated: true,
      },
      humanLines: [`✅ Image (${result.provider}) → ${result.outputPath}`],
    };
  },
});

// ── generate_thumbnail ──────────────────────────────────────────────────────

export const generateThumbnailTool = defineTool({
  name: "generate_thumbnail",
  category: "generate",
  cost: "high",
  title: "Generate Thumbnail",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Extract the best thumbnail frame from a video using Gemini AI analysis. Requires GOOGLE_API_KEY.",
  schema: z.object({
    videoPath: z.string().describe("Path to the video file"),
    outputPath: z.string().describe("Output path for the thumbnail image"),
    prompt: z.string().optional().describe("Custom criteria for best frame selection"),
    model: z.string().optional().describe("Gemini model variant"),
  }),
  async execute(args) {
    const result = await executeThumbnailBestFrame(args);
    if (!result.success) return failedTool(result, "Thumbnail failed");
    return {
      success: true,
      data: { outputPath: result.outputPath, timestamp: result.timestamp, reason: result.reason },
      humanLines: [`✅ Thumbnail (t=${result.timestamp?.toFixed(2)}s) → ${result.outputPath}`],
    };
  },
});

// ── generate_video ──────────────────────────────────────────────────────────

export const generateVideoTool = defineTool({
  name: "generate_video",
  category: "generate",
  cost: "very-high",
  title: "Generate Video",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Generate video using AI. Supports Seedance 2.0 via fal.ai, Grok, Kling, Runway, and Gemini Omni. Requires FAL_API_KEY, XAI_API_KEY, KLING_API_KEY, RUNWAY_API_SECRET, or GOOGLE_API_KEY.",
  schema: z.object({
    prompt: z.string().describe("Text prompt describing the video"),
    provider: z
      .enum(["seedance", "grok", "kling", "runway", "omni"])
      .optional()
      .describe(
        "Video provider (default: seedance when FAL_API_KEY is configured, otherwise first configured provider). `omni` = Gemini Omni 1.2 Flash, uses GOOGLE_API_KEY."
      ),
    image: z.string().optional().describe("Reference image path for image-to-video"),
    endImage: z.string().optional().describe("Ending frame image path for image-to-video (Seedance, Kling 4.0)"),
    refImages: z
      .array(z.string())
      .optional()
      .describe("Reference images for Seedance reference-to-video"),
    refVideos: z
      .array(z.string())
      .optional()
      .describe("Reference videos for Seedance reference-to-video"),
    refAudio: z
      .array(z.string())
      .optional()
      .describe("Reference audio files for Seedance reference-to-video"),
    duration: z
      .number()
      .optional()
      .describe(`Duration in seconds (default: 5; Seedance accepts 4-15; Kling: ${videoDurationChoices("kling")})`),
    ratio: z.string().optional().describe("Aspect ratio: 16:9, 9:16, 1:1 (default: 16:9)"),
    mode: z.string().optional().describe("Kling mode: std (720p) or pro (1080p); resolution wins"),
    negative: z.string().optional().describe("Negative prompt (Seedance/Kling)"),
    resolution: z
      .string()
      .optional()
      .describe("Resolution: 480p, 720p, 1080p, or 4k depending on provider"),
    runwayModel: z.string().optional().describe("Runway model: gen4.5, gen4_turbo"),
    seedanceModel: z
      .string()
      .optional()
      .describe("Seedance variant: quality (2.0), fast, or 2.5 (fal.ai only)"),
    grokModel: z.string().optional().describe("Grok video model: 1.5 (default), lite, classic"),
    klingModel: z.string().optional().describe(`Kling model: ${videoModelChoices("kling")}. 4.0 and 3.0-turbo need a single API key, not an ACCESS:SECRET pair`),
    generateAudio: z
      .boolean()
      .optional()
      .describe("Generate native synchronized audio when supported"),
    output: z.string().optional().describe("Output file path (default: video.mp4, or the next free video-N.mp4)"),
    wait: z.boolean().optional().describe("Wait for completion (default: true)"),
  }),
  async execute(args, ctx) {
    const output = args.output ?? defaultOutputIn(ctx.workingDirectory, "video.mp4");
    const result = await executeVideoGenerate({ ...args, output, take: { via: "mcp", command: "generate_video", cwd: ctx.workingDirectory } });
    if (!result.success) {
      // Keep the job ID: a job that failed or timed out after submission may
      // still have been billed, or may still finish.
      const taskNote = result.taskId ? ` (${result.provider} task ${result.taskId})` : "";
      return failedTool({ ...result, error: `${result.error ?? "Video gen failed"}${taskNote}` }, "Video gen failed");
    }
    let job: Awaited<ReturnType<typeof createAndWriteJobRecord>> | undefined;
    if (result.taskId && result.status !== "completed") {
      job = await createAndWriteJobRecord({
        jobType: "generate-video",
        provider: result.provider ?? args.provider ?? "unknown",
        providerTaskId: result.taskId,
        providerJob: result.job,
        status: "running",
        workingDirectory: ctx.workingDirectory,
        command: "generate_video",
        prompt: args.prompt,
        outputPath: output,
        takeId: result.takeId,
      });
    }
    // Same cost as the CLI envelope: a metered job (Kling) leaves costUsd to
    // the dispatcher's usage meter; other providers report the estimate.
    const cost = realRunCostFields(result.metered, result.provider ?? args.provider ?? "seedance", {
      duration: args.duration !== undefined ? String(args.duration) : undefined,
      resolution: args.resolution,
      ratio: args.ratio,
      seedanceModel: args.seedanceModel,
      referenceVideoSec: result.referenceVideoSec,
    });
    const warnings = [result.uncollected, result.takeError].filter((w) => w !== undefined);
    return {
      success: true,
      data: {
        taskId: result.taskId,
        status: result.status,
        videoUrl: result.videoUrl,
        duration: result.duration,
        outputPath: result.outputPath,
        provider: result.provider,
        ...(result.takeId ? { takeId: result.takeId } : {}),
        ...(cost.costUsd !== undefined ? { costUsd: cost.costUsd, costEstimated: cost.costEstimated } : {}),
        jobId: job?.id,
        ...(warnings.length > 0 ? { warnings } : {}),
        statusCommand: job
          ? `vibe status job ${job.id} --project ${job.projectDir} --json`
          : undefined,
      },
      humanLines: [
        `✅ Video (${result.provider}, ${result.status})${result.outputPath ? ` → ${result.outputPath}` : job ? ` → ${job.id}` : ""}`,
      ],
    };
  },
});

// ── generate_video_cancel ───────────────────────────────────────────────────

export const generateVideoCancelTool = defineTool({
  name: "generate_video_cancel",
  category: "generate",
  cost: "free",
  title: "Cancel Video Generation",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Cancel a video generation task. Runway, Seedance, and Gemini Omni have cancel APIs; Kling and Grok do not.",
  schema: z.object({
    taskId: z.string().describe("Task ID to cancel"),
    provider: z
      .enum(["runway", "seedance", "omni"])
      .optional()
      .describe("Provider that owns the task (default: runway)"),
  }),
  async execute(args) {
    const result = await executeVideoCancel(args);
    if (!result.success) return failedTool(result, "Cancel failed");
    return {
      success: true,
      data: { taskId: args.taskId },
      humanLines: [`Task ${args.taskId} cancelled.`],
    };
  },
});

// ── generate_video_extend ───────────────────────────────────────────────────

export const generateVideoExtendTool = defineTool({
  name: "generate_video_extend",
  category: "generate",
  cost: "very-high",
  title: "Extend Generated Video",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Extend a generated video from its last frame. Kling, Grok (classic model), and Gemini Omni can extend; pass the task ID the generation returned.",
  schema: z.object({
    videoId: z.string().describe("Task ID of the video to extend"),
    provider: z
      .enum(["kling", "grok", "omni"])
      .optional()
      .describe("Provider that generated the video (default: kling)"),
    prompt: z.string().optional().describe("Continuation prompt"),
    duration: z.number().optional().describe("Duration in seconds"),
    negative: z.string().optional().describe("Negative prompt (Kling)"),
    output: z.string().optional().describe("Output file path (default: video-extended.mp4, or the next free video-extended-N.mp4)"),
    wait: z.boolean().optional().describe("Wait for completion (default: true)"),
  }),
  async execute(args, ctx) {
    const output = args.output ?? defaultOutputIn(ctx.workingDirectory, "video-extended.mp4");
    const result = await executeVideoExtend({
      ...args,
      take: { via: "mcp", command: "generate_video_extend", cwd: ctx.workingDirectory },
      output,
    });
    if (!result.success) return failedTool(result, "Extend failed");
    const job =
      result.taskId && result.status !== "completed"
        ? await createAndWriteJobRecord({
            jobType: "generate-video",
            provider: args.provider ?? "kling",
            providerTaskId: result.taskId,
            providerJob: result.job,
            status: "running",
            workingDirectory: ctx.workingDirectory,
            command: "generate_video_extend",
            prompt: args.prompt,
            outputPath: output,
            takeId: result.takeId,
          })
        : undefined;
    // A metered extension leaves costUsd to the call's usage meter, as generate_video does.
    const cost = result.metered
      ? undefined
      : upperBoundCost(lookupCostEstimateUpperBound("generate video-extend"), 1, args.provider ?? "kling");
    return {
      success: true,
      data: {
        ...(cost ? { costUsd: cost.costUsd, costEstimated: cost.estimated } : {}),
        ...(result.takeId ? { takeId: result.takeId } : {}),
        taskId: result.taskId,
        status: result.status,
        videoUrl: result.videoUrl,
        duration: result.duration,
        outputPath: result.outputPath,
        ...(job ? { jobId: job.id, statusCommand: `vibe status job ${job.id} --project ${job.projectDir} --json` } : {}),
        ...(result.uncollected ? { warnings: [result.uncollected] } : {}),
      },
      humanLines: [
        `✅ Video extended (${result.status})${result.outputPath ? ` → ${result.outputPath}` : job ? ` → ${job.id}` : ""}`,
      ],
    };
  },
});

function model3dToolResult(what: string, result: GenerateModelSuccess) {
  return {
    success: true,
    data: { ...generatedModelData(result), costUsd: result.costUsd, costEstimated: true, warnings: result.warnings },
    humanLines: [
      `✅ ${what} (${result.model}, ${result.status}) → ${result.outputPath ?? result.jobId}`,
      ...(result.inspection?.model ? modelSummaryLines(result.inspection.model) : []),
    ],
  };
}

// ── generate_model ──────────────────────────────────────────────────────────

export const generateModelTool = defineTool({
  name: "generate_model",
  category: "generate",
  cost: "high",
  title: "Generate 3D Model",
  annotations: { readOnly: false, openWorld: true },
  description:
    "Generate a 3D model (GLB) from one image of an object or character, or from several views of it, on fal.ai. Paid, and takes minutes; confirm the spend first. The result is inspected, and the report is in data.inspection. With wait=false, or when the wait runs out, data.status is running: poll status_job with data.jobId, never run this tool again for the same model. Requires FAL_API_KEY.",
  schema: z.object({
    image: z.string().describe("Path or URL of the image (PNG, JPEG or WebP); the front when there are other views"),
    back: z.string().optional().describe(`Path or URL of the same object from behind (${viewsChoice()} with any number of views)`),
    left: z.string().optional().describe("Path or URL of the same object's left side"),
    right: z.string().optional().describe("Path or URL of the same object's right side"),
    output: z.string().optional().describe("Output .glb path (default: model.glb, or the next free model-N.glb)"),
    model: z.string().optional().describe(`Model: ${model3dChoices()}`),
    detail: z.boolean().optional().describe(`Ask for detailed geometry and textures (${model3dOptionChoices("detail")})`),
    rig: z.boolean().optional().describe(`Add a humanoid skeleton with walking and running clips, saved beside the model (${model3dOptionChoices("rig")})`),
    wait: z.boolean().optional().describe("Wait for completion (default: true)"),
  }),
  async execute(args, ctx) {
    const result = await executeGenerateModel({ ...args, cwd: ctx.workingDirectory, take: { via: "mcp", command: "generate_model" } });
    if (!result.success) return failedTool(result, "3D generation failed");
    return model3dToolResult("3D model", result);
  },
});

// ── generate_rig ────────────────────────────────────────────────────────────

export const generateRigTool = defineTool({
  name: "generate_rig",
  category: "generate",
  cost: "high",
  title: "Rig 3D Model",
  annotations: { readOnly: false, openWorld: true },
  description:
    `Add a humanoid skeleton with walking and running clips to a 3D model file (GLB) of a character, on fal.ai. ${RIG_NOTE} Paid (${rigPrice()}), and takes minutes; confirm the spend first. Saves the rigged model and, beside it, one file per clip with -walking and -running added to the name, listed in data.clips; a stage plays a clip by the name inspect_model reports. With wait=false, or when the wait runs out, data.status is running: poll status_job with data.jobId, never run this tool again for the same model. Requires FAL_API_KEY.`,
  schema: z.object({
    model: z.string().describe("Path of the .glb file, without a skeleton; it is never changed"),
    output: z.string().optional().describe("Output .glb path (default: <name>-rigged.glb beside the source, or the next free <name>-rigged-N.glb)"),
    height: z.number().positive().optional().describe(`How tall the character is, in meters (default: the model's own height; required when that is outside ${RIG_HEIGHT_M.min} to ${RIG_HEIGHT_M.max} m)`),
    fingers: z.boolean().optional().describe("Give the hands finger bones"),
    wait: z.boolean().optional().describe("Wait for completion (default: true)"),
  }),
  async execute(args, ctx) {
    const result = await executeGenerateRig({ ...args, cwd: ctx.workingDirectory, take: { via: "mcp", command: "generate_rig" } });
    if (!result.success) return failedTool(result, "Rigging failed");
    return model3dToolResult("Rigged 3D model", result);
  },
});

export const generateTools: readonly AnyTool[] = [
  generateMotionTool as unknown as AnyTool,
  generateNarrationTool as unknown as AnyTool,
  generateSoundEffectTool as unknown as AnyTool,
  generateMusicTool as unknown as AnyTool,
  generateImageTool as unknown as AnyTool,
  generateThumbnailTool as unknown as AnyTool,
  generateVideoTool as unknown as AnyTool,
  generateVideoCancelTool as unknown as AnyTool,
  generateVideoExtendTool as unknown as AnyTool,
  generateModelTool as unknown as AnyTool,
  generateRigTool as unknown as AnyTool,
];
