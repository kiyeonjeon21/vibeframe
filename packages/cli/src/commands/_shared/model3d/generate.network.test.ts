/**
 * `vibe generate model` and model.generate on the fake provider network:
 * only `fetch` is faked, so the real requests, files, takes and job records
 * are tested. A paid job is never sent twice, whatever interrupts it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { estimateOperation, prepareOperation } from "../../../execution/execute.js";
import { renderMockPng } from "../../../execution/mock-image.js";
import { openJobStore } from "../../../jobs/store.js";
import { createJobEngine } from "../../../runtime/engine.js";
import { findTake } from "../../../takes/query.js";
import { createFakeProviderNetwork, falUploads, jsonResponse, type FakeProviderNetwork } from "../../../testing/fake-provider-network.js";
import { listJobRecords, readJobRecord, refreshJobRecord } from "../status-jobs.js";
import { checkModelRequest, executeGenerateModel, type GenerateModelOptions } from "./generate.js";
import { packGlb, tetrahedron } from "./glb-fixture.js";

const HOST = "queue.fal.run";
const { json, bin } = tetrahedron();
const GLB = packGlb(json, bin);
const file = (name: string) => ({ url: `https://fake.media/${name}.glb`, content_type: "model/gltf-binary" });

let cwd: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "vibe-generate-model-"));
  writeFileSync(join(cwd, "robot.png"), renderMockPng({ prompt: "robot", width: 32, height: 32 }));
  // A project, so the job records and takes stay in it.
  writeFileSync(join(cwd, "STORYBOARD.md"), "# Test\n");
  process.env.FAL_API_KEY = "id:secret";
  delete process.env.VIBE_TAKES;
  net = createFakeProviderNetwork();
  net.on("GET", "fake.media", /\.glb$/, () => new Response(new Uint8Array(GLB), { headers: { "content-length": String(GLB.length) } }));
  net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse({ model_mesh: file("trellis") }));
  net.install();
});

afterEach(() => {
  net.uninstall();
  process.env = { ...savedEnv };
  rmSync(cwd, { recursive: true, force: true });
});

const submits = () => net.to(HOST).filter((r) => r.method === "POST");
const generate = (options: Partial<GenerateModelOptions> = {}) =>
  executeGenerateModel({ image: "robot.png", output: "robot.glb", cwd, take: { via: "cli", command: "generate model" }, ...options });
async function succeed(options: Partial<GenerateModelOptions> = {}) {
  const result = await generate(options);
  if (!result.success) throw new Error(result.error);
  return result;
}
const takeOf = async (id: string | undefined) => (await findTake(id!, { cwd }))!.take;

describe("generate model", () => {
  it("saves and inspects the model, and records the take and the job", async () => {
    const result = await succeed();
    expect(result).toMatchObject({ status: "completed", provider: "fal", model: "fal-ai/trellis", costUsd: 0.02, outputPath: join(cwd, "robot.glb"), clips: [], warnings: [] });
    expect(readFileSync(join(cwd, "robot.glb"))).toEqual(GLB);
    expect(result.inspection).toMatchObject({ status: "pass", model: { triangles: 4 } });
    expect(await takeOf(result.takeId)).toMatchObject({
      kind: "model",
      status: "completed",
      cost: { usd: 0.02, basis: "estimate" },
      inputs: [{ role: "image", path: "robot.png" }],
      outputs: [{ path: "robot.glb" }],
    });
    expect(await readJobRecord(result.jobId, cwd)).toMatchObject({ jobType: "generate-model", status: "completed", takeId: result.takeId });
  });

  it("saves the clips of a rigged model beside it", async () => {
    net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse({ rigged_character_glb: file("rigged"), basic_animations: { walking_glb: file("walk"), running_glb: file("run") } }));
    const result = await succeed({ model: "meshy", rig: true });
    expect(result.costUsd).toBe(1.4);
    expect(result.clips).toEqual([
      { name: "walking", path: join(cwd, "robot-walking.glb") },
      { name: "running", path: join(cwd, "robot-running.glb") },
    ]);
    expect((await takeOf(result.takeId)).outputs).toHaveLength(3);
  });

  it("returns a submitted job with --no-wait, and status collects it once it is done", async () => {
    const result = await succeed({ wait: false });
    expect(result).toMatchObject({ status: "running", warnings: [] });
    expect(result.outputPath).toBeUndefined();
    expect((await takeOf(result.takeId)).status).toBe("submitted");

    const refreshed = await refreshJobRecord((await readJobRecord(result.jobId, cwd))!);
    expect(refreshed).toMatchObject({ status: "completed", warnings: [] });
    expect(readFileSync(join(cwd, "robot.glb"))).toEqual(GLB);
    expect(await takeOf(result.takeId)).toMatchObject({ status: "completed", outputs: [{ path: "robot.glb" }], cost: { usd: 0.02 } });
    expect(submits()).toHaveLength(1);
  });

  it("keeps a job whose result cannot be read, so it is collected later and not paid for again", async () => {
    net.on("GET", "fake.media", /\.glb$/, () => new Response("gone", { status: 404 }));
    const result = await succeed();
    expect(result.status).toBe("running");
    expect(result.warnings.join()).toMatch(/was not collected.*Do not run the command again/);
    expect(await takeOf(result.takeId)).toMatchObject({ status: "submitted", cost: { usd: 0.02 } });

    net.on("GET", "fake.media", /\.glb$/, () => new Response(new Uint8Array(GLB)));
    expect((await refreshJobRecord((await readJobRecord(result.jobId, cwd))!)).status).toBe("completed");
    expect(existsSync(join(cwd, "robot.glb"))).toBe(true);
    expect(submits()).toHaveLength(1);
  });

  it("has recorded the job before it waits", async () => {
    let atSubmit = 0;
    net.on("GET", HOST, /\/status$/, async () => {
      atSubmit = (await listJobRecords(cwd)).filter((record) => record.status === "running").length;
      return jsonResponse({ status: "COMPLETED" });
    });
    await succeed();
    expect(atSubmit).toBe(1);
  });

  it("reports a failed job, which cost nothing", async () => {
    net.on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED", error: "blocked", error_type: "content_policy_violation" }));
    const result = await generate();
    expect(result).toMatchObject({ success: false, failure: { errorKind: "moderation" } });
    const [record] = await listJobRecords(cwd);
    expect(record.status).toBe("failed");
    expect(await takeOf(record.takeId)).toMatchObject({ status: "failed", cost: { usd: 0 } });
  });

  it("settles a job that failed after --no-wait at no cost", async () => {
    const result = await succeed({ wait: false });
    expect((await takeOf(result.takeId)).cost.usd).toBe(0.02);
    net.on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED", error: "blocked", error_type: "content_policy_violation" }));
    expect((await refreshJobRecord((await readJobRecord(result.jobId, cwd))!)).status).toBe("failed");
    expect(await takeOf(result.takeId)).toMatchObject({ status: "failed", cost: { usd: 0 } });
  });

  it("does not take the name of a clip that is there for a rigged model", async () => {
    writeFileSync(join(cwd, "model-walking.glb"), GLB);
    expect(await checkModelRequest({ image: "robot.png", cwd })).toMatchObject({ output: join(cwd, "model.glb") });
    expect(await checkModelRequest({ image: "robot.png", model: "meshy", rig: true, cwd })).toMatchObject({ output: join(cwd, "model-2.glb") });
  });

  it("does not repeat a submit that may have been accepted", async () => {
    net.on("POST", HOST, /.*/, () => {
      throw new TypeError("fetch failed");
    });
    expect(await generate()).toMatchObject({ success: false, failure: { errorKind: "unconfirmed", retryable: false } });
    expect(submits()).toHaveLength(1);
    expect(await listJobRecords(cwd)).toEqual([]);
  });

  it("refuses what cannot run before any request", async () => {
    writeFileSync(join(cwd, "notes.png"), "not an image");
    for (const options of [{ image: "missing.png" }, { image: "notes.png" }, { output: "robot.obj" }, { model: "nope" }, { rig: true }]) {
      expect((await generate(options)).success).toBe(false);
    }
    expect(net.requests).toEqual([]);
  });
});

