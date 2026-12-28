/**
 * Where a model's vertices are drawn: in world space, at rest or at a time of
 * a clip. A node's rotation does not say that by itself, because a skinned
 * mesh ignores its own node and follows its joints, so an edit that turns a
 * model is measured here. Morph targets and GPU instances are not applied.
 */

import type { Animation, AnimationSampler, Document, Node, Skin } from "@gltf-transform/core";

import { IDENTITY, localMatrix, multiply, transform, type Mat4, type Vec3 } from "./glb.js";

/** A moment of a clip. Without one, a model is measured at rest. */
export interface Pose {
  clip: Animation;
  /** Seconds, held at the clip's first and last keys. */
  time: number;
}

type Channels = { translation?: number[]; rotation?: number[]; scale?: number[] };

const lerp = (a: number[], b: number[], t: number) => a.map((value, i) => value + (b[i] - value) * t);
const normalized = (q: number[]) => q.map((value) => value / Math.hypot(...q));

function slerp(a: number[], b: number[], t: number): number[] {
  const dot = a.reduce((sum, value, i) => sum + value * b[i], 0);
  const near = dot < 0 ? b.map((value) => -value) : b;
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  if (angle < 1e-6) return normalized(lerp(a, near, t));
  return a.map((value, i) => (Math.sin((1 - t) * angle) * value + Math.sin(t * angle) * near[i]) / Math.sin(angle));
}

function sample(sampler: AnimationSampler, isRotation: boolean, time: number): number[] | undefined {
  const times = sampler.getInput()?.getArray();
  const output = sampler.getOutput();
  if (!times || times.length === 0 || !output) return undefined;
  const cubic = sampler.getInterpolation() === "CUBICSPLINE";
  // A cubic key holds its in-tangent, value and out-tangent.
  const read = (key: number, part: 0 | 1 | 2 = 1) => output.getElement(cubic ? key * 3 + part : key, [] as number[]);
  const last = times.length - 1;
  if (time <= times[0]) return read(0);
  if (time >= times[last]) return read(last);
  let key = 0;
  while (times[key + 1] <= time) key += 1;
  const span = times[key + 1] - times[key];
  const t = (time - times[key]) / span;
  if (sampler.getInterpolation() === "STEP") return read(key);
  if (!cubic) return isRotation ? slerp(read(key), read(key + 1), t) : lerp(read(key), read(key + 1), t);
  const [from, leaving, arriving, to] = [read(key), read(key, 2), read(key + 1, 0), read(key + 1)];
  const value = from.map(
    (start, i) =>
      (2 * t ** 3 - 3 * t ** 2 + 1) * start + (t ** 3 - 2 * t ** 2 + t) * span * leaving[i] + (3 * t ** 2 - 2 * t ** 3) * to[i] + (t ** 3 - t ** 2) * span * arriving[i],
  );
  return isRotation ? normalized(value) : value;
}

function posed({ clip, time }: Pose): Map<Node, Channels> {
  const values = new Map<Node, Channels>();
  for (const channel of clip.listChannels()) {
    const node = channel.getTargetNode();
    const path = channel.getTargetPath();
    const sampler = channel.getSampler();
    if (!node || !sampler || !path || path === "weights") continue;
    const value = sample(sampler, path === "rotation", time);
    if (value) values.set(node, { ...values.get(node), [path]: value });
  }
  return values;
}

/** Every node under `roots`, each once, parents first. */
function reach(roots: Node[]): Set<Node> {
  const found = new Set<Node>();
  const pending = [...roots];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (found.has(node)) continue;
    found.add(node);
    pending.push(...node.listChildren());
  }
  return found;
}

/** World matrix x inverse bind matrix of each joint. */
function jointMatrices(skin: Skin, world: Map<Node, Mat4>): Mat4[] {
  const inverse = skin.getInverseBindMatrices();
  return skin.listJoints().map((joint, i) => {
    const matrix = world.get(joint) ?? IDENTITY;
    return inverse ? multiply(matrix, inverse.getElement(i, [] as number[])) : matrix;
  });
}

