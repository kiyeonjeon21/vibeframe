/**
 * A 3D model (GLB) from one image or several views, by a catalog provider:
 * paid. The one executor behind `vibe generate model` and the
 * `generate_model` tool; `rig.ts` runs its jobs through here too.
 *
 * The job is written to the project's job records as soon as the provider
 * accepts it, before waiting, so `vibe status job` can collect a job whose
 * wait was cut short without paying for it again. The finished model is
 * inspected like any other (`vibe inspect model`).
 */

import { existsSync } from "node:fs";
import { extname, resolve } from "node:path";

import { isProviderError, model3dCostUsd, resolveModel3d, type Model3dJob, type Model3dJobState, type Model3dRequest, type Model3dViews, type ModelSpec } from "@vibeframe/ai-providers";

import { detectFileMime } from "../../../execution/artifacts.js";
import type { TakeContext } from "../../../takes/record.js";
import { defaultOutputPath } from "../default-output.js";
import { executorFailure, notFoundError, providerFailure, usageError, type ExecutorFailure, type StructuredError } from "../../output.js";
import { createJobRecord, writeJobRecord, type JobRecord } from "../status-jobs.js";
import { executeInspectModel, type ModelInspection } from "./inspect.js";
import { DEFAULT_MODEL3D_PROVIDER, MODEL3D_IMAGE_TYPES, model3dClipPaths, runModel3d } from "./jobs.js";

export interface GenerateModelRequest {
  /** A local image file, relative to `cwd`, or an http(s) URL. The front, when there are other views. */
  image: string;
  /** Pictures of the same object from its other sides, given like `image`. */
  back?: string;
  left?: string;
  right?: string;
  /** Default: `model.glb`, or the next free `model-N.glb`. */
  output?: string;
  /** Catalog model id or alias. Default: the catalog default. */
  model?: string;
  /** Add a humanoid skeleton with walking and running clips. */
  rig?: boolean;
  /** Ask for detailed geometry and textures. */
  detail?: boolean;
}

/** How to run a checked 3D request. */
export interface RunJobOptions {
  cwd: string;
  /** False: return once the provider accepted the job. */
  wait?: boolean;
  waitTimeoutMs?: number;
  apiKey?: string;
  onSubmitted?: (job: Model3dJob) => void;
  onProgress?: (state: Model3dJobState) => void;
  take: TakeContext;
}

export interface GenerateModelOptions extends GenerateModelRequest, RunJobOptions {}

/** Where a 3D request that can run goes, and its list price. */
export interface CheckedJob {
  provider: string;
  spec: ModelSpec;
  /** Absolute path. */
  output: string;
  /** The catalog list price; undefined when the catalog has none. */
  costUsd?: number;
}

export interface CheckedModelRequest extends CheckedJob {
  success: true;
  /** Absolute path, or the URL. */
  image: string;
  /** The other views, as absolute paths or URLs; undefined without any. */
  views?: Model3dViews;
}

export interface GenerateModelSuccess {
  success: true;
  /** `running`: the provider has the job; collect it with `statusCommand`. */
  status: "completed" | "running";
  provider: string;
  model: string;
  costUsd?: number;
  taskId: string;
  jobId: string;
  statusCommand: string;
  takeId?: string;
  outputPath?: string;
  /** The other files of a rigged model: the same character with one clip each. */
  clips: Array<{ name: string; path: string }>;
  /** The report of the finished model. */
  inspection?: ModelInspection;
  warnings: string[];
}

/** What a report of the result carries, beside its cost and warnings. */
export function generatedModelData(result: GenerateModelSuccess): Record<string, unknown> {
  const { status, provider, model, taskId, jobId, statusCommand, takeId, outputPath, clips, inspection } = result;
  return { status, provider, model, taskId, jobId, statusCommand, takeId, outputPath, clips, inspection };
}

