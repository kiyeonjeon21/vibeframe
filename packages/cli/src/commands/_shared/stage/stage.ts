/**
 * A stage: one 3D shot described as data (`*.stage.json`, experimental). It
 * names GLB files, where they stand and which clip they play, the camera's
 * keys, the lights, the floor, what is around, and how it is filmed. Units and
 * axes are glTF's: meters, +Y up; angles are in degrees.
 *
 * `prepareStage` checks the file and its models and copies them, with the
 * Three.js runtime, into a project, so the scene renders offline.
 */

import { existsSync } from "node:fs";
import { copyFile, mkdir, open, readFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { hashFile } from "../../../takes/take.js";
import { executorFailure, notFoundError, usageError, type ExecutorFailure } from "../../output.js";
import { executeInspectModel } from "../model3d/inspect.js";
import { DEFAULT_SAMPLES } from "./samples.js";
import { EASES } from "./timeline.js";

export const STAGE_VERSION = "0";
const MAX_SAMPLES = 256;
/** Project-relative directories of the copied models and of the runtime. */
export const STAGE_MODELS_DIR = "assets/models";
export const STAGE_ENVIRONMENTS_DIR = "assets/environments";
export const STAGE_TEXTURES_DIR = "assets/textures";
export const STAGE_RUNTIME = "assets/vendor/stage/runtime.js";

const number = z.number().finite();
const vec3 = z.tuple([number, number, number]);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a color like #1a2b3c");
const key = { time: number.min(0), ease: z.enum(EASES).optional() };

const ascending = (keys: Array<{ time: number }>) => keys.every((k, i) => i === 0 || k.time > keys[i - 1].time);
const ASCENDING = "each key's time must be later than the one before";

const clipSchema = z.strictObject({
  name: z.string().min(1),
  offset: number.min(0).optional(),
  speed: number.positive().optional(),
  loop: z.boolean().optional(),
});

const modelSchema = z
  .strictObject({
    /** Path of the .glb file, relative to the stage file. */
    src: z.string().min(1),
    /** When given, the file must have exactly these bytes. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be a sha256 in lowercase hex").optional(),
    position: vec3.optional(),
    rotation: vec3.optional(),
    scale: number.positive().optional(),
    clip: clipSchema.optional(),
    /** Movement over time, instead of `position` and `rotation`. */
    path: z.array(z.strictObject({ ...key, position: vec3, rotation: vec3.optional() })).min(1).refine(ascending, ASCENDING).optional(),
  })
  .refine((model) => !(model.path && (model.position || model.rotation)), "give either path, or position and rotation");

const lightSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("directional"), position: vec3, color: color.optional(), intensity: number.min(0).optional(), shadow: z.boolean().optional(), angle: number.min(0).max(45).optional() }),
  z.strictObject({ type: z.literal("point"), position: vec3, color: color.optional(), intensity: number.min(0).optional() }),
  /** `angle` is the whole width of the cone; `softness` is how much of it fades out at the edge. */
  z.strictObject({ type: z.literal("spot"), position: vec3, target: vec3, color: color.optional(), intensity: number.min(0).optional(), angle: number.min(1).max(170).optional(), softness: number.min(0).max(1).optional(), shadow: z.boolean().optional() }),
]);

const part = number.min(0).max(1);

const TILE_PICTURES = ["color", "normal", "roughness"] as const;

/** A flat floor at y = 0. */
const groundSchema = z.strictObject({
  color: color.optional(),
  radius: number.positive().optional(),
  /** Pictures of a surface, repeated every `size` meters. Paths are relative to the stage file. */
  tile: z
    .strictObject({ color: z.string().min(1).optional(), normal: z.string().min(1).optional(), roughness: z.string().min(1).optional(), size: number.positive().optional() })
    .refine((tile) => TILE_PICTURES.some((name) => tile[name]), "give at least one of color, normal and roughness")
    .optional(),
  /** 0 is dry, 1 is under water. */
  wetness: part.optional(),
});

/** Everything around the stage: the backdrop, the reflections and the light from all sides. */
const environmentSchema = z
  .strictObject({
    /** A gradient, with an optional glow around the direction `toward`. */
    sky: z.strictObject({ top: color, horizon: color, glow: color.optional(), toward: vec3.optional() }).optional(),
    /** Path of an equirectangular .hdr picture, relative to the stage file. */
    src: z.string().min(1).optional(),
    /** Degrees the picture is turned about the vertical. */
    rotation: number.optional(),
    intensity: number.min(0).max(100).optional(),
    /** How much of it surfaces mirror. */
    reflections: part.optional(),
  })
  .refine((environment) => !environment.sky !== !environment.src, "give either sky or src")
  .refine((environment) => environment.rotation === undefined || environment.src, "rotation turns the picture in src; a sky has toward");

