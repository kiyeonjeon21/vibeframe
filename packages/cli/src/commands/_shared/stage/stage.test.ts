import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { packGlb, skinnedTetrahedron, tetrahedron } from "../model3d/glb-fixture.js";
import { emitSceneHtml } from "../scene-html-emit.js";
import { undrawnStages } from "../scene-render.js";
import { prepareStage, readStage, STAGE_RUNTIME, type Stage } from "./stage.js";

let dir: string;
let project: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-stage-"));
  project = join(dir, "project");
  mkdirSync(project);
  writeFileSync(join(dir, "Robot One.glb"), skinnedTetrahedron());
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const shot = (): Record<string, unknown> => ({
  version: "0",
  duration: 4,
  models: [{ src: "Robot One.glb", clip: { name: "walk" } }],
  camera: [{ time: 0, position: [0, 1, 5], target: [0, 1, 0] }],
});
function save(stage: unknown): string {
  const file = join(dir, "shot.stage.json");
  writeFileSync(file, typeof stage === "string" ? stage : JSON.stringify(stage));
  return file;
}
async function problem(stage: unknown): Promise<string> {
  const result = await prepareStage(save(stage), project);
  return result.success ? "" : result.error;
}

describe("readStage", () => {
  it("accepts the examples in docs/stage.md", async () => {
    const [example, evening, wet] = [...readFileSync(new URL("../../../../../../docs/stage.md", import.meta.url), "utf-8").matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1]);
    expect(await readStage(save(example))).toMatchObject({ success: true });
    expect(await readStage(save({ ...shot(), ...JSON.parse(evening) }))).toMatchObject({ success: true });
    expect(await readStage(save({ ...shot(), ...JSON.parse(evening), ...JSON.parse(wet) }))).toMatchObject({ success: true });
  });

  it.each([
    ["not JSON", "{", /not JSON/],
    ["an unknown member", { ...shot(), mist: 1 }, /mist/],
    ["an environment that is both a sky and a picture", { ...shot(), environment: { src: "a.hdr", sky: { top: "#000000", horizon: "#ffffff" } } }, /environment: give either sky or src/],
    ["an environment that is neither", { ...shot(), environment: { intensity: 2 } }, /environment: give either sky or src/],
    ["a turned sky", { ...shot(), environment: { rotation: 9, sky: { top: "#000000", horizon: "#ffffff" } } }, /a sky has toward/],
    ["ambient beside an environment", { ...shot(), ambient: 1, environment: { sky: { top: "#000000", horizon: "#ffffff" } } }, /use environment\.intensity/],
    ["a wet floor on a stage that is drawn once", { ...shot(), ground: { wetness: 0.5 } }, /ground\.wetness needs an environment or a look/],
    ["a tile without a picture", { ...shot(), ground: { tile: { size: 2 } } }, /ground\.tile: give at least one/],
    ["a spotlight that points nowhere", { ...shot(), lights: [{ type: "spot", position: [0, 3, 0] }] }, /lights\.0\.target/],
    ["more passes than the limit", { ...shot(), look: { samples: 1000 } }, /look\.samples/],
    ["another version", { ...shot(), version: "1" }, /version/],
    ["keys out of order", { ...shot(), camera: [{ time: 1, position: [0, 0, 1], target: [0, 0, 0] }, { time: 1, position: [0, 0, 2], target: [0, 0, 0] }] }, /camera: each key's time must be later/],
    ["a color name", { ...shot(), background: "red" }, /background: must be a color like/],
    ["a path beside a position", { ...shot(), models: [{ src: "a.glb", position: [0, 0, 0], path: [{ time: 0, position: [0, 0, 0] }] }] }, /models\.0: give either path/],
  ])("refuses %s", async (_name, stage, message) => {
    const result = await readStage(save(stage));
    expect(result.success ? "" : result.error).toMatch(message);
  });
});

describe("prepareStage", () => {
  it("writes nothing until it is installed, then copies each model once under its content's name", async () => {
    const stage = { ...shot(), models: [{ src: "Robot One.glb" }, { src: "./Robot One.glb", position: [2, 0, 0] }] };
    const prepared = await prepareStage(save(stage), project);
    if (!prepared.success) throw new Error(prepared.error);
    expect(readdirSync(project)).toEqual([]);
    expect(prepared.stage.models[0].src).toMatch(/^assets\/models\/robot-one-[0-9a-f]{12}\.glb$/);
    expect(prepared.stage.models[1].src).toBe(prepared.stage.models[0].src);
  });

  it("refuses a clip the model does not have, naming the ones it has", async () => {
    expect(await problem({ ...shot(), models: [{ src: "Robot One.glb", clip: { name: "run" } }] })).toMatch(/no clip "run".*walk/);
  });

  it("refuses a missing model, a URL, other bytes than the stage names, and a model that needs other files", async () => {
    expect(await problem({ ...shot(), models: [{ src: "none.glb" }] })).toMatch(/models\.0\.src: File not found/);
    expect(await problem({ ...shot(), models: [{ src: "https://example.com/a.glb" }] })).toMatch(/relative to the stage file/);
    expect(await problem({ ...shot(), models: [{ src: "Robot One.glb", sha256: "0".repeat(64) }] })).toMatch(/its sha256 is/);
    const { json, bin } = tetrahedron();
    writeFileSync(join(dir, "outside.glb"), packGlb({ ...json, images: [{ uri: "skin.png" }] }, bin));
    expect(await problem({ ...shot(), models: [{ src: "outside.glb" }] })).toMatch(/skin\.png/);
    expect(existsSync(join(project, "assets"))).toBe(false);
  });
});

