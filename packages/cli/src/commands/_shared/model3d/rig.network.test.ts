/**
 * `vibe generate rig` and model.rig on the fake provider network: only `fetch` is faked,
 * so the real requests, files, takes and job records are tested. A paid job
 * is never sent twice, and a model that cannot be rigged is never sent.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { estimateOperation, executeOperation, prepareOperation } from "../../../execution/execute.js";
import { findTake } from "../../../takes/query.js";
import { createFakeProviderNetwork, falRigResult, falUploads, jsonResponse, type FakeProviderNetwork } from "../../../testing/fake-provider-network.js";
import { runModelJobAcrossRestart } from "../../../testing/model-job-restart.js";
import { prepareStage } from "../stage/stage.js";
import { listJobRecords, readJobRecord, refreshJobRecord } from "../status-jobs.js";
import { asymmetricCharacter, packGlb, skinnedTetrahedron, tetrahedron } from "./glb-fixture.js";
import { executeInspectModel } from "./inspect.js";
import { checkRigRequest, executeGenerateRig, type GenerateRigOptions } from "./rig.js";

const HOST = "queue.fal.run";
const clip = (name: string) => {
  const { json, bin } = asymmetricCharacter(name);
  return packGlb(json, bin);
};
/** What the fake provider serves for each file of the result. */
const FILES: Record<string, Buffer> = { rigged: skinnedTetrahedron(), walk: clip("Armature|walking_man"), run: clip("Armature|running") };

/** A character `height` meters high, without a skeleton. */
function character(height: number): Buffer {
  const { json, bin } = tetrahedron();
  // The tetrahedron is 2 m high.
  json.nodes = [{ mesh: 0, scale: [height / 2, height / 2, height / 2] }];
  return packGlb(json, bin);
}

let cwd: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "vibe-generate-rig-"));
  writeFileSync(join(cwd, "hero.glb"), character(1.7));
  // A project, so the job records and takes stay in it.
  writeFileSync(join(cwd, "STORYBOARD.md"), "# Test\n");
  process.env.FAL_API_KEY = "id:secret";
  process.env.VIBE_NO_DOTENV = "1";
  delete process.env.VIBE_TAKES;
  net = createFakeProviderNetwork();
  net.on("GET", "fake.media", /\.glb$/, (req) => new Response(new Uint8Array(FILES[req.path.slice(1, -4)])));
  net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse(falRigResult()));
  net.install();
});

afterEach(() => {
  net.uninstall();
  process.env = { ...savedEnv };
  rmSync(cwd, { recursive: true, force: true });
});

const submits = () => net.to(HOST).filter((r) => r.method === "POST");
const rig = (options: Partial<GenerateRigOptions> = {}) =>
  executeGenerateRig({ model: "hero.glb", output: "rigged.glb", cwd, take: { via: "cli", command: "generate rig" }, ...options });
async function succeed(options: Partial<GenerateRigOptions> = {}) {
  const result = await rig(options);
  if (!result.success) throw new Error(result.error);
  return result;
}
const check = (options: Partial<GenerateRigOptions> = {}) => checkRigRequest({ model: "hero.glb", cwd, ...options });
const takeOf = async (id: string | undefined) => (await findTake(id!, { cwd }))!.take;
const expectSaved = () => {
  expect(readFileSync(join(cwd, "rigged.glb"))).toEqual(FILES.rigged);
  expect(readFileSync(join(cwd, "rigged-walking.glb"))).toEqual(FILES.walk);
  expect(readFileSync(join(cwd, "rigged-running.glb"))).toEqual(FILES.run);
};
const OUTPUTS = [{ path: "rigged.glb" }, { path: "rigged-walking.glb" }, { path: "rigged-running.glb" }];