describe("generate model from several views, and in detail", () => {
  const TRIPO = "/tripo3d/h3.5/image-to-3d";
  const MULTIVIEW = "/tripo3d/h3.5/multiview-to-3d";
  const QUALITY = { geometry_quality: "detailed", texture_quality: "detailed" };
  const bytesOf = (name: string) => readFileSync(join(cwd, name));

  beforeEach(() => {
    for (const side of ["back", "left", "right"]) writeFileSync(join(cwd, `${side}.png`), renderMockPng({ prompt: side, width: 32, height: 32 }));
    net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse({ model_urls: { glb: file("tripo") } }));
  });

  it.each([
    [["back"], ["robot", "back"]],
    [["right", "back"], ["robot", "back", "right"]],
    [["right", "back", "left"], ["robot", "left", "back", "right"]],
  ])("uploads every view once and sends %j as %j", async (sides, order) => {
    const result = await succeed(Object.fromEntries(sides.map((side) => [side, `${side}.png`])));
    expect(result).toMatchObject({ status: "completed", model: MULTIVIEW.slice(1), costUsd: 0.4, warnings: [] });
    const uploads = await falUploads(net);
    expect(uploads.map((upload) => upload.bytes)).toEqual(order.map((name) => bytesOf(`${name}.png`)));
    expect(submits().map(({ path, body }) => ({ path, body }))).toEqual([{ path: MULTIVIEW, body: { image_urls: uploads.map((upload) => upload.url) } }]);
    expect(bytesOf("robot.glb")).toEqual(GLB);

    const take = await takeOf(result.takeId);
    expect(take).toMatchObject({ status: "completed", cost: { usd: 0.4 }, params: { views: order.slice(1) } });
    expect(take.inputs.map(({ role, path }) => [role, path])).toEqual(order.map((name) => [name === "robot" ? "image" : `${name}-image`, `${name}.png`]));
    expect(await readJobRecord(result.jobId, cwd)).toMatchObject({ status: "completed", takeId: result.takeId });
  });

  it("asks for detail on both endpoints, and records what it costs", async () => {
    for (const [options, path] of [[{}, TRIPO], [{ back: "back.png" }, MULTIVIEW]] as const) {
      net.requests.length = 0;
      const result = await succeed({ detail: true, ...options });
      expect(submits()).toMatchObject([{ path, body: QUALITY }]);
      expect(result.costUsd).toBe(0.65);
      expect(await takeOf(result.takeId)).toMatchObject({ cost: { usd: 0.65 }, params: { detail: true } });
    }
  });

  it("collects a multiview job later without a second submit", async () => {
    const result = await succeed({ back: "back.png", wait: false });
    expect(result.status).toBe("running");
    expect((await refreshJobRecord((await readJobRecord(result.jobId, cwd))!)).status).toBe("completed");
    expect(bytesOf("robot.glb")).toEqual(GLB);
    expect(await takeOf(result.takeId)).toMatchObject({ status: "completed", cost: { usd: 0.4 } });
    expect(submits()).toHaveLength(1);
  });

  it("does not repeat a multiview submit that may have been accepted", async () => {
    net.on("POST", HOST, /.*/, () => {
      throw new TypeError("fetch failed");
    });
    expect(await generate({ back: "back.png" })).toMatchObject({ success: false, failure: { errorKind: "unconfirmed" } });
    expect(submits()).toHaveLength(1);
  });

  it("is checked and priced without a key", async () => {
    delete process.env.FAL_API_KEY;
    const check = (options: Partial<GenerateModelOptions>) => checkModelRequest({ image: "robot.png", cwd, ...options });
    expect(await check({ back: "back.png", left: "https://example.com/left.png" })).toMatchObject({
      success: true,
      costUsd: 0.4,
      spec: { id: MULTIVIEW.slice(1) },
      views: { back: join(cwd, "back.png"), left: "https://example.com/left.png" },
    });
    expect(await check({ detail: true })).toMatchObject({ success: true, costUsd: 0.65, spec: { id: TRIPO.slice(1) } });
    expect(await check({ detail: true, right: "right.png" })).toMatchObject({ success: true, costUsd: 0.65, spec: { id: MULTIVIEW.slice(1) } });
  });

  it("refuses views and detail that cannot be used before any request", async () => {
    writeFileSync(join(cwd, "notes.png"), "not an image");
    for (const model of ["trellis", "meshy"]) {
      for (const options of [{ back: "back.png" }, { detail: true }]) {
        expect(await generate({ model, ...options })).toMatchObject({ success: false, error: expect.stringContaining("`--model tripo`"), failure: { code: "USAGE_ERROR" } });
      }
    }
    for (const side of ["back", "left", "right"]) {
      expect(await generate({ [side]: "missing.png" })).toMatchObject({ success: false, error: expect.stringContaining("missing.png") });
      expect(await generate({ [side]: "notes.png" })).toMatchObject({ success: false, error: expect.stringContaining("notes.png is not an image"), failure: { code: "USAGE_ERROR" } });
    }
    expect(net.requests).toEqual([]);
  });
});

