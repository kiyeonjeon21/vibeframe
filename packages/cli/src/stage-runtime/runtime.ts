/**
 * The browser side of a stage: draws one 3D shot on a canvas with Three.js.
 * Bundled to `dist/stage/runtime.js` and copied into the projects that use
 * it. Every frame is a function of the time it is asked for: there is no
 * clock, no animation loop and no randomness.
 */

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { MeshoptDecoder } from "meshoptimizer";

import type { Stage } from "../commands/_shared/stage/stage.js";
import { cameraAt, clipTimeAt, moveAt, type Vec3 } from "../commands/_shared/stage/timeline.js";

const DEFAULT_LIGHTS: NonNullable<Stage["lights"]> = [{ type: "directional", position: [4, 6, 4], intensity: 3, shadow: true }];
const degrees = (rotation: Vec3): Vec3 => rotation.map((v) => THREE.MathUtils.degToRad(v)) as Vec3;

/** Load the stage and return the function that draws it at `t` seconds. */
export async function createStage(canvas: HTMLCanvasElement, stage: Stage): Promise<(t: number) => void> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(canvas.width, canvas.height, false);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(stage.background ?? "#101418");
  const environment = new THREE.PMREMGenerator(renderer);
  scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = stage.ambient ?? 0.4;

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
  for (const light of stage.lights ?? DEFAULT_LIGHTS) {
    const color = light.color ?? "#ffffff";
    if (light.type === "point") {
      const point = new THREE.PointLight(color, light.intensity ?? 20);
      point.position.set(...light.position);
      scene.add(point);
      continue;
    }
    const sun = new THREE.DirectionalLight(color, light.intensity ?? 3);
    // A directional light has a direction, not a place: put it far enough out for its shadow to cover every model.
    const direction = new THREE.Vector3(...light.position).normalize();
    sun.target.position.copy(around.center);
    sun.position.copy(around.center).addScaledVector(direction, around.radius * 3);
    scene.add(sun, sun.target);
    if (light.shadow) {
      const reach = around.radius * 1.5;
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: around.radius * 0.1, far: around.radius * 6 });
      sun.shadow.normalBias = around.radius * 0.005;
    }
  }

  if (stage.ground) {
    const material = new THREE.MeshStandardMaterial({ color: stage.ground.color ?? "#2b3038", roughness: 0.9 });
    const ground = new THREE.Mesh(new THREE.CircleGeometry(stage.ground.radius ?? 50, 128), material);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
  }

  const camera = new THREE.PerspectiveCamera(35, canvas.width / canvas.height, 0.05, 1000);
  const draw = (t: number) => {
    for (const update of updates) update(t);
    const at = cameraAt(stage.camera, t);
    camera.fov = at.fov;
    camera.updateProjectionMatrix();
    camera.position.set(...at.position);
    camera.lookAt(...at.target);
    renderer.render(scene, camera);
  };
  await renderer.compileAsync(scene, camera);
  return draw;
}
