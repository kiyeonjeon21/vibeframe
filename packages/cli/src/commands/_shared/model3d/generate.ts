/**
 * A 3D model (GLB) from one image, by a catalog provider: paid. The one
 * executor behind `vibe generate model` and the `generate_model` tool.
 *
 * The job is written to the project's job records as soon as the provider
 * accepts it, before waiting, so `vibe status job` can collect a job whose
 * wait was cut short without paying for it again. The finished model is
 * inspected like any other (`vibe inspect model`).
 */

import { existsSync } from "node:fs";
import { extname, resolve } from "node:path";

import { isProviderError, model3dCostUsd, resolveModel3d, type Model3dJob, type Model3dJobState, type ModelSpec } from "@vibeframe/ai-providers";

import { detectFileMime } from "../../../execution/artifacts.js";
import type { TakeContext } from "../../../takes/record.js";
import { defaultOutputPath } from "../default-output.js";
import { executorFailure, notFoundError, providerFailure, usageError, type ExecutorFailure, type StructuredError } from "../../output.js";
import { createJobRecord, writeJobRecord, type JobRecord } from "../status-jobs.js";
import { executeInspectModel, type ModelInspection } from "./inspect.js";
import { DEFAULT_MODEL3D_PROVIDER, MODEL3D_IMAGE_TYPES, runModel3d } from "./jobs.js";

export interface GenerateModelRequest {
  /** A local image file, relative to `cwd`, or an http(s) URL. */
  image: string;
  /** Default: `model.glb`, or the next free `model-N.glb`. */
  output?: string;
  /** Catalog model id or alias. Default: the catalog default. */
  model?: string;
  /** Add a humanoid skeleton with walking and running clips. */
  rig?: boolean;
}

export interface GenerateModelOptions extends GenerateModelRequest {
  cwd: string;
  /** False: return once the provider accepted the job. */
  wait?: boolean;
  waitTimeoutMs?: number;
  apiKey?: string;
  onSubmitted?: (job: Model3dJob) => void;
  onProgress?: (state: Model3dJobState) => void;
  take: TakeContext;
}

/** A request that can run, with its model and list price. */
export interface CheckedModelRequest {
  success: true;
  provider: string;
  spec: ModelSpec;
  /** Absolute path, or the URL. */
  image: string;
  /** Absolute path. */
  output: string;
  /** The catalog list price; undefined when the catalog has none. */
  costUsd?: number;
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
  let spec: ModelSpec;
  try {
    spec = resolveModel3d(provider, request);
  } catch (error) {
    if (isProviderError(error)) return executorFailure(providerFailure(error.message, error.kind));
    throw error;
  }
  const output = resolve(request.cwd, request.output ?? defaultOutputPath("model.glb", 1, request.cwd));
  if (extname(output).toLowerCase() !== ".glb") return executorFailure(usageError(`The output must be a .glb file, not ${request.output}.`));

  let image = request.image;
  if (!/^https?:\/\//i.test(image)) {
    image = resolve(request.cwd, image);
    if (!existsSync(image)) return executorFailure(notFoundError(request.image));
    const mime = await detectFileMime(image);
    if (!MODEL3D_IMAGE_TYPES.includes(mime)) {
      return executorFailure(usageError(`${request.image} is not an image a 3D model can be made from: its content is ${mime}, not ${MODEL3D_IMAGE_TYPES.join(", ")}.`));
    }
  }
  return { success: true, provider, spec, image, output, costUsd: model3dCostUsd(spec, request) };
}

const collectLater = (failure: StructuredError, record: JobRecord): StructuredError => ({ ...failure, error: `${failure.error} (job ${record.id})` });

export async function executeGenerateModel(options: GenerateModelOptions): Promise<GenerateModelSuccess | ExecutorFailure> {
  const checked = await checkModelRequest(options);
  if (!checked.success) return checked;
  const { provider, spec, image, output, costUsd } = checked;

  let record: JobRecord | undefined;
  const result = await runModel3d({
    image,
    provider,
    model: spec.id,
    rig: options.rig,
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
