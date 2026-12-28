/**
 * Local edits of a 3D model file (GLB): fewer triangles, a turn about
 * the vertical axis, a real height in meters, and an origin a scene can place
 * it by. Free, keyless and offline.
 * The source is never changed; the result is a new file, inspected again.
 *
 * The one executor behind `vibe edit model`, the `edit_model` tool and the
 * `model.edit` operation.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, basename, resolve } from "node:path";

import type { Document, Node, Scene, vec3, vec4 } from "@gltf-transform/core";

import { executorFailure, generalError, usageError, type ExecutorFailure } from "../../output.js";
import { boxOf, drawnPositions, samePoints, turnedPoints } from "./drawn.js";
import type { Model3dFacts } from "./glb.js";
import { executeInspectModel, type ModelInspection } from "./inspect.js";

/** `ground`: centered, standing on y = 0. `center`: the middle of its box at the origin. */
export const MODEL_ORIGINS = ["ground", "center"] as const;
export type ModelOrigin = (typeof MODEL_ORIGINS)[number];

/**
 * How far simplifying may move a surface, as a fraction of its mesh's size.
 * Without a limit a small part (an eye, a button) can collapse to nothing.
 */
const MAX_SHAPE_ERROR = 0.05;
const MESHOPT = "EXT_meshopt_compression";
const DRACO = "KHR_draco_mesh_compression";

export interface EditModelOptions {
  file: string;
  /** Default: `<name>-edited.glb` beside the source. */
  output?: string;
  /** Simplify until at most about this many triangles are drawn. */
  maxTriangles?: number;
  /** Turn the model about the vertical axis by this many degrees: 90 takes what points to +X to -Z. */
  turn?: number;
  /** Scale the whole model to this height in meters. */
  height?: number;
  origin?: ModelOrigin;
}

export interface EditModelSuccess {
  success: true;
  outputPath: string;
  before: { bytes: number; triangles: number; size: number[] | null };
  after: { bytes: number; triangles: number; size: number[] | null };
  /** What the caller asked for and did not fully get. */
  warnings: string[];
  /** The report of the written file. */
  inspection: ModelInspection;
}

const refuse = (message: string, suggestion?: string) => executorFailure(usageError(message, suggestion));
const summary = (inspection: ModelInspection, model: Model3dFacts, size: number[] | null = model.bounds?.size ?? null) => ({ bytes: inspection.bytes, triangles: model.triangles, size });

/** What is wrong with the asked edits, apart from the files. */
export function editOptionProblem(options: EditModelOptions): ExecutorFailure | undefined {
  const { maxTriangles, turn, height, origin } = options;
  if (maxTriangles === undefined && turn === undefined && height === undefined && origin === undefined) {
    return refuse("Nothing to do: no edit was asked for.", "Give at least one of a triangle limit, a turn, a height or an origin.");
  }
  if (maxTriangles !== undefined && !(Number.isInteger(maxTriangles) && maxTriangles > 0)) return refuse("The triangle limit must be a positive integer.");
  if (turn !== undefined && !Number.isFinite(turn)) return refuse("The turn must be a number of degrees.");
  if (height !== undefined && !(Number.isFinite(height) && height > 0)) return refuse("The height must be a positive number of meters.");
  if (origin !== undefined && !MODEL_ORIGINS.includes(origin)) return refuse(`The origin must be one of: ${MODEL_ORIGINS.join(", ")}.`);
  return undefined;
}

/**
 * Put the scene under one new node that turns, scales and moves it. A skinned
 * mesh at the root stays there: its skeleton places it, not its own node, and
 * glTF asks for it to be a root. One that is itself a joint is moved.
 */
function place(document: Document, scene: Scene, turn: number, scale: number, translation: vec3): void {
  const joints = new Set(document.getRoot().listSkins().flatMap((skin) => skin.listJoints()));
  const placed = (node: Node) => !node.getSkin() || node.listChildren().length > 0 || joints.has(node);
  const half = ((turn % 360) * Math.PI) / 360;
  const rotation: vec4 = [0, Math.sin(half), 0, Math.cos(half)];
  const root = document.createNode("placement").setRotation(rotation).setScale([scale, scale, scale]).setTranslation(translation);
  for (const node of scene.listChildren().filter(placed)) root.addChild(node);
  scene.addChild(root);
}

