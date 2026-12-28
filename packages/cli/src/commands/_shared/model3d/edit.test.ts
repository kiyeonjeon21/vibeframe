import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { executeEditModel, type EditModelOptions, type EditModelSuccess } from "./edit.js";
import { denseGrid, packGlb, skinnedTetrahedron, tetrahedron } from "./glb-fixture.js";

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
    ["another output type", { height: 1, output: "out.gltf" }, /must be a \.glb/],
  ])("refuses %s", async (_name, options, message) => {
    const result = await executeEditModel({ file: save(plain()), ...options });
    expect(result.success ? "" : result.error).toMatch(message);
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
