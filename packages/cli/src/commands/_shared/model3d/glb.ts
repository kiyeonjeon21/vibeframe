/**
 * What a GLB (binary glTF 2.0) file holds, read from its JSON chunk: counts,
 * size in meters, textures, skeletons, animation clips and references to
 * other files. No geometry is decoded, so a mesh compressed with Draco or
 * meshopt is described as well as a plain one, and nothing outside the file
 * is ever opened.
 *
 * The file may come from anywhere, so nothing in it is trusted: every index
 * is checked, a node is visited once (a cycle ends), and the lists are capped
 * at MAX_LISTED (the counts beside them are not).
 */

import { imageSize } from "image-size";

/** The most textures, skeletons, clips or external files described one by one. */
export const MAX_LISTED = 100;

export interface Model3dTexture {
  name?: string;
  mimeType?: string;
  width?: number;
  height?: number;
}

export interface Model3dFacts {
  /** The tool that wrote the file, as it says. */
  generator?: string;
  /** Mesh instances in the scene. */
  meshes: number;
  /** Triangles drawn, each instance counted. */
  triangles: number;
  /** Vertices drawn, each instance counted. */
  vertices: number;
  materials: number;
  textures: { count: number; items: Model3dTexture[] };
  /** The scene's box in meters, +Y up, at rest; null when the scene has no geometry. */
  bounds: { min: Vec3; max: Vec3; size: Vec3 } | null;
  skins: { count: number; items: Array<{ name?: string; joints: number }> };
  animations: { count: number; items: Array<{ name?: string; durationSec: number }> };
  extensionsUsed: string[];
  extensionsRequired: string[];
  /** Files the model needs beside it. A self-contained GLB has none. */
  externalUris: { count: number; items: string[] };
}

export type Vec3 = [number, number, number];
type Json = Record<string, unknown>;
/** Column-major, as glTF stores it. */
export type Mat4 = readonly number[];

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const FLOAT = 5126;
export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.map((v) => (isObject(v) ? v : {})) : []);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);
const indexes = (value: unknown): number[] => (Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : []);
const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0);
const at = (list: Json[], index: unknown): Json | undefined => (typeof index === "number" ? list[index] : undefined);

function numbers(value: unknown, length: number): number[] | undefined {
  return Array.isArray(value) && value.length === length && value.every((v) => typeof v === "number") ? (value as number[]) : undefined;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out: number[] = [];
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      out.push(sum);
    }
  }
  return out;
}

export function transform(m: Mat4, [x, y, z]: Vec3): Vec3 {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

/** A node's own matrix, from `matrix` or its translation, rotation (XYZW) and scale. */
export function localMatrix(node: Json): Mat4 {
  const matrix = numbers(node.matrix, 16);
  if (matrix) return matrix;
  const [tx, ty, tz] = numbers(node.translation, 3) ?? [0, 0, 0];
  const [x, y, z, w] = numbers(node.rotation, 4) ?? [0, 0, 0, 1];
  const [sx, sy, sz] = numbers(node.scale, 3) ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** The JSON and binary chunks of a GLB, or undefined when the container or its JSON cannot be read. */
function readChunks(bytes: Buffer): { json: Json; bin: Buffer } | undefined {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== GLB_MAGIC || bytes.readUInt32LE(4) !== 2) return undefined;
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== JSON_CHUNK || jsonEnd > bytes.length) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8", 20, jsonEnd));
  } catch {
    return undefined;
  }
  if (!isObject(json)) return undefined;
  const hasBin = jsonEnd + 8 <= bytes.length && bytes.readUInt32LE(jsonEnd + 4) === BIN_CHUNK;
  return { json, bin: hasBin ? bytes.subarray(jsonEnd + 8, jsonEnd + 8 + bytes.readUInt32LE(jsonEnd)) : Buffer.alloc(0) };
}

/** Triangles a primitive of `elements` vertices or indices draws, by its mode. */
function trianglesOf(mode: unknown, elements: number): number {
  if (mode === undefined || mode === 4) return Math.floor(elements / 3);
  if (mode === 5 || mode === 6) return Math.max(0, elements - 2);
  return 0;
}

