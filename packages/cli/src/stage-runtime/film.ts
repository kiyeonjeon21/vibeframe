/**
 * The camera of a stage with a `look`: averages the passes of a frame in
 * linear light, then develops it (bloom, film tone, contrast, vignette, grain).
 */

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { TexturePass } from "three/addons/postprocessing/TexturePass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

import type { Vec2 } from "../commands/_shared/stage/samples.js";
import type { Stage } from "../commands/_shared/stage/stage.js";

const VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

/** Move the camera to a point of its lens, `lens` meters from the middle, keeping everything `focus` meters away in place. */
export function throughLens(camera: THREE.PerspectiveCamera, pixel: Vec2, lens: Vec2, focus: number, width: number, height: number): void {
  camera.setViewOffset(width, height, pixel[0], pixel[1], width, height);
  if (lens[0] === 0 && lens[1] === 0) return;
  camera.position.add(new THREE.Vector3(lens[0], lens[1], 0).applyQuaternion(camera.quaternion));
  const projection = camera.projectionMatrix.elements;
  projection[8] -= (lens[0] / focus) * projection[0];
  projection[9] -= (lens[1] / focus) * projection[5];
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

export interface Film {
  begin: () => void;
  /** Draw one pass with `render` and add it, as one of `count`. */
  expose: (render: () => void, count: number) => void;
  develop: (time: number) => void;
}

export function createFilm(renderer: THREE.WebGLRenderer, look: NonNullable<Stage["look"]>, width: number, height: number): Film {
  // Adding many passes needs 32 bits; a GPU that cannot blend them gets 16.
  const type = renderer.extensions.has("EXT_float_blend") && renderer.extensions.has("EXT_color_buffer_float") ? THREE.FloatType : THREE.HalfFloatType;
  const one = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const sum = new THREE.WebGLRenderTarget(width, height, { type, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const add = new THREE.ShaderMaterial({
    uniforms: { pass: { value: one.texture }, part: { value: 1 } },
    vertexShader: VERTEX,
    // One pass of a mirror-like glint must not outshine all the others.
    fragmentShader: "uniform sampler2D pass; uniform float part; varying vec2 vUv; void main() { gl_FragColor = vec4(min(texture2D(pass, vUv).rgb, vec3(32.0)) * part, part); }",
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  const quad = new FullScreenQuad(add);

  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = look.exposure ?? 1;
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType }));
  composer.addPass(new TexturePass(sum.texture));
  if (look.bloom) composer.addPass(new UnrealBloomPass(new THREE.Vector2(width, height), look.bloom, 0.7, 1));
  composer.addPass(new OutputPass());
  const finish = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, contrast: { value: look.contrast ?? 0.5 }, vignette: { value: look.vignette ?? 0 }, grain: { value: look.grain ?? 0 }, seed: { value: 0 } },
    vertexShader: VERTEX,
    fragmentShader: `uniform sampler2D tDiffuse; uniform float contrast, vignette, grain, seed; varying vec2 vUv;
      float noise(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void main() {
        vec3 c = clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 1.0);
        c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
        c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.0 + 0.2 * contrast);
        vec2 off = vUv - 0.5;
        c *= 1.0 - vignette * 1.6 * dot(off, off);
        c += (noise(gl_FragCoord.xy + seed) - 0.5) * 0.08 * grain;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  composer.addPass(finish);

  return {
    begin: () => {
      renderer.setRenderTarget(sum);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
    },
    expose: (render, count) => {
      renderer.setRenderTarget(one);
      render();
      add.uniforms.part.value = 1 / count;
      renderer.setRenderTarget(sum);
      const { autoClear } = renderer;
      renderer.autoClear = false;
      quad.render(renderer);
      renderer.autoClear = autoClear;
    },
    develop: (time) => {
      finish.uniforms.seed.value = Math.round(time * 1000) % 997;
      renderer.setRenderTarget(null);
      composer.render();
    },
  };
}
