/**
 * The browser side of a stage: draws one 3D shot on a canvas with Three.js.
 * Bundled to `dist/stage/runtime.js` and copied into the projects that use
 * it. Every frame is a function of the time it is asked for: there is no
 * clock, no animation loop and no randomness.
 *
 * A stage with an `environment` or a `look` is filmed: each frame is the
 * average of many passes (see samples.ts). Any other stage is drawn once.
 */

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { MeshoptDecoder } from "meshoptimizer";

import { DEFAULT_SAMPLES, framePasses } from "../commands/_shared/stage/samples.js";
import type { Stage } from "../commands/_shared/stage/stage.js";
import { cameraAt, clipTimeAt, moveAt, type Vec3 } from "../commands/_shared/stage/timeline.js";
import { createFilm, throughLens } from "./film.js";
import { createGround, wetGround } from "./ground.js";
import { createSky, underSky } from "./sky.js";

const DEFAULT_LIGHTS: NonNullable<Stage["lights"]> = [{ type: "directional", position: [4, 6, 4], intensity: 3, shadow: true }];
/** Passes while someone watches the preview, where a frame has to be quick. */
const PREVIEW_SAMPLES = 8;
/** Set by the renderer that captures the frames, and only by it. */
const rendering = () => "__HF_VIRTUAL_TIME__" in window;
const degrees = (rotation: Vec3): Vec3 => rotation.map((v) => THREE.MathUtils.degToRad(v)) as Vec3;