describe("generate rig", () => {
  it("sends the model once and saves the rigged model with its clips", async () => {
    const result = await succeed();
    const [upload, ...more] = await falUploads(net);
    expect(more).toEqual([]);
    expect(upload).toMatchObject({ type: "model/gltf-binary", bytes: readFileSync(join(cwd, "hero.glb")) });
    expect(submits().map(({ path, body }) => ({ path, body }))).toEqual([
      { path: "/fal-ai/meshy/rigging", body: { model_url: upload.url, height_meters: 1.7, include_fingers: false } },
    ]);

    expectSaved();
    expect(result).toMatchObject({
      status: "completed",
      model: "fal-ai/meshy/rigging",
      costUsd: 0.2,
      outputPath: join(cwd, "rigged.glb"),
      clips: [
        { name: "walking", path: join(cwd, "rigged-walking.glb") },
        { name: "running", path: join(cwd, "rigged-running.glb") },
      ],
      inspection: { model: { skins: { count: 1 } } },
      warnings: [],
    });
    expect(await takeOf(result.takeId)).toMatchObject({
      kind: "model",
      status: "completed",
      cost: { usd: 0.2, basis: "estimate" },
      params: { height: 1.7, fingers: false },
      inputs: [{ role: "source", path: "hero.glb", sha256: expect.any(String) }],
      outputs: OUTPUTS,
    });
    expect(await readJobRecord(result.jobId, cwd)).toMatchObject({ status: "completed", takeId: result.takeId });
  });

  it("sends the height and the fingers that were asked for", async () => {
    await succeed({ height: 1.2, fingers: true });
    expect(submits()[0].body).toMatchObject({ height_meters: 1.2, include_fingers: true });
  });

  it("has recorded the job before it waits", async () => {
    let atPoll = 0;
    net.on("GET", HOST, /\/status$/, async () => {
      atPoll = (await listJobRecords(cwd)).filter((record) => record.status === "running").length;
      return jsonResponse({ status: "COMPLETED" });
    });
    await succeed();
    expect(atPoll).toBe(1);
  });

  it("returns a submitted job with --no-wait, and status collects its three files", async () => {
    const result = await succeed({ wait: false });
    expect(result.status).toBe("running");
    expect(existsSync(join(cwd, "rigged.glb"))).toBe(false);
    expect((await takeOf(result.takeId)).status).toBe("submitted");

    expect(await refreshJobRecord((await readJobRecord(result.jobId, cwd))!)).toMatchObject({ status: "completed", warnings: [] });
    expectSaved();
    expect(await takeOf(result.takeId)).toMatchObject({ status: "completed", outputs: OUTPUTS, cost: { usd: 0.2 } });
    expect(submits()).toHaveLength(1);
  });

  it("reports a model the provider cannot rig, which cost nothing", async () => {
    net.on("GET", HOST, /\/requests\/[^/]+$/, () => jsonResponse({ detail: [{ msg: "Pose estimation failed", type: "value_error" }] }, 422));
    expect(await rig()).toMatchObject({ success: false, error: expect.stringContaining("Pose estimation failed") });
    const [record] = await listJobRecords(cwd);
    expect(record.status).toBe("failed");
    expect(await takeOf(record.takeId)).toMatchObject({ status: "failed", cost: { usd: 0 } });

    const later = await succeed({ wait: false });
    expect((await refreshJobRecord((await readJobRecord(later.jobId, cwd))!)).status).toBe("failed");
    expect(await takeOf(later.takeId)).toMatchObject({ status: "failed", cost: { usd: 0 } });
  });

  it("does not repeat a submit that may have been accepted", async () => {
    net.on("POST", HOST, /.*/, () => {
      throw new TypeError("fetch failed");
    });
    expect(await rig()).toMatchObject({ success: false, failure: { errorKind: "unconfirmed", retryable: false } });
    expect(submits()).toHaveLength(1);
    expect(await listJobRecords(cwd)).toEqual([]);
  });

  it("saves clips a stage can play by the name the inspection reports", async () => {
    const [walking] = (await succeed()).clips;
    const inspected = await executeInspectModel({ file: walking.path });
    const name = inspected.success ? inspected.inspection.model?.animations.items[0].name : undefined;
    expect(name).toBe("Armature|walking_man");

    const stage = (clipName: string) => {
      const file = join(cwd, "stage.json");
      writeFileSync(file, JSON.stringify({ version: "0", duration: 2, models: [{ src: "rigged-walking.glb", clip: { name: clipName } }], camera: [{ time: 0, position: [0, 1, 5], target: [0, 1, 0] }] }));
      return prepareStage(file, cwd);
    };
    expect(await stage(name!)).toMatchObject({ success: true, warnings: [], stage: { models: [{ clip: { name } }] } });
    expect(await stage("walking")).toMatchObject({ success: false });
  });
});

