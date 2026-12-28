import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { drawnPositions } from "./drawn.js";
import { executeEditModel, type EditModelOptions, type EditModelSuccess } from "./edit.js";
import { NOSE, asymmetricCharacter, asymmetricModel, denseGrid, packGlb, skinnedTetrahedron, tetrahedron } from "./glb-fixture.js";
import { executeInspectModel } from "./inspect.js";
import { glbIo } from "./transform.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-edit-model-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function save(bytes: Buffer, name = "in.glb"): string {
  const file = join(dir, name);
  writeFileSync(file, bytes);
  return file;
}
const plain = () => {
  const { json, bin } = tetrahedron();
  return packGlb(json, bin);
};
async function edit(options: EditModelOptions): Promise<EditModelSuccess> {
  const result = await executeEditModel(options);
  if (!result.success) throw new Error(result.error);
  return result;
}
const closeTo = (actual: readonly number[] | undefined, expected: number[]) => {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, i) => expect(actual![i]).toBeCloseTo(value, 4));
};

describe("executeEditModel", () => {
  it("scales to a height and stands the model on the ground, leaving the source alone", async () => {
    const bytes = plain();
    const file = save(bytes);
    const result = await edit({ file, height: 1, origin: "ground" });
    expect(result.outputPath).toBe(join(dir, "in-edited.glb"));
    closeTo(result.inspection.model?.bounds?.min, [-0.25, 0, -0.25]);
    closeTo(result.inspection.model?.bounds?.max, [0.25, 1, 0.25]);
    expect(result.inspection.status).toBe("pass");
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  it("centers without scaling", async () => {
    const result = await edit({ file: save(plain()), origin: "center" });
    closeTo(result.inspection.model?.bounds?.min, [-0.5, -1, -0.5]);
    closeTo(result.inspection.model?.bounds?.max, [0.5, 1, 0.5]);
  });

  it("scales a skinned model by its skeleton, keeping the clip and adding no validator issue", async () => {
    const result = await edit({ file: save(skinnedTetrahedron()), height: 1, origin: "ground" });
    closeTo(result.inspection.model?.bounds?.size, [0.5, 1, 0.5]);
    closeTo([result.inspection.model!.bounds!.min[1]], [0]);
    expect(result.inspection.model?.animations.items).toEqual([{ name: "walk", durationSec: 2 }]);
    expect(result.inspection.model?.skins.count).toBe(1);
    expect(result.inspection.issues.map((issue) => issue.code)).not.toContain("GLTF_NODE_SKINNED_MESH_NON_ROOT");
  });

  it("simplifies to a triangle limit, and leaves a model below it as it is", async () => {
    const file = save(denseGrid(40));
    const result = await edit({ file, maxTriangles: 400 });
    expect(result.before.triangles).toBe(3200);
    expect(result.after.triangles).toBeLessThanOrEqual(400);
    expect(result.after.triangles).toBeGreaterThan(100);
    expect(result.after.bytes).toBeLessThan(result.before.bytes / 2);
    closeTo(result.inspection.model?.bounds?.size.slice(0, 1), [1]);
    expect(result.warnings).toEqual([]);
    expect((await edit({ file, maxTriangles: 5000 })).after.triangles).toBe(3200);
  });

  it("keeps the shape and says so when the limit cannot be reached", async () => {
    const result = await edit({ file: save(plain()), maxTriangles: 1 });
    expect(result.after.triangles).toBe(4);
    expect(result.warnings[0]).toMatch(/to 1 would change its shape too much/);
  });

  it("says which unknown extension data is left out", async () => {
    const { json, bin } = tetrahedron();
    const file = save(packGlb({ ...json, extensionsUsed: ["VENDOR_rig"], extensions: { VENDOR_rig: { a: 1 } } }, bin));
    expect((await edit({ file, origin: "ground" })).warnings[0]).toContain("VENDOR_rig");
  });

  it.each([
    ["no edit", {}, /Nothing to do/],
    ["a fraction of a triangle", { maxTriangles: 0.5 }, /positive integer/],
    ["a negative height", { height: -1 }, /positive number of meters/],
    ["a height that is not a number", { height: Number.NaN }, /positive number of meters/],
    ["a turn that is not a number", { turn: Number.NaN }, /number of degrees/],
    ["an endless turn", { turn: Number.POSITIVE_INFINITY }, /number of degrees/],
    ["another output type", { height: 1, output: "out.gltf" }, /must be a \.glb/],
  ])("refuses %s", async (_name, options, message) => {
    const result = await executeEditModel({ file: save(plain()), ...options });
    expect(result.success ? "" : result.error).toMatch(message);
    expect(readdirSync(dir)).toEqual(["in.glb"]);
  });

  it("refuses to write over the source, and a model it cannot edit, writing nothing", async () => {
    const file = save(plain());
    expect(await executeEditModel({ file, output: file, height: 1 })).toMatchObject({ success: false });
    const { json, bin } = tetrahedron();
    const output = join(dir, "out.glb");
    const outside = save(packGlb({ ...json, images: [{ uri: "skin.png" }] }, bin), "outside.glb");
    expect(await executeEditModel({ file: outside, output, height: 1 })).toMatchObject({ success: false, error: expect.stringContaining("skin.png") });
    const draco = save(packGlb({ ...json, extensionsUsed: ["KHR_draco_mesh_compression"], extensionsRequired: ["KHR_draco_mesh_compression"] }, bin), "draco.glb");
    expect(await executeEditModel({ file: draco, output, height: 1 })).toMatchObject({ success: false, error: expect.stringContaining("Draco") });
    expect(await executeEditModel({ file: join(dir, "none.glb"), output, height: 1 })).toMatchObject({ success: false, failure: { code: "NOT_FOUND" } });
    expect(existsSync(output)).toBe(false);
  });
});

describe("executeEditModel with a turn", () => {
  /** Where the vertices of a GLB are drawn, at rest or at a time of its first clip. */
  async function drawn(bytes: Buffer, time?: number): Promise<number[][]> {
    const document = await (await glbIo()).readBinary(bytes);
    const clip = document.getRoot().listAnimations()[0];
    const points = drawnPositions(document, time === undefined ? undefined : { clip, time });
    return Array.from({ length: points.length / 3 }, (_, i) => [...points.subarray(i * 3, i * 3 + 3)]);
  }
  const same = (actual: number[][], expected: number[][]) => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((point, i) => closeTo(point, expected[i]));
  };
  /** A quarter turn written out by hand, so the test does not share the edit's own math. */
  const quarter = (points: number[][]) => points.map(([x, y, z]) => [z, y, -x]);
  const character = (change?: (json: ReturnType<typeof asymmetricCharacter>["json"]) => void) => {
    const { json, bin } = asymmetricCharacter();
    change?.(json);
    return packGlb(json, bin);
  };

  it.each([
    [90, [0, 1.8, -2]],
    [-90, [0, 1.8, 2]],
    [180, [-2, 1.8, 0]],
    [45, [Math.SQRT2, 1.8, -Math.SQRT2]],
    [0, [2, 1.8, 0]],
    [-720, [2, 1.8, 0]],
  ])("draws a nose on +X where %d degrees takes it", async (turn, nose) => {
    const result = await edit({ file: save(asymmetricModel()), turn });
    closeTo((await drawn(readFileSync(result.outputPath)))[NOSE], nose);
    expect(result.inspection.status).toBe("pass");
  });

  it("swaps width and depth, and places and scales the turned model", async () => {
    const result = await edit({ file: save(asymmetricModel()), turn: 90, height: 1, origin: "ground" });
    closeTo(result.before.size!, [3, 2, 1]);
    closeTo(result.after.size!, [0.5, 1, 1.5]);
    closeTo(result.inspection.model?.bounds?.min, [-0.25, 0, -0.75]);
    closeTo(result.inspection.model?.bounds?.max, [0.25, 1, 0.75]);
    const centered = await edit({ file: save(asymmetricModel()), turn: 90, origin: "center" });
    closeTo(centered.inspection.model?.bounds?.min, [-0.5, -1, -1.5]);
  });

  it("measures the turned vertices, not the turned corners of the old box", async () => {
    const result = await edit({ file: save(asymmetricModel()), turn: 45, origin: "ground" });
    const points = await drawn(readFileSync(result.outputPath));
    const range = (axis: number) => [Math.min(...points.map((point) => point[axis])), Math.max(...points.map((point) => point[axis]))];
    for (const axis of [0, 2]) {
      const [low, high] = range(axis);
      expect(low + high).toBeCloseTo(0, 5);
      expect(high - low).toBeCloseTo(result.after.size![axis], 5);
      // The old box's corners would span 4 / sqrt(2) m.
      expect(high - low).toBeLessThan(2.6);
    }
    expect(range(1)[0]).toBeCloseTo(0, 5);
  });

  it("turns a skinned model at rest and during its clip, keeping its skeleton and clip", async () => {
    const source = character();
    const file = save(source);
    const result = await edit({ file, turn: 90 });
    const output = readFileSync(result.outputPath);
    const [rest, moving] = [await drawn(source), await drawn(source, 1)];
    // The clip moves the box by half its way, and the nose by its own joint as well.
    closeTo(moving[0], [rest[0][0] + 0.5, rest[0][1] + 0.25, rest[0][2]]);
    expect(moving[NOSE][1] - rest[NOSE][1]).toBeGreaterThan(0.5);
    same(await drawn(output), quarter(rest));
    same(await drawn(output, 1), quarter(moving));
    same(await drawn(output, 1.7), quarter(await drawn(source, 1.7)));
    expect(result.inspection.model?.skins.items).toEqual([{ name: "rig", joints: 2 }]);
    expect(result.inspection.model?.animations.items).toEqual([{ name: "walking", durationSec: 2 }]);
    const before = await executeInspectModel({ file });
    expect(result.inspection.issues.map((issue) => issue.code)).toEqual(before.success ? before.inspection.issues.map((issue) => issue.code) : []);
  });

  it("is not fooled by a rotation on the skinned mesh's own node, which glTF ignores", async () => {
    const onMesh = character((json) => (json.nodes[0].rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2]));
    same(await drawn(onMesh), await drawn(character()));
    const result = await edit({ file: save(onMesh), turn: 90 });
    same(await drawn(readFileSync(result.outputPath)), quarter(await drawn(character())));
  });

  it.each([
    [
      "under an armature node",
      (json: ReturnType<typeof asymmetricCharacter>["json"]) => {
        json.nodes.push({ name: "armature", rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [0.5, 0.5, 0.5], children: [0, 1] });
        json.scenes = [{ nodes: [3] }];
      },
    ],
    [
      "with the skeleton under the skinned mesh",
      (json: ReturnType<typeof asymmetricCharacter>["json"]) => {
        json.nodes[0].children = [1];
        json.scenes = [{ nodes: [0] }];
      },
    ],
  ])("turns a skinned model %s", async (_name, change) => {
    const source = character(change);
    const output = readFileSync((await edit({ file: save(source), turn: 90 })).outputPath);
    same(await drawn(output), quarter(await drawn(source)));
    same(await drawn(output, 1), quarter(await drawn(source, 1)));
  });

  it("turns a vertex without weights with its first joint", async () => {
    const { json, bin } = asymmetricCharacter();
    const views = json.bufferViews as Array<{ byteOffset: number }>;
    bin.fill(0, views[3].byteOffset, views[3].byteOffset + 16);
    const source = packGlb(json, bin);
    const output = readFileSync((await edit({ file: save(source), turn: 90 })).outputPath);
    same(await drawn(output, 1), quarter(await drawn(source, 1)));
  });

  it("refuses a model whose skeleton would stay behind, writing nothing", async () => {
    const file = save(character((json) => (json.scenes = [{ nodes: [0] }])));
    const result = await executeEditModel({ file, turn: 90 });
    expect(result.success ? "" : result.error).toMatch(/would not be drawn turned by 90 degrees/);
    expect(readdirSync(dir)).toEqual(["in.glb"]);
  });

  it("combines with a triangle limit, a height and an origin", async () => {
    const result = await edit({ file: save(denseGrid(40)), maxTriangles: 400, turn: 90, height: 0.4, origin: "ground" });
    expect(result.after.triangles).toBeLessThanOrEqual(400);
    expect(result.after.size![1]).toBeCloseTo(0.4, 4);
    const points = await drawn(readFileSync(result.outputPath));
    expect(Math.min(...points.map((point) => point[1]))).toBeCloseTo(0, 4);
    expect(Math.min(...points.map((point) => point[0])) + Math.max(...points.map((point) => point[0]))).toBeCloseTo(0, 4);
  });
});
