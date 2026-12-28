/**
 * model.generate and model.rig through the execution contract: a 3D model
 * from images, or a skeleton for a finished one, as a durable job. The request
 * is checked and planned here; submitting it and reading its job are
 * `runModel3d`'s and the provider's.
 */

import { existsSync } from "node:fs";

import {
  createModel3dGenerator,
  isProviderError,
  model3dCostUsd,
  resolveModel3d,
  type Model3dRequest,
  type Model3dSelection,
  type Model3dViews,
} from "@vibeframe/ai-providers";

import { MODEL3D_IMAGE_TYPES, MODEL3D_PROVIDER_ENV, MODEL3D_PROVIDER_LABELS, DEFAULT_MODEL3D_PROVIDER, runModel3d } from "../commands/_shared/model3d/jobs.js";
import { checkRigRequest } from "../commands/_shared/model3d/rig.js";
import { failureFromError, notFoundError, usageError, type StructuredError } from "../commands/output.js";
import { resolveWorkspaceApiKey } from "../utils/api-key.js";
import { artifactFor, detectFileMime, GLB_MIME, mimeForExtension } from "./artifacts.js";
import type { CapabilityDescriptor, ExecutionContext, Location, OperationId } from "./contract.js";
import { existingOutput, resolveFileParam, takeCommandFor } from "./execute.js";
import type { ExternalJobs, ExternalPlan } from "./external.js";
import type { TargetRefusalCode } from "./video-generate.js";

type Params = Record<string, unknown>;

export interface ModelTarget {
  kind: "model";
  provider: string;
  /** Catalog id of the model. */
  model: string;
  location: Location;
  mock: false;
}

const VIEWS = ["left", "back", "right"] as const;

/** What of a request decides its model and price. */
export function modelSelection(operation: OperationId, params: Params): Model3dSelection {
  const model = params.model as string | undefined;
  if (operation === "model.rig") return { model, rigModel: {} };
  const views: Model3dViews = Object.fromEntries(VIEWS.flatMap((side) => (params[side] === undefined ? [] : [[side, params[side]]])));
  return { model, rig: params.rig === true, detail: params.detail === true, views };
}

/** The provider and catalog model of a request, or why it is refused. Resolves no key and touches no file. */
export function resolveModelTarget(descriptor: Pick<CapabilityDescriptor, "operation" | "providers">, params: Params): { failure: StructuredError; code: TargetRefusalCode } | { target: ModelTarget } {
  const provider = (params.provider as string | undefined) ?? DEFAULT_MODEL3D_PROVIDER;
  const location = descriptor.providers.find((p) => p.id === provider)?.location ?? "remote";
  try {
    const spec = resolveModel3d(provider, modelSelection(descriptor.operation, params));
    return { target: { kind: "model", provider, model: spec.id, location, mock: false } };
  } catch (error) {
    const kind = isProviderError(error) ? error.kind : undefined;
    const code = kind === "unsupported" ? "unsupported_parameter" : kind === "model-retired" ? "retired_model" : "unknown_model";
    return { failure: failureFromError(error, `${descriptor.operation} refused`), code };
  }
}

/** Check the images, the output path and the workspace's key of a resolved request, and plan its job. */
export async function planModelGenerate(target: ModelTarget, params: Params, ctx: ExecutionContext): Promise<{ failure: StructuredError } | { plan: ExternalPlan }> {
  const files: Record<string, string> = {};
  for (const name of ["image", ...VIEWS]) {
    const raw = params[name] as string | undefined;
    if (raw === undefined) continue;
    const file = resolveFileParam(name, raw, ctx, "input");
    if ("failure" in file) return file;
    if (!existsSync(file.path)) return { failure: notFoundError(raw) };
    const mime = await detectFileMime(file.path);
    if (!MODEL3D_IMAGE_TYPES.includes(mime)) {
      return { failure: usageError(`model.generate cannot read ${raw} as its ${name === "image" ? name : `${name} image`}: its content is ${mime}, not one of ${MODEL3D_IMAGE_TYPES.join(", ")}.`) };
    }
    files[name] = file.path;
  }
  const { image, ...views } = files;
  const request = { image, rig: params.rig === true, detail: params.detail === true, ...(Object.keys(views).length > 0 ? { views } : {}) };
  return planModelJob("model.generate", target, request, Object.values(files), params, ctx);
}

/** Check the model to rig, the output path and the workspace's key of a resolved request, and plan its job. */
export async function planModelRig(target: ModelTarget, params: Params, ctx: ExecutionContext): Promise<{ failure: StructuredError } | { plan: ExternalPlan }> {
  const input = resolveFileParam("input", params.input as string, ctx, "input");
  if ("failure" in input) return input;
  const checked = await checkRigRequest({ model: params.input as string, height: params.height as number | undefined, cwd: ctx.cwd });
  if (!checked.success) return { failure: checked.failure };
  const rigModel = { model: checked.source, heightMeters: checked.height, fingers: params.fingers === true };
  return planModelJob("model.rig", target, { rigModel }, [checked.source], params, ctx);
}

/** The plan of a request whose files, `inputs`, are checked: its output, its key, its price and its one submit. */
async function planModelJob(
  operation: OperationId,
  target: ModelTarget,
  request: Omit<Model3dRequest, "model">,
  inputs: string[],
  params: Params,
  ctx: ExecutionContext,
): Promise<{ failure: StructuredError } | { plan: ExternalPlan }> {
  const { provider, model } = target;
  let output: string | undefined;
  if (params.output !== undefined) {
    const raw = params.output as string;
    const resolved = resolveFileParam("output", raw, ctx, "output");
    if ("failure" in resolved) return resolved;
    output = resolved.path;
    if (mimeForExtension(output) !== GLB_MIME) return { failure: usageError(`${operation} writes .glb, not ${raw}.`) };
    const exists = existingOutput(operation, raw, output, ctx.replaceOutput);
    if (exists) return { failure: exists };
  }

  let apiKey: string;
  try {
    apiKey = await resolveWorkspaceApiKey(MODEL3D_PROVIDER_ENV[provider], MODEL3D_PROVIDER_LABELS[provider], ctx.cwd);
  } catch (error) {
    return { failure: failureFromError(error) };
  }
  const take = { via: ctx.via, command: takeCommandFor(ctx.via, "job submit", "job_submit"), cwd: ctx.cwd };
  return {
    plan: {
      provider,
      model,
      inputs: await Promise.all(inputs.map((path) => artifactFor(path, "input"))),
      ...(output ? { output, outputMimeType: GLB_MIME } : {}),
      expectedCostUsd: async () => model3dCostUsd(resolveModel3d(provider, { ...request, model }), request),
      submit: (onSubmitted) => runModel3d({ ...request, provider, model, apiKey, onSubmitted, take }),
    },
  };
}

/** The 3D jobs of `provider`, polled and cancelled with the key the workspace `cwd` resolves to. */
export async function openModelJobs(provider: string, cwd: string): Promise<ExternalJobs> {
  const generator = createModel3dGenerator(provider, await resolveWorkspaceApiKey(MODEL3D_PROVIDER_ENV[provider], MODEL3D_PROVIDER_LABELS[provider], cwd));
  return {
    async poll(handle) {
      const state = await generator.getModelJob(handle);
      return {
        status: state.status,
        error: state.error,
        download: () => Promise.all((state.files ?? []).map(async (file) => ({ ...(await generator.fetchModelFile(file)), mimeType: GLB_MIME }))),
      };
    },
    cancel: (handle) => generator.cancelModelJob(handle),
  };
}
