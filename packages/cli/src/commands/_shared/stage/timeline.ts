/**
 * The time of a 3D shot: where the camera and the models are at `t` seconds.
 * Pure functions of the time, so a frame is the same whichever order the
 * frames are captured in. Shared by the browser runtime and the tests.
 */

export type Vec3 = [number, number, number];
export const EASES = ["linear", "in", "out", "in-out"] as const;
export type Ease = (typeof EASES)[number];

/** One moment of a movement. `ease` shapes the way from the key before to this one. */
export interface Key {
  time: number;
  ease?: Ease;
}

export interface CameraKey extends Key {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view in degrees. */
  fov?: number;
}

export interface MoveKey extends Key {
  position: Vec3;
  /** Degrees about x, y and z. */
  rotation?: Vec3;
}

export interface Clip {
  name: string;
  /** Seconds into the clip the shot starts at. */
  offset?: number;
  speed?: number;
  /** Default true. */
  loop?: boolean;
}

export const DEFAULT_FOV = 35;

const EASE: Record<Ease, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x * x,
  out: (x) => x * (2 - x),
  "in-out": (x) => x * x * (3 - 2 * x),
};

const mix = (a: number, b: number, x: number) => a + (b - a) * x;
export const mix3 = (a: Vec3, b: Vec3, x: number): Vec3 => [mix(a[0], b[0], x), mix(a[1], b[1], x), mix(a[2], b[2], x)];

/** The keys around `time` and how far it is between them, eased. The first and last keys hold. */
export function between<K extends Key>(keys: readonly K[], time: number): { from: K; to: K; x: number } {
  const next = keys.findIndex((key) => key.time > time);
  if (next === 0) return { from: keys[0], to: keys[0], x: 0 };
  if (next === -1) return { from: keys[keys.length - 1], to: keys[keys.length - 1], x: 0 };
  const from = keys[next - 1];
  const to = keys[next];
  return { from, to, x: EASE[to.ease ?? "in-out"]((time - from.time) / (to.time - from.time)) };
}

export function cameraAt(keys: readonly CameraKey[], time: number): { position: Vec3; target: Vec3; fov: number } {
  const { from, to, x } = between(keys, time);
  return { position: mix3(from.position, to.position, x), target: mix3(from.target, to.target, x), fov: mix(from.fov ?? DEFAULT_FOV, to.fov ?? DEFAULT_FOV, x) };
}

export function moveAt(keys: readonly MoveKey[], time: number): { position: Vec3; rotation: Vec3 } {
  const { from, to, x } = between(keys, time);
  return { position: mix3(from.position, to.position, x), rotation: mix3(from.rotation ?? [0, 0, 0], to.rotation ?? [0, 0, 0], x) };
}

/** The time inside a clip of `length` seconds to show at `time`. */
export function clipTimeAt(clip: Clip, length: number, time: number): number {
  const at = (clip.offset ?? 0) + time * (clip.speed ?? 1);
  if (!(length > 0)) return 0;
  return clip.loop === false ? Math.min(at, length) : at % length;
}