describe("a stage's environment picture", () => {
  const lit = (src: string) => ({ ...shot(), environment: { src } });

  it("is copied beside the models under its content's name", async () => {
    writeFileSync(join(dir, "Dusk Alley.hdr"), "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n\x01\x01\x01\x80");
    const prepared = await prepareStage(save(lit("Dusk Alley.hdr")), project);
    if (!prepared.success) throw new Error(prepared.error);
    expect(prepared.warnings).toContainEqual(expect.stringMatching(/32 times.*--gpu/));
    expect(prepared.stage.environment?.src).toMatch(/^assets\/environments\/dusk-alley-[0-9a-f]{12}\.hdr$/);
  });

  it("is refused when it is missing, a URL, or another format", async () => {
    writeFileSync(join(dir, "sky.hdr"), "\x89PNG");
    expect(await problem(lit("none.hdr"))).toMatch(/environment\.src: File not found/);
    expect(await problem(lit("https://example.com/a.hdr"))).toMatch(/relative to the stage file/);
    expect(await problem(lit("sky.hdr"))).toMatch(/not a Radiance \.hdr picture/);
  });
});

describe("the pictures of the floor", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d", "hex");
  const tiled = (tile: Record<string, string>) => ({ ...shot(), ground: { tile } });

  it("are copied under their content's name, with the extension of what they are", async () => {
    writeFileSync(join(dir, "Old Asphalt.jpeg"), PNG);
    const prepared = await prepareStage(save(tiled({ color: "Old Asphalt.jpeg" })), project);
    if (!prepared.success) throw new Error(prepared.error);
    const copy = prepared.stage.ground?.tile?.color;
    expect(copy).toMatch(/^assets\/textures\/old-asphalt-[0-9a-f]{12}\.png$/);
    await prepared.install();
    expect(readFileSync(join(project, copy!))).toEqual(PNG);
  });

  it("are refused when missing, a URL, or not a picture", async () => {
    writeFileSync(join(dir, "note.png"), "not a picture");
    expect(await problem(tiled({ normal: "none.png" }))).toMatch(/ground\.tile\.normal: File not found/);
    expect(await problem(tiled({ color: "https://example.com/a.png" }))).toMatch(/relative to the stage file/);
    expect(await problem(tiled({ roughness: "note.png" }))).toMatch(/not a PNG, JPEG or WebP/);
  });
});

describe("a render with a stage that never loaded", () => {
  const timeout = [{ code: "sub_timeline_readiness_timeout" }];

  it("is a failure, while other projects keep the producer's verdict", async () => {
    mkdirSync(join(project, "compositions"));
    writeFileSync(join(project, "compositions/scene-text.html"), "<p>still</p>");
    expect(await undrawnStages(project, timeout)).toBeUndefined();
    writeFileSync(join(project, "compositions/scene-hero.html"), `import("${STAGE_RUNTIME}")`);
    expect(await undrawnStages(project, timeout)).toContain("compositions/scene-hero.html");
    expect(await undrawnStages(project, [{ code: "media_load_failed" }])).toBeUndefined();
  });
});

describe("a stage scene", () => {
  const html = (over: Record<string, unknown> = {}) =>
    emitSceneHtml({ id: "hero", preset: "simple", width: 1920, height: 1080, duration: 4, stage: { stage: shot() as Stage, runtime: STAGE_RUNTIME }, ...over });

  it("draws the stage instead of the preset, with a title only when one is given", () => {
    expect(html()).toContain('<canvas id="stage-scene-hero" class="stage" width="1920" height="1080">');
    expect(html()).not.toContain('<h1>');
    expect(html()).not.toContain('class="backdrop"');
    expect(html({ headline: "Hello <3" })).toContain("<h1>Hello &lt;3</h1>");
  });

  it("keeps text in the stage from ending the script", () => {
    const stage = { ...shot(), models: [{ src: "a.glb", clip: { name: "</script><b>" } }] } as Stage;
    expect(html({ stage: { stage, runtime: STAGE_RUNTIME } })).not.toContain("</script><b>");
  });
});