/** How the shot is filmed. */
const lookSchema = z.strictObject({
  /** Passes averaged into each frame. */
  samples: z.number().int().min(1).max(MAX_SAMPLES).optional(),
  exposure: number.min(0).max(100).optional(),
  contrast: part.optional(),
  bloom: part.optional(),
  vignette: part.optional(),
  grain: part.optional(),
  /** Blur in front of and behind `distance` meters; by default the distance to the camera's target. */
  focus: z.strictObject({ aperture: number.positive().max(1), distance: number.positive().optional() }).optional(),
  /** Seconds the shutter is open: what moves meanwhile is blurred. */
  shutter: number.min(0).max(1).optional(),
});

export const stageSchema = z.strictObject({
  version: z.literal(STAGE_VERSION),
  /** Seconds. A longer scene (a longer narration) holds the last camera key. */
  duration: number.positive().max(600),
  background: color.optional(),
  /** Strength of the soft light from all around. */
  ambient: number.min(0).optional(),
  environment: environmentSchema.optional(),
  /** Air that hides what is far away. Its color is the horizon's by default. */
  fog: z.strictObject({ density: number.min(0).max(1), color: color.optional() }).optional(),
  look: lookSchema.optional(),
  ground: groundSchema.optional(),
  models: z.array(modelSchema).min(1).max(100),
  camera: z.array(z.strictObject({ ...key, position: vec3, target: vec3, fov: number.min(1).max(170).optional() })).min(1).refine(ascending, ASCENDING),
  /** Default: one key light with a shadow, or only the environment when there is one. */
  lights: z.array(lightSchema).max(16).optional(),
}).refine((stage) => !(stage.environment && stage.ambient !== undefined), "ambient is the light without an environment; use environment.intensity")
  .refine((stage) => !stage.ground?.wetness || stage.environment || stage.look, "ground.wetness needs an environment or a look: its reflections are averaged over many passes");

export type Stage = z.infer<typeof stageSchema>;

const refuse = (message: string, suggestion?: string) => executorFailure(usageError(message, suggestion));

/** Read a stage file. Fails with the place and the reason of every problem. */
export async function readStage(file: string): Promise<{ success: true; stage: Stage } | ExecutorFailure> {
  const path = resolve(file);
  if (!existsSync(path)) return executorFailure(notFoundError(file));
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, "utf-8"));
  } catch (error) {
    return refuse(`${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = stageSchema.safeParse(json);
  if (parsed.success) return { success: true, stage: parsed.data };
  const problems = parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "stage"}: ${issue.message}`);
  return refuse(`${file} is not a valid stage: ${problems.join("; ")}`, "The format: https://github.com/kiyeonjeon21/vibeframe/blob/main/docs/stage.md");
}

/** The built browser runtime: next to the CLI bundle, its tool subpath or the MCP server bundle, or the build of a source checkout. */
function runtimeFile(): string {
  const found = ["./stage/runtime.js", "../../stage/runtime.js", "../../../../dist/stage/runtime.js"]
    .map((candidate) => fileURLToPath(new URL(candidate, import.meta.url)))
    .find((candidate) => existsSync(candidate));
  if (!found) throw new Error("The 3D stage runtime is missing. Reinstall VibeFrame, or run `pnpm build` in a source checkout.");
  return found;
}

const isRelative = (src: string) => !isAbsolute(src) && !/^[a-z][a-z0-9+.-]*:/i.test(src);

/** The name of a file's copy: its own name and its content's. */
function copyName(source: string, sha256: string, fallback: string): string {
  const name = basename(source, extname(source)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || fallback;
  return `${name}-${sha256.slice(0, 12)}`;
}

async function isRadiance(file: string): Promise<boolean> {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(512), 0, 512, 0);
    const head = buffer.toString("latin1", 0, bytesRead);
    return head.startsWith("#?") && head.includes("FORMAT=32-bit_rle_rgbe");
  } finally {
    await handle.close();
  }
}

/** The extension of a picture browsers can draw, from its first bytes. */
async function pictureType(file: string): Promise<".png" | ".jpg" | ".webp" | null> {
  const handle = await open(file);
  try {
    const { buffer } = await handle.read(Buffer.alloc(12), 0, 12, 0);
    const head = buffer.toString("latin1");
    if (head.startsWith("\x89PNG\r\n")) return ".png";
    if (head.startsWith("\xff\xd8\xff")) return ".jpg";
    return head.startsWith("RIFF") && head.endsWith("WEBP") ? ".webp" : null;
  } finally {
    await handle.close();
  }
}

export interface PreparedStage {
  success: true;
  /** The stage with every `src` a project-relative path. */
  stage: Stage;
  warnings: string[];
  /** Copy the models, the pictures and the runtime into the project. */
  install: () => Promise<void>;
}

