/** model.inspect through the contract, on a machine without FFmpeg. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../commands/_shared/ffmpeg-gate.js", async (original) => ({ ...(await original<object>()), ffmpegToolsAvailable: () => false }));

import { packGlb, tetrahedron } from "../commands/_shared/model3d/glb-fixture.js";
import { inspectModelTool } from "../tools/manifest/inspect.js";
import { detectMime, mediaTypeOf } from "./artifacts.js";
import { executeOperation } from "./execute.js";
import { renderMockPng } from "./mock-image.js";

let cwd: string;
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "vibe-model-op-"));
  const { json, bin } = tetrahedron();
  writeFileSync(join(cwd, "model.glb"), packGlb(json, bin));
  writeFileSync(join(cwd, "broken.glb"), packGlb({ asset: { version: "2.0" } }));
  writeFileSync(join(cwd, "still.png"), renderMockPng({ prompt: "x", width: 16, height: 16 }));
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const run = (operation: string, input: string) => executeOperation({ operation, params: { input } }, { cwd, via: "cli" });

describe("model.inspect", () => {
  it("recognizes a GLB by its bytes", () => {
    expect(detectMime(Buffer.from("glTF\x02\0\0\0", "latin1"))).toBe("model/gltf-binary");
    expect(mediaTypeOf("model/gltf-binary")).toBe("model");
  });

  it("gives a free receipt with the report, without FFmpeg", async () => {
    const result = await run("model.inspect", "model.glb");
    expect(result).toMatchObject({
      ok: true,
      receipt: {
        status: "completed",
        inputs: [{ mediaType: "model", mimeType: "model/gltf-binary" }],
        outputs: [],
        cost: { usd: 0 },
        result: { status: "pass", model: { triangles: 4 } },
      },
    });
    expect(await run("media.inspect", "still.png")).toMatchObject({ ok: false, failure: { error: "FFmpeg not found" } });
  });

  it("completes on a model with errors, and refuses another type of file", async () => {
    expect(await run("model.inspect", "broken.glb")).toMatchObject({ ok: true, receipt: { status: "completed", result: { status: "fail" } } });
    const refused = await run("model.inspect", "still.png");
    expect(refused.ok ? "" : refused.failure.error).toContain("image/png");
  });

  it("is an MCP tool that reports a missing file as such", async () => {
    const ctx = { workingDirectory: cwd } as Parameters<typeof inspectModelTool.execute>[1];
    expect(await inspectModelTool.execute({ file: "model.glb" }, ctx)).toMatchObject({ success: true, data: { status: "pass" } });
    expect(await inspectModelTool.execute({ file: "broken.glb" }, ctx)).toMatchObject({ success: false, data: { status: "fail" } });
    expect(await inspectModelTool.execute({ file: "none.glb" }, ctx)).toMatchObject({ success: false, failure: { code: "NOT_FOUND" } });
  });
});
