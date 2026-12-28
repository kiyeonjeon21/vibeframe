/**
 * model.generate through the execution contract: a 3D model from an image,
 * as a durable job. The request is checked and planned here; submitting it
 * and reading its job are `runModel3d`'s and the provider's.
 */

import { existsSync } from "node:fs";

import { createModel3dGenerator, isProviderError, model3dCostUsd, resolveModel3d } from "@vibeframe/ai-providers";

import { MODEL3D_IMAGE_TYPES, MODEL3D_PROVIDER_ENV, MODEL3D_PROVIDER_LABELS, DEFAULT_MODEL3D_PROVIDER, runModel3d } from "../commands/_shared/model3d/jobs.js";
import { failureFromError, notFoundError, usageError, type StructuredError } from "../commands/output.js";
import { resolveWorkspaceApiKey } from "../utils/api-key.js";
import { artifactFor, detectFileMime, GLB_MIME, mimeForExtension } from "./artifacts.js";
import type { ExecutionContext, Location, ProviderDescriptor } from "./contract.js";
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

/** The provider and catalog model of a request, or why it is refused. Resolves no key and touches no file. */
export function resolveModelTarget(descriptor: { providers: ProviderDescriptor[] }, params: Params): { failure: StructuredError; code: TargetRefusalCode } | { target: ModelTarget } {
  const provider = (params.provider as string | undefined) ?? DEFAULT_MODEL3D_PROVIDER;
  const location = descriptor.providers.find((p) => p.id === provider)?.location ?? "remote";
  try {
    const spec = resolveModel3d(provider, { model: params.model as string | undefined, rig: params.rig === true });
    return { target: { kind: "model", provider, model: spec.id, location, mock: false } };
  } catch (error) {
    const kind = isProviderError(error) ? error.kind : undefined;
    const code = kind === "unsupported" ? "unsupported_parameter" : kind === "model-retired" ? "retired_model" : "unknown_model";
    return { failure: failureFromError(error, "model.generate refused"), code };
  }
}

/** Check the image, the output path and the workspace's key of a resolved request, and plan its job. */
export async function planModelGenerate(target: ModelTarget, params: Params, ctx: ExecutionContext): Promise<{ failure: StructuredError } | { plan: ExternalPlan }> {
  const { provider, model } = target;
  const rig = params.rig === true;
  const image = resolveFileParam("image", params.image as string, ctx, "input");
  if ("failure" in image) return image;
  if (!existsSync(image.path)) return { failure: notFoundError(params.image as string) };
  const mime = await detectFileMime(image.path);
  if (!MODEL3D_IMAGE_TYPES.includes(mime)) {
    return { failure: usageError(`model.generate cannot read ${params.image as string} as its image: its content is ${mime}, not one of ${MODEL3D_IMAGE_TYPES.join(", ")}.`) };
  }

  let output: string | undefined;
  if (params.output !== undefined) {
    const raw = params.output as string;
    const resolved = resolveFileParam("output", raw, ctx, "output");
    if ("failure" in resolved) return resolved;
    output = resolved.path;
    if (mimeForExtension(output) !== GLB_MIME) return { failure: usageError(`model.generate writes .glb, not ${raw}.`) };
    const exists = existingOutput("model.generate", raw, output, ctx.replaceOutput);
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
      inputs: [await artifactFor(image.path, "input")],
      ...(output ? { output, outputMimeType: GLB_MIME } : {}),
      expectedCostUsd: async () => model3dCostUsd(resolveModel3d(provider, { model }), { rig }),
      submit: (onSubmitted) => runModel3d({ image: image.path, provider, model, rig, apiKey, onSubmitted, take }),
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