describe("generate rig check", () => {
  it("prices a request without a key, and names its output after the source", async () => {
    delete process.env.FAL_API_KEY;
    expect(await check()).toMatchObject({ success: true, costUsd: 0.2, height: 1.7, source: join(cwd, "hero.glb"), output: join(cwd, "hero-rigged.glb") });
    writeFileSync(join(cwd, "hero-rigged-running.glb"), "taken");
    expect(await check()).toMatchObject({ output: join(cwd, "hero-rigged-2.glb") });
    mkdirSync(join(cwd, "models"));
    writeFileSync(join(cwd, "models", "a.glb"), character(1));
    expect(await check({ model: "models/a.glb" })).toMatchObject({ output: join(cwd, "models", "a-rigged.glb") });
    expect(net.requests).toEqual([]);
  });

  it("takes the model's own height from 0.5 to 3 m, and needs one given outside that", async () => {
    for (const height of [0.5, 1.7, 3]) {
      writeFileSync(join(cwd, "sized.glb"), character(height));
      expect(await check({ model: "sized.glb" })).toMatchObject({ success: true, height });
    }
    for (const height of [0.49, 3.01, 10]) {
      writeFileSync(join(cwd, "sized.glb"), character(height));
      expect(await rig({ model: "sized.glb" })).toMatchObject({
        success: false,
        error: expect.stringContaining(`${height} m high, outside the 0.5 to 3 m`),
        failure: { code: "USAGE_ERROR", suggestion: expect.stringContaining("--height") },
      });
      expect(await check({ model: "sized.glb", height: 1.8 })).toMatchObject({ success: true, height: 1.8 });
    }
    expect(net.requests).toEqual([]);
  });

  it("refuses what cannot be rigged before any request", async () => {
    const { json, bin } = tetrahedron();
    const flat = { ...json, nodes: [{ mesh: 0, scale: [1, 0, 1] }] };
    writeFileSync(join(cwd, "picture.glb"), Buffer.from("\x89PNG\r\n\x1a\n", "latin1"));
    writeFileSync(join(cwd, "broken.glb"), packGlb({ ...json, scenes: [{ nodes: [7] }] }, bin));
    writeFileSync(join(cwd, "skinned.glb"), skinnedTetrahedron());
    writeFileSync(join(cwd, "flat.glb"), packGlb(flat, bin));
    writeFileSync(join(cwd, "own-walking.glb"), character(1.7));
    const cases: Array<[Partial<GenerateRigOptions>, RegExp]> = [
      [{ model: "missing.glb" }, /missing\.glb/],
      [{ model: "picture.glb" }, /is not a GLB file/],
      [{ model: "broken.glb" }, /is broken and cannot be rigged\. (GLTF|MODEL)_\w+: /],
      [{ model: "skinned.glb" }, /already has a skeleton/],
      [{ model: "flat.glb", height: 1.7 }, /has no height/],
      [{ output: "rigged.fbx" }, /must be a \.glb file/],
      [{ output: "hero.glb" }, /would overwrite the model/],
      [{ model: "own-walking.glb", output: "own.glb" }, /would overwrite the model/],
      [{ height: 0 }, /above 0/],
      [{ height: Number.NaN }, /above 0/],
    ];
    for (const [options, reason] of cases) {
      expect(await rig(options), JSON.stringify(options)).toMatchObject({ success: false, error: expect.stringMatching(reason) });
    }
    expect(net.requests).toEqual([]);
    expect(await listJobRecords(cwd)).toEqual([]);
  });
});

