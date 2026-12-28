/** The providers that make 3D models, and what a request to one costs. */

import { assertModelServed, findModel, modelAliases, type ModelSpec } from "../catalog/catalog.js";
import { FalModel3dProvider } from "../fal/FalModel3dProvider.js";
import { ProviderError } from "../shared/errors.js";
import type { Model3dGenerator } from "./contract.js";

export const MODEL3D_PROVIDERS = ["fal"] as const;

/** A ready generator for `provider`. */
export function createModel3dGenerator(provider: string, apiKey: string): Model3dGenerator {
  if (provider === "fal") return new FalModel3dProvider(apiKey);
  throw new ProviderError({ kind: "invalid-request", provider, message: `Unknown 3D provider "${provider}". Available: ${MODEL3D_PROVIDERS.join(", ")}.` });
}

/** The catalog model of a request. Throws `ProviderError` for an unknown or retired model, or one that cannot do what is asked. */
export function resolveModel3d(provider: string, request: { model?: string; rig?: boolean }): ModelSpec {
  const spec = findModel(provider, "model", request.model);
  if (!spec) {
    throw new ProviderError({ kind: "invalid-request", provider, message: `Unknown 3D model "${request.model}". Valid: ${modelAliases(provider, "model").join(", ")}.` });
  }
  assertModelServed(spec);
  if (request.rig && spec.price?.addOns?.rig === undefined) {
    throw new ProviderError({ kind: "unsupported", provider, message: `${spec.label} cannot add a skeleton. Use \`--model meshy\`.` });
  }
  return spec;
}

/** The list price of one generation; undefined when the catalog has none. */
export function model3dCostUsd(spec: ModelSpec, request: { rig?: boolean }): number | undefined {
  if (!spec.price) return undefined;
  return Number((spec.price.usd + (request.rig ? (spec.price.addOns?.rig ?? 0) : 0)).toFixed(6));
}