/** Describe a GLB, or undefined when its container or JSON cannot be read. */
export function describeGlb(bytes: Buffer): Model3dFacts | undefined {
  const chunks = readChunks(bytes);
  if (!chunks) return undefined;
  const { json, bin } = chunks;
  const nodes = objects(json.nodes);
  const meshes = objects(json.meshes);
  const accessors = objects(json.accessors);
  const views = objects(json.bufferViews);
  const skins = objects(json.skins);
  const images = objects(json.images);
  const buffers = objects(json.buffers);

  /** A buffer view's bytes when they are in this file's binary chunk. */
  const viewBytes = (index: unknown): Buffer | undefined => {
    const view = at(views, index);
    if (!view || view.buffer !== 0 || buffers[0]?.uri !== undefined) return undefined;
    const start = count(view.byteOffset);
    return bin.subarray(start, start + count(view.byteLength));
  };

  // World matrices first: a skinned mesh is placed by its joints, wherever they are in the tree.
  const scene = at(objects(json.scenes), json.scene ?? 0);
  const world = new Map<number, Mat4>();
  const pending: Array<{ index: number; parent: Mat4 }> = indexes(scene?.nodes).map((index) => ({ index, parent: IDENTITY }));
  while (pending.length > 0) {
    const { index, parent } = pending.pop()!;
    const node = nodes[index];
    if (!node || world.has(index)) continue;
    const matrix = multiply(parent, localMatrix(node));
    world.set(index, matrix);
    for (const child of indexes(node.children)) pending.push({ index: child, parent: matrix });
  }

  /**
   * Where a skinned mesh stands: glTF ignores its node's transform and uses
   * joint x inverse bind matrix, which is the same for every joint in the
   * bind pose, so the first joint's is used. A rest pose other than the bind
   * pose makes the box approximate.
   */
  const skinMatrix = (skin: Json): Mat4 => {
    const joint = world.get(indexes(skin.joints)[0]) ?? IDENTITY;
    const accessor = at(accessors, skin.inverseBindMatrices);
    const data = accessor && accessor.componentType === FLOAT && accessor.type === "MAT4" ? viewBytes(accessor.bufferView) : undefined;
    const start = count(accessor?.byteOffset);
    if (!data || data.length < start + 64) return joint;
    return multiply(joint, Array.from({ length: 16 }, (_, i) => data.readFloatLE(start + i * 4)));
  };

  let instances = 0;
  let triangles = 0;
  let vertices = 0;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let measured = false;
  for (const [index, nodeMatrix] of world) {
    const node = nodes[index];
    const mesh = at(meshes, node.mesh);
    if (!mesh) continue;
    instances += 1;
    const skin = at(skins, node.skin);
    const matrix = skin ? skinMatrix(skin) : nodeMatrix;
    for (const primitive of objects(mesh.primitives)) {
      const position = at(accessors, isObject(primitive.attributes) ? primitive.attributes.POSITION : undefined);
      if (!position) continue;
      const vertexCount = count(position.count);
      vertices += vertexCount;
      triangles += trianglesOf(primitive.mode, primitive.indices === undefined ? vertexCount : count(at(accessors, primitive.indices)?.count));
      const low = numbers(position.min, 3);
      const high = numbers(position.max, 3);
      if (!low || !high) continue;
      measured = true;
      for (let corner = 0; corner < 8; corner++) {
        const point = transform(matrix, [corner & 1 ? high[0] : low[0], corner & 2 ? high[1] : low[1], corner & 4 ? high[2] : low[2]]);
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], point[axis]);
          max[axis] = Math.max(max[axis], point[axis]);
        }
      }
    }
  }

  const textures = images.slice(0, MAX_LISTED).map((image): Model3dTexture => {
    const data = viewBytes(image.bufferView);
    let size: { width?: number; height?: number } = {};
    if (data) {
      try {
        const { width, height } = imageSize(data);
        size = { width, height };
      } catch {
        // An image whose header cannot be read has no size to report; the validator reports the image itself.
      }
    }
    const name = text(image.name);
    const mimeType = text(image.mimeType);
    return { ...(name ? { name } : {}), ...(mimeType ? { mimeType } : {}), ...size };
  });

  const animations = objects(json.animations);
  const external = [...buffers, ...images].map((entry) => text(entry.uri)).filter((uri): uri is string => uri !== undefined && !uri.startsWith("data:"));
  const generator = isObject(json.asset) ? text(json.asset.generator) : undefined;
  const named = (entry: Json): { name?: string } => {
    const name = text(entry.name);
    return name ? { name } : {};
  };

  return {
    ...(generator ? { generator } : {}),
    meshes: instances,
    triangles,
    vertices,
    materials: objects(json.materials).length,
    textures: { count: images.length, items: textures },
    bounds: measured ? { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] } : null,
    skins: { count: skins.length, items: skins.slice(0, MAX_LISTED).map((skin) => ({ ...named(skin), joints: indexes(skin.joints).length })) },
    animations: {
      count: animations.length,
      items: animations.slice(0, MAX_LISTED).map((clip) => {
        const ends = objects(clip.samplers).map((sampler) => numbers(at(accessors, sampler.input)?.max, 1)?.[0] ?? 0);
        return { ...named(clip), durationSec: ends.reduce((longest, end) => Math.max(longest, end), 0) };
      }),
    },
    extensionsUsed: strings(json.extensionsUsed).slice(0, MAX_LISTED),
    extensionsRequired: strings(json.extensionsRequired).slice(0, MAX_LISTED),
    externalUris: { count: external.length, items: external.slice(0, MAX_LISTED) },
  };
}
