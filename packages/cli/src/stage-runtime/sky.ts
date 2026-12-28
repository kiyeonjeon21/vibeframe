/**
 * The environment of a stage: one picture of everything around it, used for
 * the backdrop, for the reflections, and as the light. The light is drawn as
 * one shadowed lamp per pass, each from another part of the sky and chosen by
 * brightness, so narrow places are dark because the sky is hidden from them.
 */

import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

import type { Vec2 } from "../commands/_shared/stage/samples.js";
import type { Stage } from "../commands/_shared/stage/stage.js";

type Environment = NonNullable<Stage["environment"]>;
type Rgb = [number, number, number];

const WIDTH = 512;
const HEIGHT = 256;
/** Light that has bounced off the surroundings, as a part of the average sky. */
const BOUNCE = 0.08;

const linear = (color: string): Rgb => new THREE.Color(color).toArray() as Rgb;
const mix = (a: Rgb, b: Rgb, x: number) => a.map((v, i) => v + (b[i] - v) * x) as Rgb;
const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** A gradient sky: `horizon` rising to `top`, and `glow` low around the point `toward`. */
function gradient({ top, horizon, glow, toward }: NonNullable<Environment["sky"]>): (d: THREE.Vector3) => Rgb {
  const [high, low, warm] = [linear(top), linear(horizon), glow ? linear(glow) : null];
  const sun = new THREE.Vector3(...(toward ?? [0, 0.1, -1])).normalize();
  return (d) => {
    const base = mix(low, high, smooth(0, 0.75, Math.max(d.y, 0)));
    if (!warm) return base;
    const near = Math.max(d.dot(sun), 0);
    const side = 0.5 + 0.5 * ((d.x * sun.x + d.z * sun.z) / ((Math.hypot(d.x, d.z) || 1) * (Math.hypot(sun.x, sun.z) || 1)));
    const lit = mix(base, warm, side ** 6 * (1 - smooth(0, 0.35, Math.max(d.y, 0))) * 0.85);
    return lit.map((v, i) => v + warm[i] * (0.4 * near ** 14 + 2.5 * near ** 200)) as Rgb;
  };
}

/** Read an equirectangular HDR picture in a direction, turned by `rotation` degrees about the vertical. */
function pixels(texture: THREE.DataTexture, rotation: number): (d: THREE.Vector3) => Rgb {
  const { data, width, height } = texture.image as { data: Uint16Array; width: number; height: number };
  return (d) => {
    const turn = Math.atan2(d.z, d.x) / (2 * Math.PI) + 0.5 + rotation / 360;
    const x = Math.min(width - 1, Math.floor((turn - Math.floor(turn)) * width));
    const y = Math.min(height - 1, Math.floor((0.5 - Math.asin(d.y) / Math.PI) * height));
    const at = (y * width + x) * 4;
    return [0, 1, 2].map((i) => THREE.DataUtils.fromHalfFloat(data[at + i])) as Rgb;
  };
}

function direction(column: number, row: number, out = new THREE.Vector3()): THREE.Vector3 {
  const around = (column / WIDTH - 0.5) * 2 * Math.PI;
  const up = (row / HEIGHT - 0.5) * Math.PI;
  return out.set(Math.cos(up) * Math.cos(around), Math.sin(up), Math.cos(up) * Math.sin(around));
}

/** The index in the running totals `sums[from..to]` that `x` (0 to 1) falls in, and how far into it. */
function pick(sums: Float64Array, from: number, to: number, x: number): { index: number; within: number } {
  const base = from === 0 ? 0 : sums[from - 1];
  const goal = base + x * (sums[to - 1] - base);
  let low = from;
  let high = to - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sums[middle] > goal) high = middle;
    else low = middle + 1;
  }
  const before = low === from ? base : sums[low - 1];
  return { index: low, within: sums[low] > before ? (goal - before) / (sums[low] - before) : 0.5 };
}

export interface Sky {
  /** For the materials' `envMap`. */
  reflections: THREE.Texture;
  bounce: THREE.Color;
  /** The average color at the horizon: what distance fades into. */
  horizon: THREE.Color;
  show: (scene: THREE.Scene) => void;
  /** Turn `lamp` into the part of the sky that `at` chooses; it then shines from `lamp.userData.toward`. */
  aim: (lamp: THREE.DirectionalLight, at: Vec2) => void;
}

