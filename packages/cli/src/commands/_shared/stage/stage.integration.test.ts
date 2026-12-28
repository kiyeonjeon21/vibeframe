/**
 * Renders a project whose second scene is a 3D stage and reads the frames.
 * An empty canvas still makes an MP4, so the test looks for the model where
 * the camera puts it at two times.
 *
 * Runs wherever Chrome and FFmpeg exist. Two seconds long, like the Lottie
 * test, because every frame is captured in Chrome.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findChrome } from "../../../pipeline/renderers/chrome.js";
import { commandExists } from "../../../utils/exec-safe.js";
import { executeSceneAdd } from "../../scene.js";
import { packGlb, tetrahedron } from "../model3d/glb-fixture.js";
import { runProjectLint } from "../scene-lint.js";
import { scaffoldSceneProject } from "../scene-project.js";
import { executeSceneRender } from "../scene-render.js";

const canRender = !!findChrome() && commandExists("ffmpeg");

/** One frame as 1920x1080 gray bytes. */
const grayFrame = (video: string, time: number) =>
  execFileSync("ffmpeg", ["-v", "error", "-ss", String(time), "-i", video, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 8 * 1024 * 1024 });

/** The columns of the frame at `time` that hold a pixel brighter than the black background. */
function litColumns(video: string, time: number): { from: number; to: number } | null {
  const gray = grayFrame(video, time);
  const lit: number[] = [];
  for (let x = 0; x < 1920; x++) for (let y = 0; y < 1080; y += 4) if (gray[y * 1920 + x] > 60) { lit.push(x); break; }
  return lit.length > 0 ? { from: lit[0], to: lit[lit.length - 1] } : null;
}

describe.skipIf(!canRender)("scene add --stage (Chrome + FFmpeg)", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "scene-stage-it-"));
    const { json, bin } = tetrahedron();
    writeFileSync(join(dir, "tetra.glb"), packGlb(json, bin));
    // The model slides from left to right in front of a fixed camera.
    const stage = {
      version: "0",
      duration: 1,
      background: "#000000",
      ambient: 1,
      models: [{ src: "tetra.glb", path: [{ time: 0, position: [-2, -1, 0] }, { time: 1, position: [2, -1, 0], ease: "linear" }] }],
      camera: [{ time: 0, position: [0, 0, 8], target: [0, 0, 0] }],
      lights: [{ type: "directional", position: [1, 2, 4], intensity: 4 }],
    };
    writeFileSync(join(dir, "shot.stage.json"), JSON.stringify(stage));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("draws the model where it is at the scene's own time", async () => {
    const project = join(dir, "project");
    await scaffoldSceneProject({ dir: project, name: "stage", aspect: "16:9", duration: 2 });
    const common = { preset: "simple" as const, projectDir: project, skipAudio: true, skipImage: true };
    expect(await executeSceneAdd({ ...common, name: "intro", duration: 1 })).toMatchObject({ success: true, start: 0 });
    expect(await executeSceneAdd({ ...common, name: "shot", stage: join(dir, "shot.stage.json") })).toMatchObject({ success: true, start: 1, duration: 1 });
    expect((await runProjectLint({ projectDir: project })).errorCount).toBe(0);

    const render = await executeSceneRender({ projectDir: project, output: "out.mp4", quality: "draft" });
    expect(render.success, render.error).toBe(true);
    const video = join(project, "out.mp4");
    // Scene-local 0.45 s and 0.55 s, clear of the crossfade: the model is 0.4 m, about 86 px, further right.
    const early = litColumns(video, 1.45);
    const late = litColumns(video, 1.55);
    expect(early).not.toBeNull();
    expect(late!.from - early!.from).toBeGreaterThan(40);
    expect(late!.from - early!.from).toBeLessThan(130);
  }, 360_000);

  it("lights a stage from its sky and blurs what moves while the shutter is open", async () => {
    const stage = JSON.parse(readFileSync(join(dir, "shot.stage.json"), "utf-8"));
    delete stage.ambient;
    delete stage.lights;
    // The still model on the left and the moving one stand the same; no lamp, so any light is the sky's.
    stage.models = [{ src: "tetra.glb", position: [-2.5, -1, 0] }, { src: "tetra.glb", path: [{ time: 0, position: [0, -1, 0] }, { time: 1, position: [3, -1, 0], ease: "linear" }] }];
    stage.environment = { sky: { top: "#4060a0", horizon: "#c0a080" } };
    stage.look = { samples: 4, shutter: 0.2 };
    writeFileSync(join(dir, "film.stage.json"), JSON.stringify(stage));

    const project = join(dir, "film");
    await scaffoldSceneProject({ dir: project, name: "film", aspect: "16:9", duration: 1 });
    expect(await executeSceneAdd({ preset: "simple", projectDir: project, skipAudio: true, skipImage: true, name: "shot", stage: join(dir, "film.stage.json") })).toMatchObject({ success: true });
    const render = await executeSceneRender({ projectDir: project, output: "out.mp4", quality: "draft", fps: 24 });
    expect(render.success, render.error).toBe(true);

    const gray = grayFrame(join(project, "out.mp4"), 0.5);
    /** How many pixels of the row just above the models' feet are neither background nor fully lit. */
    const soft = (from: number, to: number) => {
      const row = [...gray.subarray(1920 * 640 + from, 1920 * 640 + to)];
      const top = Math.max(...row);
      expect(top).toBeGreaterThan(60);
      return row.filter((v) => v > top * 0.15 && v < top * 0.85).length;
    };
    expect(soft(960, 1920)).toBeGreaterThan(soft(0, 900) + 40);
  }, 360_000);

  it("mirrors a spotlit model in a wet floor", async () => {
    const stage = {
      version: "0",
      duration: 1,
      background: "#000000",
      ground: { color: "#000000", wetness: 1 },
      models: [{ src: "tetra.glb", position: [0, 0.3, 0] }],
      camera: [{ time: 0, position: [0, 0.8, 8], target: [0, 0.3, 0] }],
      lights: [{ type: "spot", position: [0, 3, 6], target: [0, 0.5, 0], angle: 30, intensity: 400, shadow: true }],
      look: { samples: 4 },
    };
    writeFileSync(join(dir, "wet.stage.json"), JSON.stringify(stage));
    const project = join(dir, "wet");
    await scaffoldSceneProject({ dir: project, name: "wet", aspect: "16:9", duration: 1 });
    expect(await executeSceneAdd({ preset: "simple", projectDir: project, skipAudio: true, skipImage: true, name: "shot", stage: join(dir, "wet.stage.json") })).toMatchObject({ success: true });
    const render = await executeSceneRender({ projectDir: project, output: "out.mp4", quality: "draft", fps: 24 });
    expect(render.success, render.error).toBe(true);

    const gray = grayFrame(join(project, "out.mp4"), 0.5);
    /** The brightest pixel of a band of rows, within some columns. */
    const brightest = (top: number, bottom: number, from: number, to: number) => {
      let most = 0;
      for (let y = top; y < bottom; y++) for (let x = from; x < to; x++) most = Math.max(most, gray[y * 1920 + x]);
      return most;
    };
    // The camera looks at the model's foot, so the model is above the middle row and its image below it.
    expect(brightest(200, 520, 800, 1300)).toBeGreaterThan(100);
    expect(brightest(660, 900, 800, 1300)).toBeGreaterThan(40);
    expect(brightest(660, 900, 100, 400)).toBeLessThan(25);
  }, 360_000);
});