describe("model.rig", () => {
  const params = { input: "hero.glb", output: "rigged.glb" };
  const prepare = (asked: Record<string, unknown>, via: "cli" | "mcp" = "cli") => prepareOperation({ operation: "model.rig", params: asked }, { cwd, via });

  it("is priced from the catalog without a key, and refused without one", async () => {
    delete process.env.FAL_API_KEY;
    process.env.HOME = cwd;
    expect(await estimateOperation({ operation: "model.rig", params }, { cwd, via: "cli" })).toMatchObject({
      ok: true,
      estimate: { provider: "fal", model: "fal-ai/meshy/rigging", executionMode: "async", estimate: { usd: "0.20", basis: "catalog" } },
    });
    expect(await prepare(params)).toMatchObject({ ok: false, failure: { code: "API_KEY_MISSING" } });
    expect(net.requests).toEqual([]);
  });

  it("runs only as a job", async () => {
    expect(await executeOperation({ operation: "model.rig", params }, { cwd, via: "cli" })).toMatchObject({ ok: false });
    expect(net.requests).toEqual([]);
  });

  it("refuses what cannot be rigged before any request", async () => {
    writeFileSync(join(cwd, "skinned.glb"), skinnedTetrahedron());
    writeFileSync(join(cwd, "tall.glb"), character(10));
    writeFileSync(join(cwd, "picture.glb"), Buffer.from("\x89PNG\r\n\x1a\n", "latin1"));
    writeFileSync(join(cwd, "taken.glb"), "taken");
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ input: "missing.glb" }, /missing\.glb/],
      [{ input: "picture.glb" }, /is not a GLB file/],
      [{ input: "skinned.glb" }, /already has a skeleton/],
      [{ input: "tall.glb" }, /outside the 0\.5 to 3 m/],
      [{ input: "hero.glb", height: 0 }, /at least/],
      [{ input: "hero.glb", fingers: "yes" }, /must be a boolean/],
      [{ input: "hero.glb", model: "nope" }, /Unknown rigging model/],
      [{ input: "hero.glb", output: "rigged.fbx" }, /writes \.glb/],
      [{ input: "hero.glb", output: "taken.glb" }, /will not overwrite/],
    ];
    for (const [asked, reason] of cases) {
      expect(await prepare(asked), JSON.stringify(asked)).toMatchObject({ ok: false, failure: { error: expect.stringMatching(reason) } });
    }
    expect(await prepare({ input: "../hero.glb" }, "mcp")).toMatchObject({ ok: false, failure: { error: expect.stringContaining("outside the workspace") } });
    expect(await prepare({ input: "tall.glb", height: 1.8 })).toMatchObject({ ok: true, mode: "async" });
    expect(net.requests).toEqual([]);
  });

  it("survives a restart without a second submit, and keeps every file", async () => {
    const { job, reservedAtSubmit } = await runModelJobAcrossRestart(net, cwd, "model.rig", { ...params, fingers: true }, falRigResult());
    expect(reservedAtSubmit).toEqual({ usd: "0.20", state: "reserved" });
    expect(job).toMatchObject({ state: "completed", receipt: { status: "completed", provider: "fal", model: "fal-ai/meshy/rigging", inputs: [{ mimeType: "model/gltf-binary" }] } });
    expect(job.receipt!.outputs.map((output) => readFileSync(output.path))).toEqual([FILES.rigged, FILES.walk, FILES.run]);
    expect(readFileSync(join(cwd, "rigged.glb"))).toEqual(FILES.rigged);
    expect(submits()).toMatchObject([{ path: "/fal-ai/meshy/rigging", body: { height_meters: 1.7, include_fingers: true } }]);
    expect(await takeOf(job.receipt!.takeId)).toMatchObject({ cost: { usd: 0.2 }, inputs: [{ role: "source", path: "hero.glb" }] });
  });
});