/** Load the stage and return the function that draws it at `t` seconds. */
export async function createStage(canvas: HTMLCanvasElement, stage: Stage): Promise<(t: number) => void> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(canvas.width, canvas.height, false);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const filmed = stage.environment !== undefined || stage.look !== undefined;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(stage.background ?? "#101418");
  const sky = stage.environment ? await createSky(stage.environment, renderer) : null;
  if (sky) {
    if (!stage.background) sky.show(scene);
  } else {
    const environment = new THREE.PMREMGenerator(renderer);
    scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = stage.ambient ?? 0.4;
  }
  if (stage.fog) {
    const color = stage.fog.color ? new THREE.Color(stage.fog.color) : (sky?.horizon ?? (scene.background as THREE.Color));
    scene.fog = new THREE.FogExp2(color, stage.fog.density);
  }

  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const files = new Map<string, ReturnType<typeof loader.loadAsync>>();
  const load = (src: string) => {
    const known = files.get(src) ?? loader.loadAsync(new URL(src, document.baseURI).href);
    files.set(src, known);
    return known;
  };

  const updates: Array<(t: number) => void> = [];
  const bounds = new THREE.Box3();
  for (const model of stage.models) {
    const gltf = await load(model.src);
    // The clips move the file's own nodes, so the placement goes on a holder around them.
    const holder = new THREE.Group();
    const object = clone(gltf.scene);
    holder.add(object);
    holder.scale.setScalar(model.scale ?? 1);
    scene.add(holder);
    object.traverse((node) => {
      if (!(node as THREE.Mesh).isMesh) return;
      node.castShadow = true;
      node.receiveShadow = true;
      // A skinned mesh is culled by its rest pose, which its clip may leave.
      node.frustumCulled = false;
    });

    const path = model.path ?? [{ time: 0, position: model.position ?? [0, 0, 0], rotation: model.rotation }];
    const place = (t: number) => {
      const at = moveAt(path, t);
      holder.position.set(...at.position);
      holder.rotation.set(...degrees(at.rotation));
    };
    for (const step of path) {
      place(step.time);
      holder.updateMatrixWorld(true);
      bounds.expandByObject(holder);
    }
    updates.push(place);

    const { clip } = model;
    if (clip) {
      const animation = gltf.animations.find((candidate) => candidate.name === clip.name);
      if (!animation) throw new Error(`${model.src} has no clip "${clip.name}"`);
      const mixer = new THREE.AnimationMixer(object);
      const action = mixer.clipAction(animation).play();
      updates.push((t) => {
        action.time = clipTimeAt(clip, animation.duration, t);
        mixer.update(0);
      });
    }
  }

  const around = bounds.getBoundingSphere(new THREE.Sphere());
  const suns: Array<{ lamp: THREE.DirectionalLight; direction: THREE.Vector3; spread: number }> = [];
  for (const light of stage.lights ?? (sky ? [] : DEFAULT_LIGHTS)) {
    const color = light.color ?? "#ffffff";
    if (light.type === "point") {
      const point = new THREE.PointLight(color, light.intensity ?? 20);
      point.position.set(...light.position);
      scene.add(point);
      continue;
    }
    if (light.type === "spot") {
      const spot = new THREE.SpotLight(color, light.intensity ?? 60, 0, THREE.MathUtils.degToRad((light.angle ?? 40) / 2), light.softness ?? 0.5);
      spot.position.set(...light.position);
      spot.target.position.set(...light.target);
      scene.add(spot, spot.target);
      if (light.shadow) {
        spot.castShadow = true;
        spot.shadow.mapSize.set(2048, 2048);
        spot.shadow.camera.near = 0.1;
        spot.shadow.camera.far = spot.position.distanceTo(around.center) + around.radius;
        spot.shadow.normalBias = 0.02;
      }
      continue;
    }
    const sun = new THREE.DirectionalLight(color, light.intensity ?? 3);
    // A directional light has a direction, not a place: put it far enough out for its shadow to cover every model.
    const direction = new THREE.Vector3(...light.position).normalize();
    sun.target.position.copy(around.center);
    sun.position.copy(around.center).addScaledVector(direction, around.radius * 3);
    scene.add(sun, sun.target);
    suns.push({ lamp: sun, direction, spread: Math.tan(THREE.MathUtils.degToRad((light.angle ?? 0) / 2)) });
    if (light.shadow) castShadow(sun, around.radius * 1.5, around.radius);
  }

  const ground = stage.ground ? await createGround(stage.ground, renderer) : null;
  if (ground) scene.add(ground);

  const camera = new THREE.PerspectiveCamera(35, canvas.width / canvas.height, 0.05, 1000);
  /** Put everything where it is at `t`; returns how far away the camera's target is. */
  const pose = (t: number): number => {
    for (const update of updates) update(t);
    const at = cameraAt(stage.camera, t);
    camera.fov = at.fov;
    camera.updateProjectionMatrix();
    camera.position.set(...at.position);
    camera.lookAt(...at.target);
    return camera.position.distanceTo(new THREE.Vector3(...at.target));
  };
  if (!filmed) {
    await renderer.compileAsync(scene, camera);
    return (t) => {
      pose(t);
      renderer.render(scene, camera);
    };
  }

  const look = stage.look ?? {};
  const film = createFilm(renderer, look, canvas.width, canvas.height);
  const samples = look.samples ?? DEFAULT_SAMPLES;
  const passes = framePasses(rendering() ? samples : Math.min(samples, PREVIEW_SAMPLES));
  const skyLamp = new THREE.DirectionalLight();
  if (sky) {
    scene.add(skyLamp, skyLamp.target);
    scene.traverse((node) => {
      if (!(node as THREE.Mesh).isMesh) return;
      for (const material of [(node as THREE.Mesh).material].flat()) underSky(material, sky, stage.environment?.reflections ?? 1);
      // Glass lets the light through.
      if ([(node as THREE.Mesh).material].flat().every((material) => material.transparent)) node.castShadow = false;
    });
    castShadow(skyLamp, 1, 1);
  }
  const mirror = ground && stage.ground?.wetness ? wetGround(ground, stage.ground.wetness, canvas.width, canvas.height) : null;
  const toward = new THREE.Vector3();
  const middle = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();

  await renderer.compileAsync(scene, camera);
  let drawn: number | undefined;
  return (t) => {
    if (t === drawn) return;
    drawn = t;
    film.begin();
    for (const [index, pass] of passes.entries()) {
      const away = pose(Math.max(0, t + pass.shutter * (look.shutter ?? 0)));
      // Shadows are sharpest where the camera looks: the nearer its target, the smaller the place they cover.
      const reach = Math.min(around.radius * 1.5, Math.max(away * 4, around.radius * 0.1));
      camera.getWorldDirection(toward);
      middle.copy(camera.position).addScaledVector(toward, away);
      if (reach >= around.radius * 1.5) middle.copy(around.center);
      for (const { lamp, direction, spread } of suns) {
        side.set(direction.z, 0, -direction.x);
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
        side.normalize();
        up.crossVectors(direction, side);
        toward.copy(direction).addScaledVector(side, pass.light[0] * spread).addScaledVector(up, pass.light[1] * spread);
        aimLamp(lamp, toward.normalize(), middle, reach, around.radius);
      }
      if (sky) {
        sky.aim(skyLamp, pass.sky);
        aimLamp(skyLamp, skyLamp.userData.toward ?? up.set(0, 1, 0), middle, reach, around.radius);
      }
      const aperture = (look.focus?.aperture ?? 0) / 2;
      throughLens(camera, pass.pixel, [pass.lens[0] * aperture, pass.lens[1] * aperture], look.focus?.distance ?? away, canvas.width, canvas.height);
      mirror?.(renderer, scene, camera, index);
      // The mirror image has just drawn this pass's shadows.
      renderer.shadowMap.autoUpdate = !mirror;
      film.expose(() => renderer.render(scene, camera), passes.length);
      renderer.shadowMap.autoUpdate = true;
    }
    film.develop(t);
  };
}

/** Give a lamp a shadow that covers `reach` meters around its target, from things up to `size` meters away. */
function castShadow(lamp: THREE.DirectionalLight, reach: number, size: number): void {
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(2048, 2048);
  frameShadow(lamp, reach, size);
}

function frameShadow(lamp: THREE.DirectionalLight, reach: number, size: number): void {
  Object.assign(lamp.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: size * 0.1, far: size * 6 });
  lamp.shadow.camera.updateProjectionMatrix();
  lamp.shadow.normalBias = (reach / 1.5) * 0.005;
}

function aimLamp(lamp: THREE.DirectionalLight, direction: THREE.Vector3, middle: THREE.Vector3, reach: number, size: number): void {
  lamp.target.position.copy(middle);
  lamp.position.copy(middle).addScaledVector(direction, size * 3);
  if (lamp.castShadow) frameShadow(lamp, reach, size);
}