export async function createSky(environment: Environment, renderer: THREE.WebGLRenderer): Promise<Sky> {
  const strength = environment.intensity ?? 1;
  const rotation = environment.rotation ?? 0;
  const picture = environment.src ? await new HDRLoader().loadAsync(new URL(environment.src, document.baseURI).href) : null;
  const read = picture ? pixels(picture, rotation) : gradient(environment.sky!);

  const data = new Uint16Array(WIDTH * HEIGHT * 4);
  const colors = new Float32Array(WIDTH * HEIGHT * 3);
  // Running totals of the light of each texel above the horizon, for choosing by brightness.
  const sums = new Float64Array(WIDTH * HEIGHT);
  const mean = [0, 0, 0];
  const horizon = [0, 0, 0];
  const texel = ((2 * Math.PI) / WIDTH) * (Math.PI / HEIGHT);
  const d = new THREE.Vector3();
  let total = 0;
  for (let row = 0; row < HEIGHT; row++) {
    for (let column = 0; column < WIDTH; column++) {
      const at = row * WIDTH + column;
      direction(column + 0.5, row + 0.5, d);
      const color = read(d).map((v) => Math.min(Math.max(v, 0) * strength, 65000)) as Rgb;
      color.forEach((v, i) => {
        data[at * 4 + i] = THREE.DataUtils.toHalfFloat(v);
        colors[at * 3 + i] = v;
      });
      data[at * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
      if (row < HEIGHT / 2) continue;
      const size = texel * Math.sqrt(1 - d.y * d.y);
      color.forEach((v, i) => { mean[i] += (v * size) / (2 * Math.PI); });
      if (row < HEIGHT / 2 + 8) color.forEach((v, i) => { horizon[i] += v / (8 * WIDTH); });
      total += luminance(color) * size;
      sums[at] = total;
    }
  }

  const map = new THREE.DataTexture(data, WIDTH, HEIGHT, THREE.RGBAFormat, THREE.HalfFloatType);
  Object.assign(map, { mapping: THREE.EquirectangularReflectionMapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, needsUpdate: true });
  const filter = new THREE.PMREMGenerator(renderer);
  const reflections = filter.fromEquirectangular(map).texture;
  filter.dispose();

  const first = (HEIGHT / 2) * WIDTH;
  // The rows' own totals: the last texel of each row.
  const rows = Float64Array.from({ length: HEIGHT / 2 }, (_, row) => sums[first + (row + 1) * WIDTH - 1]);
  return {
    reflections,
    bounce: new THREE.Color(...(mean as Rgb)).multiplyScalar(BOUNCE),
    horizon: new THREE.Color(...(horizon as Rgb)),
    show: (scene) => {
      scene.background = map;
      if (!picture) return;
      picture.mapping = THREE.EquirectangularReflectionMapping;
      scene.background = picture;
      scene.backgroundRotation.y = THREE.MathUtils.degToRad(rotation);
      scene.backgroundIntensity = strength;
    },
    aim: (lamp, [across, up]) => {
      if (total === 0) {
        lamp.intensity = 0;
        return;
      }
      const row = pick(rows, 0, HEIGHT / 2, up);
      const start = first + row.index * WIDTH;
      const column = pick(sums, start, start + WIDTH, across);
      const at = column.index * 3;
      const color: Rgb = [colors[at], colors[at + 1], colors[at + 2]];
      // Bright parts are chosen more often, so every pass carries the same amount of light.
      lamp.color.setRGB(...color).multiplyScalar(1 / luminance(color));
      lamp.intensity = total;
      lamp.userData.toward = direction((column.index % WIDTH) + column.within, HEIGHT / 2 + row.index + row.within);
    },
  };
}

/** Let a material reflect the sky, and take its soft light from the passes instead of from the unshadowed sky. */
export function underSky(material: THREE.Material, sky: Sky, reflections: number): void {
  if (!(material instanceof THREE.MeshStandardMaterial)) return;
  // Set on the material itself: `scene.environment` ignores `envMapIntensity`.
  material.envMap = sky.reflections;
  material.envMapIntensity = reflections;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.skyBounce = { value: sky.bounce };
    const head = "vec3 getIBLIrradiance( const in vec3 normal ) {";
    const chunk = THREE.ShaderChunk.envmap_physical_pars_fragment;
    if (!chunk.includes(head)) throw new Error("This Three.js version has another environment shader.");
    shader.fragmentShader = shader.fragmentShader.replace("#include <envmap_physical_pars_fragment>", () => `uniform vec3 skyBounce;\n${chunk.replace(head, `${head}\n\t\treturn PI * skyBounce;`)}`);
  };
  material.customProgramCacheKey = () => "under-sky";
}
