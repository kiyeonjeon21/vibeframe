/**
 * The floor of a stage, at y = 0: a color or a tiled scan of a surface, dry
 * or wet. A wet floor mirrors the scene, drawn once more in every pass from
 * under the floor. Each pass looks in a slightly different direction of the
 * surface's roughness, so a reflection is sharp where something touches the
 * floor and a long streak where it is far above it.
 */

import * as THREE from "three";

import type { Stage } from "../commands/_shared/stage/stage.js";

type Ground = NonNullable<Stage["ground"]>;

/** Meters across one repeat of a tile, unless the stage says so. */
const TILE_SIZE = 2;

export async function createGround(ground: Ground, renderer: THREE.WebGLRenderer): Promise<THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial>> {
  const { tile, radius = 50 } = ground;
  const pictures = new THREE.TextureLoader();
  const load = async (src: string | undefined, colorSpace: THREE.ColorSpace) => {
    if (!src) return null;
    const texture = await pictures.loadAsync(new URL(src, document.baseURI).href);
    texture.colorSpace = colorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.setScalar((2 * radius) / (tile?.size ?? TILE_SIZE));
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return texture;
  };
  const [map, normalMap, roughnessMap] = await Promise.all([
    load(tile?.color, THREE.SRGBColorSpace),
    load(tile?.normal, THREE.NoColorSpace),
    load(tile?.roughness, THREE.NoColorSpace),
  ]);
  const material = new THREE.MeshStandardMaterial({
    // A picture has its own colors; `color` then tints it.
    color: ground.color ?? (map ? "#ffffff" : "#2b3038"),
    roughness: roughnessMap ? 1 : 0.9,
    map,
    normalMap,
    roughnessMap,
  });
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 128), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  return mesh;
}

const HEAD = `
varying vec3 vFloor;
uniform sampler2D mirror, mirrorDepth;
uniform mat4 mirrorView, mirrorInverse;
uniform float wetness, seed;
float wetHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float wetNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), f.x), mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + 1.0), f.x), f.y);
}
float wetFractal(vec2 p) {
  float sum = 0.0, part = 0.5;
  for (int i = 0; i < 5; i++) { sum += part * wetNoise(p); p = p * 2.03 + 7.1; part *= 0.5; }
  return sum;
}`;

// Water fills the low places first; what is around them is damp, which makes it darker and smoother.
const SURFACE = `
float damp = smoothstep(0.0, 0.4, wetness);
float level = 0.8 - 0.6 * wetness - 0.25 * smoothstep(0.8, 1.0, wetness);
float puddle = smoothstep(level, level + 0.05, wetFractal(vFloor.xz * 0.8 + 3.0));
diffuseColor.rgb *= mix(1.0, mix(0.45, 0.3, puddle), damp);
roughnessFactor = mix(roughnessFactor, min(roughnessFactor, mix(0.55, 0.35, puddle)), damp);`;

// After the fog: the mirror's picture has its own, over the whole way the light came.
const REFLECT = `
{
  vec3 toEye = normalize(cameraPosition - vFloor);
  vec3 bumps = inverseTransformDirection(normal, viewMatrix);
  vec2 dice = vec2(wetHash(gl_FragCoord.xy + seed * 17.3), wetHash(gl_FragCoord.yx * 1.3 + seed * 9.1));
  vec2 lobe = sqrt(-2.0 * log(max(dice.x, 1e-3))) * vec2(cos(6.2831853 * dice.y), sin(6.2831853 * dice.y));
  vec2 slope = mix(bumps.xz * 0.35 + lobe * 0.05, bumps.xz * 0.01 + lobe * 0.002, puddle);
  vec3 facet = normalize(vec3(slope.x, 1.0, slope.y));
  // How far away the mirrored thing is decides how far a tilted facet moves its picture.
  vec4 straight = mirrorView * vec4(vFloor, 1.0);
  vec2 seen = clamp(straight.xy / straight.w, 0.001, 0.999);
  vec4 there = mirrorInverse * vec4(seen, texture2D(mirrorDepth, seen).r, 1.0);
  float away = clamp(distance(there.xyz / there.w, vFloor), 0.02, 40.0);
  vec3 bounced = reflect(-toEye, facet);
  bounced.y = max(bounced.y, 0.01);
  vec4 bent = mirrorView * vec4(vFloor + bounced * away, 1.0);
  vec3 image = min(texture2D(mirror, clamp(bent.xy / bent.w, 0.001, 0.999)).rgb, vec3(32.0));
  float facing = clamp(dot(toEye, facet), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
  gl_FragColor.rgb += image * fresnel * damp * mix(0.6, 1.0, puddle);
}`;

/** Make the floor wet. Returns what draws its mirror image; call it before every pass, with the camera in place. */
export function wetGround(mesh: THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial>, wetness: number, width: number, height: number): (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, pass: number) => void {
  const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(width, height, THREE.FloatType) });
  const uniforms = {
    mirror: { value: target.texture },
    mirrorDepth: { value: target.depthTexture },
    mirrorView: { value: new THREE.Matrix4() },
    mirrorInverse: { value: new THREE.Matrix4() },
    wetness: { value: wetness },
    seed: { value: 0 },
  };
  const { material } = mesh;
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vFloor;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvFloor = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${HEAD}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${SURFACE}`)
      // The mirror shows what is around too, so the environment is not reflected a second time.
      .replace("#include <lights_fragment_maps>", "#include <lights_fragment_maps>\nradiance *= 1.0 - damp;")
      .replace("#include <fog_fragment>", `#include <fog_fragment>\n${REFLECT}`);
  };
  material.customProgramCacheKey = () => `${key} wet`;

  const flip = new THREE.Matrix4().makeScale(1, -1, 1);
  const toPicture = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  const below = new THREE.PerspectiveCamera();
  below.matrixAutoUpdate = false;
  below.matrixWorldAutoUpdate = false;
  const floor = new THREE.Plane();
  const clip = new THREE.Vector4();
  const corner = new THREE.Vector4();

  return (renderer, scene, camera, pass) => {
    camera.updateMatrixWorld();
    // The camera mirrored in the floor, and turned over so that faces keep their front.
    below.matrixWorld.copy(flip).multiply(camera.matrixWorld).multiply(flip);
    below.matrixWorldInverse.copy(below.matrixWorld).invert();
    below.projectionMatrix.copy(camera.projectionMatrix);
    const projection = below.projectionMatrix.elements;
    projection[9] *= -1;

    // Its near plane is the floor, so nothing under the floor gets in the way (Lengyel's oblique near plane).
    floor.set(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(below.matrixWorldInverse);
    clip.set(floor.normal.x, floor.normal.y, floor.normal.z, floor.constant);
    corner.set((Math.sign(clip.x) + projection[8]) / projection[0], (Math.sign(clip.y) + projection[9]) / projection[5], -1, (1 + projection[10]) / projection[14]);
    clip.multiplyScalar(2 / clip.dot(corner));
    projection[2] = clip.x;
    projection[6] = clip.y;
    projection[10] = clip.z + 1;
    projection[14] = clip.w;
    below.projectionMatrixInverse.copy(below.projectionMatrix).invert();

    uniforms.mirrorView.value.copy(toPicture).multiply(below.projectionMatrix).multiply(below.matrixWorldInverse);
    uniforms.mirrorInverse.value.copy(uniforms.mirrorView.value).invert();
    uniforms.seed.value = pass;
    mesh.visible = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, below);
    mesh.visible = true;
  };
}