function placement(bounds: NonNullable<Model3dFacts["bounds"]>, options: EditModelOptions): { scale: number; translation: vec3 } {
  const { min, max, size } = bounds;
  const scale = options.height === undefined ? 1 : options.height / size[1];
  const middle = (axis: 0 | 1 | 2) => (min[axis] + max[axis]) / 2;
  if (options.origin === undefined) return { scale, translation: [0, 0, 0] };
  const y = options.origin === "ground" ? min[1] : middle(1);
  return { scale, translation: [-middle(0) * scale, -y * scale, -middle(2) * scale] };
}

/** The points a model draws at rest and, when it has a clip, in the middle of its first one. */
function drawnPoses(document: Document): Float64Array[] {
  const clip = document.getRoot().listAnimations()[0];
  if (!clip) return [drawnPositions(document)];
  const end = Math.max(0, ...clip.listSamplers().map((sampler) => sampler.getInput()?.getMax([])[0] ?? 0));
  return [drawnPositions(document), drawnPositions(document, { clip, time: end / 2 })];
}

interface Turned {
  /** The size drawn before the edit, and the one the new file must draw. */
  before: number[];
  after: number[];
  /** Whether a written file draws the model turned and placed as asked. */
  isDrawnBy(bytes: Uint8Array): Promise<boolean>;
}

/** Turn, then scale and move, by the geometry that is really drawn: the turned corners of the old box would be too wide. */
function turnAndPlace(document: Document, scene: Scene, turn: number, options: EditModelOptions, read: (bytes: Uint8Array) => Promise<Document>): Turned {
  const source = drawnPoses(document);
  const poses = source.map((points) => turnedPoints(points, turn));
  const { scale, translation } = placement(boxOf(poses[0]), options);
  const expected = poses.map((points) => points.map((value, i) => value * scale + translation[i % 3]));
  place(document, scene, turn, scale, translation);
  // To the precision the file stores, so 1 m is not reported as 1.0000000000000002.
  const size = (points: Float64Array) => boxOf(points).size.map((value) => Number(value.toPrecision(7)));
  return {
    before: size(source[0]),
    after: size(expected[0]),
    isDrawnBy: async (bytes) => {
      const written = drawnPoses(await read(bytes));
      return written.length === expected.length && written.every((points, i) => samePoints(points, expected[i]));
    },
  };
}

async function edited(source: Uint8Array, model: Model3dFacts, options: EditModelOptions): Promise<{ bytes: Uint8Array; dropped: string[]; turned?: Turned }> {
  const { ALL_EXTENSIONS, MeshoptSimplifier, QUIET, glbIo, simplify, weld } = await import("./transform.js");
  await MeshoptSimplifier.ready;
  const io = await glbIo();
  const document = await io.readBinary(source);
  document.setLogger(QUIET);
  const root = document.getRoot();
  // Read compressed, written plain: no encoder is loaded, and every viewer opens the result.
  for (const extension of root.listExtensionsUsed()) if (extension.extensionName === MESHOPT) extension.dispose();

  if (options.maxTriangles !== undefined && model.triangles > options.maxTriangles) {
    await document.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: options.maxTriangles / model.triangles, error: MAX_SHAPE_ERROR }));
  }
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  let turned: Turned | undefined;
  if (options.turn !== undefined) {
    turned = turnAndPlace(document, scene, options.turn, options, (bytes) => io.readBinary(bytes));
  } else if ((options.height !== undefined || options.origin !== undefined) && model.bounds) {
    const { scale, translation } = placement(model.bounds, options);
    place(document, scene, 0, scale, translation);
  }
  const known = new Set<string>(ALL_EXTENSIONS.map((extension) => extension.EXTENSION_NAME));
  return { bytes: await io.writeBinary(document), dropped: model.extensionsUsed.filter((name) => !known.has(name)), turned };
}

