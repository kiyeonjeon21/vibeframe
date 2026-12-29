/**
 * A character's reference sheet: what it is made from, where it goes, and
 * whether a build has to make it. The plan prices from the same answer the
 * build acts on.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { isFreshCanonicalAsset, readAssetMetadata } from "./build-asset-metadata.js";
import { characterCacheDescriptor, type CacheAssetDescriptor } from "./build-cache.js";
import { forces, type BuildForce } from "./build-force.js";

export interface CharacterSheet {
  prompt: string;
  /** Project-relative path of the sheet. */
  path: string;
  cache: CacheAssetDescriptor;
  options: { quality: "standard" | "hd"; size: string };
  /** `ready`: the file is current; `cached`: copy it from the content cache; `generate`: a paid image. */
  state: "ready" | "cached" | "generate";
}

export function characterSheet(opts: {
  projectDir: string;
  name: string;
  description: string;
  provider: string;
  quality: "standard" | "hd";
  size: string;
  model?: string;
  force?: BuildForce;
}): CharacterSheet {
  const { projectDir, name, provider, quality, size } = opts;
  const prompt = characterSheetPrompt(name, opts.description);
  const path = `assets/character-${name}.png`;
  const cache = characterCacheDescriptor({ name, cue: prompt, provider, quality, size, model: opts.model });
  const options = { quality, size };
  const sheet = { prompt, path, cache, options };
  if (forces(opts.force, "character")) return { ...sheet, state: "generate" };
  const current =
    existsSync(join(projectDir, path)) &&
    // A sheet without metadata was put there by the user: keep it.
    (!readAssetMetadata(projectDir, "character", name) ||
      isFreshCanonicalAsset({ projectDir, kind: "character", beatId: name, cue: prompt, provider, options, cacheKey: cache.key }));
  if (current) return { ...sheet, state: "ready" };
  return { ...sheet, state: existsSync(join(projectDir, cache.path)) ? "cached" : "generate" };
}

/** Turnaround character-sheet prompt — leads with a frontal face close-up so
 * downstream scene edits have a strong identity anchor (faces in a pure
 * turnaround are too small to hold identity across scenes). */
function characterSheetPrompt(name: string, description: string): string {
  return [
    `Character reference sheet of an original fictional character named ${name}: ${description}.`,
    "Top row: ONE large, sharp, evenly-lit frontal close-up of the FACE (head and shoulders) as the primary identity anchor — clear eyes, nose, jawline, and skin detail.",
    "Bottom row: three full-body views side by side — front, side profile, and back.",
    "The face, facial features, hairstyle, hair color, outfit, and body proportions must be IDENTICAL across the close-up and all three views.",
    "Plain light-grey studio background, even neutral lighting, no props.",
    "Photorealistic, professional concept-art character sheet layout.",
  ].join(" ");
}
