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
import { createFakeProviderNetwork, jsonResponse, type FakeProviderNetwork } from "../../../testing/fake-provider-network.js";
import { listJobRecords, readJobRecord, refreshJobRecord } from "../status-jobs.js";
import { executeGenerateModel, type GenerateModelOptions } from "./generate.js";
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
