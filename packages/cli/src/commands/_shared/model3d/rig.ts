/**
 * A skeleton with walking and running clips for a finished 3D model (GLB),
 * by a catalog provider: paid. The one executor behind `vibe generate rig`
 * and the `generate_rig` tool. The model is checked here before anything is
 * sent; the job itself runs like any other 3D job (`executeModel3dJob`).
 */

import { basename, dirname, extname, resolve } from "node:path";

import { isProviderError, model3dCostUsd, resolveModel3d, type ModelSpec } from "@vibeframe/ai-providers";

import { defaultOutputPath } from "../default-output.js";
import { executorFailure, providerFailure, usageError, type ExecutorFailure } from "../../output.js";
import { clipPaths, executeModel3dJob, outputProblem, type CheckedJob, type GenerateModelSuccess, type RunJobOptions } from "./generate.js";
import { executeInspectModel } from "./inspect.js";
import { DEFAULT_MODEL3D_PROVIDER } from "./jobs.js";

/** What nothing here can check, and what goes wrong without it. */
export const RIG_NOTE =
  "The character must face +Z and be a humanoid with separate limbs; otherwise its legs bend sideways or the provider refuses it. `vibe edit model --turn` turns a model that faces elsewhere.";

/** A model this tall in meters is taken to be at its character's real height. */
export const RIG_HEIGHT_M = { min: 0.5, max: 3 } as const;

export interface GenerateRigRequest {
  /** The GLB file of the character, relative to `cwd`. */
  model: string;
  /** Default: `<name>-rigged.glb` beside the source, or the next free `<name>-rigged-N.glb`. */
  output?: string;
  /** How tall the character is, in meters. Default: the model's own height when it is a plausible one. */
  height?: number;
  /** Give the hands finger bones. */
  fingers?: boolean;
}

export interface GenerateRigOptions extends GenerateRigRequest, RunJobOptions {}

export interface CheckedRigRequest extends CheckedJob {
  success: true;
  /** Absolute path of the model to rig. */
  source: string;
  /** The height that is sent, in meters. */
  height: number;
}

const refuse = (message: string, suggestion?: string) => executorFailure(usageError(message, suggestion));

/** Check a request without a key and without a connection. */
export async function checkRigRequest(request: GenerateRigRequest & { cwd: string }): Promise<CheckedRigRequest | ExecutorFailure> {
  const provider = DEFAULT_MODEL3D_PROVIDER;
  if (request.height !== undefined && !(Number.isFinite(request.height) && request.height > 0)) return refuse("The height must be a number of meters above 0.");

  const source = resolve(request.cwd, request.model);
  const inspected = await executeInspectModel({ file: source });
  if (!inspected.success) return inspected;
  const { model, status, issues } = inspected.inspection;
  if (!model || status === "fail") {
    const found = issues.filter((issue) => issue.severity === "error").slice(0, 3).map((issue) => `${issue.code}: ${issue.message}`);
    return refuse(`${request.model} is broken and cannot be rigged. ${found.join(" ")}`, "Run `vibe inspect model` on it, and repair it or export it again.");
  }
  if (model.skins.count > 0) return refuse(`${request.model} already has a skeleton.`, "Rig the model it was made from, without a skeleton.");
  const own = model.bounds?.size[1] ?? 0;
  if (!(own > 0)) return refuse(`${request.model} has no height, so it is not a character that can be rigged.`);

  // Bounds are 32-bit floats: 1.7 reads as 1.7000000476837158.
  const measured = Number(own.toFixed(4));
  if (request.height === undefined && (measured < RIG_HEIGHT_M.min || measured > RIG_HEIGHT_M.max)) {
    return refuse(
      `${request.model} is ${Number(own.toPrecision(3))} m high, outside the ${RIG_HEIGHT_M.min} to ${RIG_HEIGHT_M.max} m a character is taken to have, so its real height has to be given.`,
      "Give the character's height in meters with --height.",
    );
  }

  let spec: ModelSpec;
  try {
    spec = resolveModel3d(provider, { rigModel: {} });
  } catch (error) {
    if (isProviderError(error)) return executorFailure(providerFailure(error.message, error.kind));
    throw error;
  }

  const dir = dirname(source);
  const output = request.output === undefined ? resolve(dir, defaultOutputPath(`${basename(source, extname(source))}-rigged.glb`, 1, dir, clipPaths)) : resolve(request.cwd, request.output);
  const problem = outputProblem(output, request.output);
  if (problem) return problem;
  if ([output, ...clipPaths(output)].includes(source)) return refuse(`The output ${request.output} would overwrite the model it is made from.`, "Choose another output name.");

  return { success: true, provider, spec, source, output, height: request.height ?? measured, costUsd: model3dCostUsd(spec, {}) };
}

export async function executeGenerateRig(options: GenerateRigOptions): Promise<GenerateModelSuccess | ExecutorFailure> {
  const checked = await checkRigRequest(options);
  if (!checked.success) return checked;
  return executeModel3dJob({ rigModel: { model: checked.source, heightMeters: checked.height, fingers: options.fingers === true } }, checked, options);
}