describe("model.generate", () => {
  const params = { image: "robot.png", output: "robot.glb", model: "meshy", rig: true };

  it("is priced from the catalog without a key, and refused without one", async () => {
    delete process.env.FAL_API_KEY;
    process.env.VIBE_NO_DOTENV = "1";
    process.env.HOME = cwd;
    expect(await estimateOperation({ operation: "model.generate", params }, { cwd, via: "cli" })).toMatchObject({ ok: true, estimate: { estimate: { usd: "1.40", basis: "catalog" } } });
    expect(await prepareOperation({ operation: "model.generate", params }, { cwd, via: "cli" })).toMatchObject({ ok: false, failure: { code: "API_KEY_MISSING" } });
  });

  it("refuses a rig the model does not have, and a rig that is not a boolean", async () => {
    for (const bad of [{ image: "robot.png", rig: true }, { ...params, rig: "yes" }]) {
      expect(await prepareOperation({ operation: "model.generate", params: bad }, { cwd, via: "cli" })).toMatchObject({ ok: false, failure: { code: "USAGE_ERROR" } });
    }
  });

  it("survives a restart without a second submit, and keeps every file", async () => {
    const stateDir = join(cwd, "state");
    mkdirSync(stateDir);
    net.on("GET", HOST, /\/status$/, () => jsonResponse({ status: "IN_PROGRESS" }));
    const options = { stateDir, concurrency: 1, pollIntervalMs: 1000 };
    let store = openJobStore(stateDir);
    let engine = createJobEngine({ store, ...options });
    const submitted = await engine.submit({ operation: "model.generate", params, cwd, via: "cli" });
    if (!submitted.ok) throw new Error(submitted.failure.error);
    await engine.idle();
    expect(store.getJob(submitted.job.id)?.state).toBe("waiting_external");
    engine.halt();
    store.close();

    net.on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED" }));
    net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse({ rigged_character_glb: file("rigged"), basic_animations: { walking_glb: file("walk"), running_glb: file("run") } }));
    store = openJobStore(stateDir);
    engine = createJobEngine({ store, ...options });
    await engine.recover();
    for (let i = 0; i < 3; i++) {
      await engine.tick();
      await engine.idle();
    }
    const job = store.getJob(submitted.job.id)!;
    expect(job).toMatchObject({ state: "completed" });
    expect(job.receipt).toMatchObject({ status: "completed", provider: "fal", model: "meshy/v7.5/image-to-3d", inputs: [{ mimeType: "image/png" }] });
    expect(job.receipt!.outputs.map((output) => output.mimeType)).toEqual(["model/gltf-binary", "model/gltf-binary", "model/gltf-binary"]);
    expect(readFileSync(join(cwd, "robot.glb"))).toEqual(GLB);
    expect(submits()).toHaveLength(1);
    engine.halt();
    store.close();
  });
});
