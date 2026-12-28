/**
 * The 3D models and their list prices as help text, read from the catalog for
 * the commands, the MCP tools and the capability descriptors.
 */

import { findModel, listModel3dChoices, listModels } from "@vibeframe/ai-providers";

import { DEFAULT_MODEL3D_PROVIDER } from "./jobs.js";

/** The models with their list price, for help text: "trellis $0.02 (default), tripo $0.4, ...". */
export function model3dChoices(): string {
  return listModel3dChoices()
    .map((m) => `${m.aliases?.[0] ?? m.id} $${m.price?.usd}${m.default ? " (default)" : ""}`)
    .join(", ");
}

/** The models that have a paid option, with what it adds, for help text: "meshy, +$0.2". */
export function model3dOptionChoices(option: "rig" | "detail"): string {
  return listModel3dChoices()
    .flatMap((m) => (m.price?.addOns?.[option] === undefined ? [] : [`${m.aliases?.[0] ?? m.id}, +$${m.price.addOns[option]}`]))
    .join("; ");
}

/** The model that takes several views and what it costs, for help text: "tripo, $0.4". */
export function viewsChoice(): string {
  return listModels({ kind: "model" })
    .flatMap((endpoint) => listModel3dChoices().filter((m) => m.id === endpoint.viewsOf).map((m) => `${m.aliases?.[0] ?? m.id}, $${endpoint.price?.usd}`))
    .join("; ");
}

/** What rigging a finished model costs, for help text: "$0.2". */
export const rigPrice = (): string => `$${findModel(DEFAULT_MODEL3D_PROVIDER, "rig")?.price?.usd}`;