/** The x, y, z of every vertex the default scene draws, in the order of the file's nodes. */
export function drawnPositions(document: Document, pose?: Pose): Float64Array {
  const root = document.getRoot();
  const nodes = root.listNodes();
  const moved = pose ? posed(pose) : new Map<Node, Channels>();
  const world = new Map<Node, Mat4>();
  // From every root, not only the scene's: a joint may be outside the scene.
  for (const node of reach(nodes.filter((candidate) => !candidate.getParentNode()))) {
    const parent = node.getParentNode();
    const local = localMatrix({ translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale(), ...moved.get(node) });
    world.set(node, multiply((parent && world.get(parent)) ?? IDENTITY, local));
  }

  const inScene = reach((root.getDefaultScene() ?? root.listScenes()[0])?.listChildren() ?? []);
  const drawn = nodes
    .filter((node) => inScene.has(node))
    .flatMap((node) => (node.getMesh()?.listPrimitives() ?? []).map((primitive) => ({ node, primitive })));
  const total = drawn.reduce((sum, { primitive }) => sum + (primitive.getAttribute("POSITION")?.getCount() ?? 0), 0);
  const out = new Float64Array(total * 3);
  let offset = 0;
  for (const { node, primitive } of drawn) {
    const position = primitive.getAttribute("POSITION");
    if (!position) continue;
    const skin = node.getSkin();
    const joints = skin ? jointMatrices(skin, world) : [];
    const influences = [0, 1].flatMap((set) => {
      const indices = primitive.getAttribute(`JOINTS_${set}`);
      const weights = primitive.getAttribute(`WEIGHTS_${set}`);
      return skin && indices && weights ? [{ indices, weights }] : [];
    });
    const own = world.get(node) ?? IDENTITY;
    const point: Vec3 = [0, 0, 0];
    const index: number[] = [];
    const weight: number[] = [];
    for (let vertex = 0; vertex < position.getCount(); vertex++, offset += 3) {
      position.getElement(vertex, point);
      if (influences.length === 0) {
        out.set(transform(own, point), offset);
        continue;
      }
      let sum = 0;
      for (const { indices, weights } of influences) {
        indices.getElement(vertex, index);
        weights.getElement(vertex, weight);
        for (let i = 0; i < 4; i++) {
          if (weight[i] === 0) continue;
          sum += weight[i];
          const at = transform(joints[index[i]] ?? IDENTITY, point);
          for (let axis = 0; axis < 3; axis++) out[offset + axis] += at[axis] * weight[i];
        }
      }
      // As renderers do: weights are scaled to a sum of 1, and a vertex without any follows its first joint.
      if (sum === 0) out.set(transform(joints[influences[0].indices.getElement(vertex, index)[0]] ?? IDENTITY, point), offset);
      else for (let axis = 0; axis < 3; axis++) out[offset + axis] /= sum;
    }
  }
  return out;
}

/** The smallest box around the points. */
export function boxOf(points: Float64Array): { min: Vec3; max: Vec3; size: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  points.forEach((value, i) => {
    min[i % 3] = Math.min(min[i % 3], value);
    max[i % 3] = Math.max(max[i % 3], value);
  });
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

/** The points turned about the vertical axis: 90 degrees takes +X to -Z. */
export function turnedPoints(points: Float64Array, degrees: number): Float64Array {
  // The remainder first: a large angle loses its precision in radians.
  const angle = ((degrees % 360) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const out = new Float64Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    out[i] = points[i] * cos + points[i + 2] * sin;
    out[i + 1] = points[i + 1];
    out[i + 2] = points[i + 2] * cos - points[i] * sin;
  }
  return out;
}

/** Whether two lists hold the same points, apart from the rounding of stored numbers. */
export function samePoints(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  const { min, max, size } = boxOf(b);
  const farthest = Math.max(...min.map(Math.abs), ...max.map(Math.abs));
  const tolerance = 1e-4 * Math.hypot(...size) + 1e-5 * farthest;
  // Written so that a value that is not a number is a difference.
  return a.every((value, i) => Math.abs(value - b[i]) <= tolerance);
}