/** Edit a GLB into a new file. Fails without writing when the source cannot be edited safely. */
export async function executeEditModel(options: EditModelOptions): Promise<EditModelSuccess | ExecutorFailure> {
  const problem = editOptionProblem(options);
  if (problem) return problem;
  const file = resolve(options.file);
  const outputPath = resolve(options.output ?? join(dirname(file), `${basename(file, extname(file))}-edited.glb`));
  if (extname(outputPath).toLowerCase() !== ".glb") return refuse("The output must be a .glb file.");
  if (outputPath === file) return refuse("The output must be different from the input.", "The source model is never changed.");

  const source = await executeInspectModel({ file });
  if (!source.success) return source;
  const { model } = source.inspection;
  const blocking = source.inspection.issues.find((issue) => issue.severity === "error" && issue.code.startsWith("MODEL_"));
  if (!model || blocking) return refuse(`${options.file} cannot be edited: ${blocking?.message ?? "its glTF data cannot be read."}`, blocking?.suggestedFix);
  if (model.extensionsUsed.includes(DRACO)) return refuse(`${options.file} is compressed with Draco, which this command does not read.`, "Export it again without Draco compression.");
  if (options.height !== undefined && !(model.bounds && model.bounds.size[1] > 0)) return refuse(`${options.file} has no height to scale from.`);

  // Checked under another name first, so a failed edit leaves no output and replaces nothing.
  const staged = join(dirname(outputPath), `.${basename(outputPath, extname(outputPath))}-${randomBytes(4).toString("hex")}.glb`);
  try {
    const result = await edited(await readFile(file), model, options);
    if (result.turned && !(await result.turned.isDrawnBy(result.bytes))) {
      return refuse(
        `${options.file} cannot be turned: it would not be drawn turned by ${options.turn} degrees, so nothing was written.`,
        "Its skeleton or a node is outside the part of the scene that can be turned. Apply the rotation in a 3D tool such as Blender and export it again.",
      );
    }
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(staged, result.bytes);
    const checked = await executeInspectModel({ file: staged });
    if (!checked.success) return checked;
    const after = checked.inspection.model;
    if (!after || after.meshes < model.meshes) return executorFailure(generalError("The edit would lose part of the model, so nothing was written.", "Use a higher triangle limit."));
    await rename(staged, outputPath);
    const written = await executeInspectModel({ file: outputPath });
    if (!written.success) return written;

    const warnings: string[] = [];
    if (options.maxTriangles !== undefined && after.triangles > options.maxTriangles) {
      warnings.push(`The model still draws ${after.triangles} triangles: simplifying it to ${options.maxTriangles} would change its shape too much.`);
    }
    if (result.dropped.length > 0) warnings.push(`Data of extensions this command does not know was left out: ${result.dropped.join(", ")}.`);
    return { success: true, outputPath, before: summary(source.inspection, model, result.turned?.before), after: summary(written.inspection, after, result.turned?.after), warnings, inspection: written.inspection };
  } catch (error) {
    return executorFailure(generalError(`Could not edit ${options.file}: ${error instanceof Error ? error.message : String(error)}`));
  } finally {
    await rm(staged, { force: true });
  }
}

/** The edit in a few lines for people. */
export function editModelLines(result: EditModelSuccess): string[] {
  const size = (value: number[] | null) => (value ? value.map((v) => Number(v.toPrecision(3))).join(" x ") + " m" : "no size");
  return [
    `Triangles: ${result.before.triangles.toLocaleString("en-US")} -> ${result.after.triangles.toLocaleString("en-US")}`,
    `Size: ${size(result.before.size)} -> ${size(result.after.size)}`,
    `File: ${(result.before.bytes / 1024).toFixed(0)} KB -> ${(result.after.bytes / 1024).toFixed(0)} KB`,
    ...result.warnings.map((warning) => `Warning: ${warning}`),
  ];
}