/** Check a request without a key and without a connection. */
export async function checkModelRequest(request: GenerateModelRequest & { cwd: string }): Promise<CheckedModelRequest | ExecutorFailure> {
  const provider = DEFAULT_MODEL3D_PROVIDER;
  const { image, left, back, right } = request;
  const views = left !== undefined || back !== undefined || right !== undefined ? { left, back, right } : undefined;
  let spec: ModelSpec;
  try {
    spec = resolveModel3d(provider, { ...request, views });
  } catch (error) {
    if (isProviderError(error)) return executorFailure(providerFailure(error.message, error.kind));
    throw error;
  }
  const output = resolve(request.cwd, request.output ?? defaultOutputPath("model.glb", 1, request.cwd, request.rig ? clipPaths : undefined));
  const problem = outputProblem(output, request.output);
  if (problem) return problem;

  const files: Record<string, string> = {};
  for (const [name, file] of Object.entries({ image, ...views })) {
    if (file === undefined) continue;
    if (/^https?:\/\//i.test(file)) {
      files[name] = file;
      continue;
    }
    const path = resolve(request.cwd, file);
    if (!existsSync(path)) return executorFailure(notFoundError(file));
    const mime = await detectFileMime(path);
    if (!MODEL3D_IMAGE_TYPES.includes(mime)) {
      return executorFailure(usageError(`${file} is not an image a 3D model can be made from: its content is ${mime}, not ${MODEL3D_IMAGE_TYPES.join(", ")}.`));
    }
    files[name] = path;
  }
  const { image: front, ...sides } = files;
  return { success: true, provider, spec, image: front, ...(views ? { views: sides } : {}), output, costUsd: model3dCostUsd(spec, request) };
}

/** The clips a rigged model saved to `output` comes with. */
export const clipPaths = (output: string): string[] => model3dClipPaths(output).map((clip) => clip.path);

export function outputProblem(output: string, given: string | undefined): ExecutorFailure | undefined {
  return extname(output).toLowerCase() === ".glb" ? undefined : executorFailure(usageError(`The output must be a .glb file, not ${given}.`));
}

const collectLater = (failure: StructuredError, record: JobRecord): StructuredError => ({ ...failure, error: `${failure.error} (job ${record.id})` });

export async function executeGenerateModel(options: GenerateModelOptions): Promise<GenerateModelSuccess | ExecutorFailure> {
  const checked = await checkModelRequest(options);
  if (!checked.success) return checked;
  const { image, views } = checked;
  return executeModel3dJob({ image, views, rig: options.rig, detail: options.detail }, checked, options);
}

/** Run a checked 3D request: one job, its record, its take, its saved files, and the report of the finished model. */
export async function executeModel3dJob(request: Omit<Model3dRequest, "model">, checked: CheckedJob, options: RunJobOptions): Promise<GenerateModelSuccess | ExecutorFailure> {
  const { provider, spec, output, costUsd } = checked;
  let record: JobRecord | undefined;
  const result = await runModel3d({
    ...request,
    provider,
    model: spec.id,
    apiKey: options.apiKey,
    output: options.wait === false ? undefined : output,
    waitTimeoutMs: options.waitTimeoutMs,
    onSubmitted: async (job) => {
      record = createJobRecord({
        jobType: "generate-model",
        provider,
        providerTaskId: job.id,
        providerJob: job,
        workingDirectory: options.cwd,
        command: options.take.command,
        outputPath: output,
      });
      await writeJobRecord(record);
      options.onSubmitted?.(job);
    },
    onProgress: options.onProgress,
    take: { ...options.take, cwd: options.cwd },
  });

  if (record) {
    record = {
      ...record,
      status: result.status === "submitted" ? "running" : result.status,
      updatedAt: new Date().toISOString(),
      ...(result.takeId ? { takeId: result.takeId } : {}),
      ...(result.status === "failed" ? { error: result.error } : {}),
    };
    await writeJobRecord(record);
  }
  if (result.status === "failed" || !record) {
    const failure = providerFailure(result.error ?? "3D generation failed", result.errorKind);
    return executorFailure(record ? collectLater(failure, record) : failure);
  }

  const warnings: string[] = [];
  if (result.takeError) warnings.push(result.takeError);
  const done = result.status === "completed";
  if (!done && result.error) warnings.push(`The job was accepted but its result was not collected: ${result.error} Do not run the command again; use the status command.`);

  let inspection: ModelInspection | undefined;
  if (done) {
    const inspected = await executeInspectModel({ file: output });
    if (inspected.success) {
      inspection = inspected.inspection;
      if (inspection.status === "fail") warnings.push("The model has errors; see `vibe inspect model`.");
    } else warnings.push(`The provider's file could not be inspected: ${inspected.error}`);
  }
  return {
    success: true,
    status: done ? "completed" : "running",
    provider,
    model: spec.id,
    costUsd,
    taskId: record.providerTaskId,
    jobId: record.id,
    statusCommand: record.retryWith[0],
    ...(result.takeId ? { takeId: result.takeId } : {}),
    ...(done ? { outputPath: output } : {}),
    clips: result.saved.filter((file) => file.name !== "model"),
    ...(inspection ? { inspection } : {}),
    warnings,
  };
}
