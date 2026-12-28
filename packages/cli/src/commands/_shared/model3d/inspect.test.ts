import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { renderMockPng } from "../../../execution/mock-image.js";
import { packGlb, skinnedTetrahedron, tetrahedron } from "./glb-fixture.js";
import { MAX_MODEL_BYTES, executeInspectModel, modelSummaryLines, type ModelInspection } from "./inspect.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-model3d-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function inspect(bytes: Buffer, name = "model.glb"): Promise<ModelInspection> {
  const file = join(dir, name);
  writeFileSync(file, bytes);
  const result = await executeInspectModel({ file });
  if (!result.success) throw new Error(result.error);
  return result.inspection;
}
const codes = (inspection: ModelInspection, severity?: string) => inspection.issues.filter((i) => !severity || i.severity === severity).map((i) => i.code);

describe("executeInspectModel", () => {
  it("describes a sound model", async () => {
    const { json, bin } = tetrahedron();
    const result = await inspect(packGlb(json, bin));
    expect(result).toMatchObject({ kind: "review", mode: "model", status: "pass", score: 100, issues: [], nextActions: [] });
    expect(result.model).toMatchObject({ generator: "test", meshes: 1, triangles: 4, vertices: 4, materials: 1, bounds: { min: [0, 0, 0], max: [1, 2, 1], size: [1, 2, 1] } });
  });

  it("counts every instance and applies the parent transforms", async () => {
    const { json, bin } = tetrahedron();
    json.scenes = [{ nodes: [0] }];
    // A quarter turn about +Z takes the 2 m height to -X.
    json.nodes = [{ children: [1, 2], scale: [2, 2, 2] }, { mesh: 0 }, { mesh: 0, translation: [10, 0, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }];
    const { model } = await inspect(packGlb(json, bin));
    expect(model).toMatchObject({ meshes: 2, triangles: 8, vertices: 8 });
    [0, 0, 0].forEach((v, i) => expect(model!.bounds!.min[i]).toBeCloseTo(v, 5));
    [20, 4, 2].forEach((v, i) => expect(model!.bounds!.max[i]).toBeCloseTo(v, 5));
  });

  it("measures a skinned model by its skeleton and lists its clips", async () => {
    const result = await inspect(skinnedTetrahedron());
    expect(codes(result, "error")).toEqual([]);
    expect(codes(result)).not.toContain("MODEL_SCALE");
    [1, 2, 1].forEach((v, i) => expect(result.model!.bounds!.size[i]).toBeCloseTo(v, 5));
    expect(result.model).toMatchObject({ skins: { count: 1, items: [{ name: "rig", joints: 1 }] }, animations: { count: 1, items: [{ name: "walk", durationSec: 2 }] } });
    expect(modelSummaryLines(result.model!).join("\n")).toMatch(/Size: 1 m x 2 m x 1 m[^]*1 joints[^]*walk 2s/);
  });

  it("reads the size of an embedded texture", async () => {
    const { json, bin } = tetrahedron();
    const png = renderMockPng({ prompt: "texture", width: 64, height: 32 });
    json.bufferViews.push({ buffer: 0, byteOffset: bin.length, byteLength: png.length });
    json.buffers = [{ byteLength: bin.length + png.length }];
    const { model } = await inspect(packGlb({ ...json, images: [{ name: "skin", mimeType: "image/png", bufferView: 2 }], textures: [{ source: 0 }] }, Buffer.concat([bin, png])));
    expect(model!.textures).toEqual({ count: 1, items: [{ name: "skin", mimeType: "image/png", width: 64, height: 32 }] });
  });

  it("reports files outside the GLB as an error and gives the agent the fix", async () => {
    const { json, bin } = tetrahedron();
    const result = await inspect(packGlb({ ...json, images: [{ uri: "https://example.com/a.png" }, { uri: "../b.png" }], textures: [{ source: 0 }, { source: 1 }] }, bin));
    expect(result.status).toBe("fail");
    expect(codes(result, "error")).toContain("MODEL_EXTERNAL_FILES");
    expect(result.model!.externalUris).toEqual({ count: 2, items: ["https://example.com/a.png", "../b.png"] });
    expect(result.nextActions).toHaveLength(1);
    expect(result.nextActions[0]).toMatchObject({ kind: "agent", fixOwner: "host-agent", safeToAutoRun: false });
    expect(result.nextActions[0].agentPrompt).toContain("MODEL_EXTERNAL_FILES");
  });

  it("warns about a model in centimeters and fails an empty one", async () => {
    const { json, bin } = tetrahedron();
    const big = await inspect(packGlb({ ...json, nodes: [{ mesh: 0, scale: [100, 100, 100] }] }, bin));
    expect(big.status).toBe("warn");
    expect(codes(big, "warning")).toEqual(["MODEL_SCALE"]);
    expect(codes(await inspect(packGlb({ asset: { version: "2.0" } })), "error")).toEqual(["MODEL_EMPTY"]);
  });

  it("fails a model whose size overflows", async () => {
    const { json, bin } = tetrahedron();
    const result = await inspect(packGlb({ ...json, nodes: [{ children: [1], scale: [1e300, 1e300, 1e300] }, { mesh: 0, scale: [1e300, 1e300, 1e300] }] }, bin));
    expect(codes(result, "error")).toContain("MODEL_BOUNDS_INVALID");
  });

  it("finds an error behind more warnings than one validator pass reports", async () => {
    const { json, bin } = tetrahedron();
    // 300 unknown properties (a warning each) come before the broken material index of the last mesh.
    const extra = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`x${i}`, 1]));
    const last = { primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 9 }] };
    const result = await inspect(packGlb({ ...json, asset: { version: "2.0", ...extra }, meshes: [...json.meshes, last] }, bin));
    expect(codes(result, "error")).toEqual(["GLTF_UNRESOLVED_REFERENCE"]);
    expect(result.issues.find((i) => i.code === "GLTF_UNEXPECTED_PROPERTY")?.message).toMatch(/200 or more times/);
    expect(result.nextActions[0].sourceIssueCodes).toEqual(["GLTF_UNRESOLVED_REFERENCE"]);
  });

  it("reports a cut-off file, broken JSON and a node cycle instead of throwing", async () => {
    const { json, bin } = tetrahedron();
    const whole = packGlb(json, bin);
    for (const bytes of [whole.subarray(0, 60), whole.subarray(0, whole.length - 8), whole.subarray(0, 4)]) {
      expect((await inspect(bytes)).status).toBe("fail");
    }
    const broken = Buffer.from(whole);
    broken.write("}{", 20);
    expect(await inspect(broken)).toMatchObject({ status: "fail", model: null });
    const cycle = await inspect(packGlb({ ...json, nodes: [{ mesh: 0, children: [1] }, { children: [0] }] }, bin));
    expect(cycle).toMatchObject({ status: "fail", model: { meshes: 1 } });
  });

  it("refuses what is not a GLB", async () => {
    const refusal = async (file: string) => {
      const result = await executeInspectModel({ file });
      return result.success ? undefined : result.failure;
    };
    writeFileSync(join(dir, "scene.gltf"), "{}");
    expect(await refusal(join(dir, "scene.gltf"))).toMatchObject({ code: "USAGE_ERROR", suggestion: expect.stringContaining(".glb") });
    expect(await refusal(join(dir, "none.glb"))).toMatchObject({ code: "NOT_FOUND" });
    expect(await refusal(dir)).toMatchObject({ code: "NOT_FOUND" });
    writeFileSync(join(dir, "huge.glb"), "glTF");
    truncateSync(join(dir, "huge.glb"), MAX_MODEL_BYTES + 1);
    expect((await refusal(join(dir, "huge.glb")))?.error).toContain("the limit is 512 MB");
  });
});
