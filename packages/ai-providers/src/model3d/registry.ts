/** The providers that make 3D models, and what a request to one costs. */

import { assertModelServed, findModel, listModels, type ModelSpec } from "../catalog/catalog.js";
import { FalModel3dProvider } from "../fal/FalModel3dProvider.js";
import { ProviderError } from "../shared/errors.js";
import type { Model3dGenerator, Model3dRigSource, Model3dViews } from "./contract.js";

export const MODEL3D_PROVIDERS = ["fal"] as const;

/** A ready generator for `provider`. */
export function createModel3dGenerator(provider: string, apiKey: string): Model3dGenerator {
  if (provider === "fal") return new FalModel3dProvider(apiKey);
  throw new ProviderError({ kind: "invalid-request", provider, message: `Unknown 3D provider "${provider}". Available: ${MODEL3D_PROVIDERS.join(", ")}.` });
}

/** The 3D models a user picks from, in catalog order. A several-views endpoint is not one: it runs when a request for its model has views. */
export function listModel3dChoices(provider?: string): ModelSpec[] {
  return listModels({ provider, kind: "model" }).filter((spec) => spec.viewsOf === undefined);
}

/** What decides a request's model and price; the files themselves are not looked at. */
export interface Model3dSelection {
  model?: string;
  rig?: boolean;
  detail?: boolean;
  views?: Model3dViews;
  rigModel?: Partial<Model3dRigSource>;
}

const viewsEndpoint = (spec: ModelSpec) => listModels({ provider: spec.provider, kind: "model" }).find((m) => m.viewsOf === spec.id);

/** The options only some models have, with how to tell and how to say it. */
const OPTIONS = [
  { asked: (r: Model3dSelection) => Object.values(r.views ?? {}).some((view) => view !== undefined), has: (spec: ModelSpec) => viewsEndpoint(spec) !== undefined, verb: "take more than one view" },
  { asked: (r: Model3dSelection) => r.detail === true, has: (spec: ModelSpec) => spec.price?.addOns?.detail !== undefined, verb: "make detailed geometry and textures" },
  { asked: (r: Model3dSelection) => r.rig === true, has: (spec: ModelSpec) => spec.price?.addOns?.rig !== undefined, verb: "add a skeleton" },
] as const;
const [VIEWS, DETAIL] = OPTIONS;

const nameOf = (spec: ModelSpec) => spec.aliases?.[0] ?? spec.id;

/**
 * The catalog model of a request. Views and detail pick a model that has
 * them when none is named. Throws `ProviderError` for an unknown or retired
 * model, or one that cannot do what is asked. The returned model's `id` can
 * be passed back as `model` with the same request.
 */
export function resolveModel3d(provider: string, request: Model3dSelection): ModelSpec {
  if (request.rigModel) return resolveRigModel(provider, request);

  const choices = listModel3dChoices(provider);
  const asked = OPTIONS.filter((option) => option.asked(request));
  const picks = asked.filter((option) => option === VIEWS || option === DETAIL);
  const named = request.model?.trim()
    ? findModel(provider, "model", request.model)
    : ((picks.length > 0 ? choices.find((spec) => picks.every((option) => option.has(spec))) : undefined) ?? findModel(provider, "model"));
  const spec = named?.viewsOf ? findModel(provider, "model", named.viewsOf) : named;
  if (!spec) {
    throw new ProviderError({ kind: "invalid-request", provider, message: `Unknown 3D model "${request.model}". Valid: ${choices.map(nameOf).join(", ")}.` });
  }

  const missing = asked.find((option) => !option.has(spec));
  if (missing) {
    const both = choices.filter((choice) => asked.every((option) => option.has(choice)));
    const able = both.length > 0 ? both : choices.filter(missing.has);
    const flags = able.map((choice) => `\`--model ${nameOf(choice)}\``).join(" or ");
    const hint = both.length > 0 ? ` Use ${flags}.` : able.length > 0 ? ` ${flags} can, but not with everything else this request asks for.` : "";
    throw new ProviderError({ kind: "unsupported", provider, message: `${spec.label} cannot ${missing.verb}.${hint}` });
  }
  const resolved = (VIEWS.asked(request) && viewsEndpoint(spec)) || spec;
  assertModelServed(resolved);
  return resolved;
}

function resolveRigModel(provider: string, request: Model3dSelection): ModelSpec {
  if (OPTIONS.some((option) => option.asked(request))) {
    throw new ProviderError({ kind: "invalid-request", provider, message: "Rigging a finished model takes no views, detail or rig option; those are for making a model from images." });
  }
  const spec = findModel(provider, "rig", request.model);
  if (!spec) {
    throw new ProviderError({ kind: "invalid-request", provider, message: `Unknown rigging model "${request.model}". Valid: ${listModels({ provider, kind: "rig" }).map(nameOf).join(", ")}.` });
  }
  assertModelServed(spec);
  return spec;
}

/** The list price of one request; undefined when the catalog has none. */
export function model3dCostUsd(spec: ModelSpec, request: { rig?: boolean; detail?: boolean }): number | undefined {
  if (!spec.price) return undefined;
  const { usd, addOns } = spec.price;
  return Number((usd + (request.rig ? (addOns?.rig ?? 0) : 0) + (request.detail ? (addOns?.detail ?? 0) : 0)).toFixed(6));
}