/** Check a stage file and every model it names, writing nothing yet. */
export async function prepareStage(file: string, projectDir: string): Promise<PreparedStage | ExecutorFailure> {
  const read = await readStage(file);
  if (!read.success) return read;
  const warnings: string[] = [];
  const copies = new Map<string, string>();
  const models: Stage["models"] = [];

  for (const [index, model] of read.stage.models.entries()) {
    const at = `models.${index}`;
    if (!isRelative(model.src)) return refuse(`${at}.src must be a path relative to the stage file; got ${model.src}.`);
    const source = resolve(dirname(resolve(file)), model.src);
    const inspected = await executeInspectModel({ file: source });
    if (!inspected.success) return refuse(`${at}.src: ${inspected.error}`, inspected.failure.suggestion);
    const { model: facts, issues } = inspected.inspection;
    const blocking = issues.find((issue) => issue.severity === "error" && issue.code.startsWith("MODEL_"));
    if (!facts || blocking) return refuse(`${at}.src cannot be drawn: ${blocking?.message ?? "its glTF data cannot be read."}`, blocking?.suggestedFix);
    const compressed = facts.extensionsRequired.find((name) => name === "KHR_draco_mesh_compression" || name === "KHR_texture_basisu");
    if (compressed) return refuse(`${at}.src needs ${compressed}, which the stage does not decode.`, "Export it again without that compression.");
    const { sha256 } = await hashFile(source);
    if (model.sha256 && model.sha256 !== sha256) return refuse(`${at}.src is not the file the stage was made with: its sha256 is ${sha256}.`, "Restore that file, or update sha256 in the stage.");
    if (model.clip && facts.animations.count <= facts.animations.items.length && !facts.animations.items.some((clip) => clip.name === model.clip?.name)) {
      const names = facts.animations.items.map((clip) => clip.name ?? "(unnamed)").join(", ");
      return refuse(`${at}.clip.name: ${model.src} has no clip "${model.clip.name}". ${names ? `Its clips: ${names}.` : "It has no clips."}`);
    }
    for (const issue of issues) if (issue.severity === "warning" && issue.code.startsWith("MODEL_")) warnings.push(`${model.src}: ${issue.message}`);

    const src = `${STAGE_MODELS_DIR}/${copyName(source, sha256, "model")}.glb`;
    copies.set(src, source);
    models.push({ ...model, src, sha256 });
  }

  let { environment } = read.stage;
  if (environment?.src) {
    if (!isRelative(environment.src)) return refuse(`environment.src must be a path relative to the stage file; got ${environment.src}.`);
    const source = resolve(dirname(resolve(file)), environment.src);
    if (!existsSync(source)) return refuse(`environment.src: File not found: ${environment.src}`);
    if (!(await isRadiance(source))) return refuse(`environment.src is not a Radiance .hdr picture: ${environment.src}`, "Export the panorama as .hdr; .exr, .jpg and .png are not read.");
    const src = `${STAGE_ENVIRONMENTS_DIR}/${copyName(source, (await hashFile(source)).sha256, "environment")}.hdr`;
    copies.set(src, source);
    environment = { ...environment, src };
  }

  let { ground } = read.stage;
  if (ground?.tile) {
    const tile = { ...ground.tile };
    for (const name of TILE_PICTURES) {
      const given = tile[name];
      if (!given) continue;
      const at = `ground.tile.${name}`;
      if (!isRelative(given)) return refuse(`${at} must be a path relative to the stage file; got ${given}.`);
      const source = resolve(dirname(resolve(file)), given);
      if (!existsSync(source)) return refuse(`${at}: File not found: ${given}`);
      const type = await pictureType(source);
      if (!type) return refuse(`${at} is not a PNG, JPEG or WebP picture: ${given}`);
      tile[name] = `${STAGE_TEXTURES_DIR}/${copyName(source, (await hashFile(source)).sha256, name)}${type}`;
      copies.set(tile[name], source);
    }
    ground = { ...ground, tile };
  }

  const { look } = read.stage;
  const samples = look?.samples ?? (look || environment ? DEFAULT_SAMPLES : 1);
  if (samples > 1) warnings.push(`This stage draws every frame ${samples} times. Render it with --gpu: without a GPU it is very slow.`);

  return {
    success: true,
    stage: { ...read.stage, models, ...(environment ? { environment } : {}), ...(ground ? { ground } : {}) },
    warnings: [...new Set(warnings)],
    install: async () => {
      const runtime = join(projectDir, STAGE_RUNTIME);
      await mkdir(dirname(runtime), { recursive: true });
      await copyFile(runtimeFile(), runtime);
      for (const [src, source] of copies) {
        await mkdir(dirname(join(projectDir, src)), { recursive: true });
        if (resolve(projectDir, src) !== source) await copyFile(source, join(projectDir, src));
      }
    },
  };
}
