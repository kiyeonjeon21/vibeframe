/**
 * Where each pass of an accumulated frame looks from. A stage with a `look`
 * or an `environment` draws every frame many times and averages the passes;
 * each pass moves a little inside the pixel, the lens, the open shutter and
 * the lights. The positions are a fixed sequence, so a frame is always the same.
 */

export type Vec2 = [number, number];

export const DEFAULT_SAMPLES = 32;

export interface Pass {
  /** Offset inside the pixel, -0.5 to 0.5. */
  pixel: Vec2;
  /** A point on the lens, in a disk of radius 1. */
  lens: Vec2;
  /** The moment while the shutter is open, -0.5 to 0.5. */
  shutter: number;
  /** Two numbers from 0 to 1 that choose a direction of the sky. */
  sky: Vec2;
  /** A point on a light's disk of radius 1. */
  light: Vec2;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const fraction = (x: number) => x - Math.floor(x);

/** A step near `ratio * count` that visits every index once, so that two effects do not move together. */
function stride(count: number, ratio: number): number {
  let step = Math.max(1, Math.round(count * ratio));
  while (gcd(step, count) !== 1) step++;
  return step;
}

/** Point `index` of `count`, evenly spread over a disk of radius 1. */
function disk(index: number, count: number): Vec2 {
  const radius = Math.sqrt((index + 0.5) / count);
  return [radius * Math.cos(index * GOLDEN_ANGLE), radius * Math.sin(index * GOLDEN_ANGLE)];
}

/** The passes of one frame. A single pass is the plain picture: the middle of everything. */
export function framePasses(count: number): Pass[] {
  if (count === 1) return [{ pixel: [0, 0], lens: [0, 0], shutter: 0, sky: [0.5, 0.5], light: [0, 0] }];
  const lens = stride(count, 0.382);
  const light = stride(count, 0.236);
  const sky = stride(count, 0.618);
  return Array.from({ length: count }, (_, i) => ({
    // The R2 sequence: even in two dimensions at every length.
    pixel: [fraction(0.5 + 0.7548776662466927 * (i + 1)) - 0.5, fraction(0.5 + 0.5698402909980532 * (i + 1)) - 0.5],
    lens: disk((i * lens) % count, count),
    shutter: (i + 0.5) / count - 0.5,
    sky: [(((i * sky) % count) + 0.5) / count, fraction(0.5 + 0.6180339887498949 * ((i * sky) % count))],
    light: disk((i * light) % count, count),
  }));
}
