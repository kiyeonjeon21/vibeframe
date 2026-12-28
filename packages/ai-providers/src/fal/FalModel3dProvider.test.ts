import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listModels } from "../catalog/catalog.js";
import { createModel3dGenerator, model3dCostUsd, resolveModel3d } from "../model3d/index.js";
import { FakeProviderNetwork, jsonResponse } from "../testing/fake-provider-network.js";

const HOST = "queue.fal.run";
const IMAGE = "https://example.com/robot.png";
const glb = (name: string) => ({ url: `https://fake.media/${name}.glb`, content_type: "model/gltf-binary" });

describe("3D models on fal", () => {
  let net: FakeProviderNetwork;
  const generator = createModel3dGenerator("fal", "id:secret");
  beforeEach(() => {
    net = new FakeProviderNetwork();
    net.on("POST", HOST, /.*/, () => jsonResponse({ request_id: "r1" })).on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED" }));
    net.install();
  });
  afterEach(() => net.uninstall());

  /** Submit a request, answer it with `output`, and return what was sent and what came back. */
  async function run(model: string | undefined, output: unknown, rig?: boolean) {
    net.on("GET", HOST, /\/r1$/, () => jsonResponse(output));
    const job = await generator.submitModel({ image: IMAGE, model, rig });
    const sent = net.requests.find((r) => r.method === "POST")!;
    return { job, sent, state: await generator.getModelJob(job) };
  }

  it("knows how to run every fal model in the catalog", async () => {
    for (const { id } of listModels({ provider: "fal", kind: "model" })) {
      await expect(generator.submitModel({ image: IMAGE, model: id })).resolves.toMatchObject({ provider: "fal", id: "r1", model: id });
    }
  });

  it("runs TRELLIS by default", async () => {
    const { job, sent, state } = await run(undefined, { model_mesh: glb("trellis") });
    expect(job).toMatchObject({ provider: "fal", id: "r1", model: "fal-ai/trellis" });
    expect(sent).toMatchObject({ path: "/fal-ai/trellis", body: { image_url: IMAGE } });
    expect(state).toEqual({ status: "completed", files: [{ name: "model", url: "https://fake.media/trellis.glb" }] });
  });

  it("takes Tripo's GLB, not the FBX it may return as the main file", async () => {
    const fbx = { url: "https://fake.media/out.fbx" };
    expect((await run("tripo", { model_mesh: fbx, model_urls: { fbx, pbr_model: glb("pbr") } })).state.files).toEqual([{ name: "model", url: "https://fake.media/pbr.glb" }]);
    expect((await run("tripo", { model_mesh: glb("mesh"), model_urls: null })).state.files).toEqual([{ name: "model", url: "https://fake.media/mesh.glb" }]);
  });

  it("asks Meshy for a rig only when asked, and returns the rigged model with its clips", async () => {
    const plain = await run("meshy", { model_glb: glb("plain") });
    expect(plain.sent.body).toEqual({ image_url: IMAGE, target_formats: ["glb"] });
    expect(plain.state.files).toEqual([{ name: "model", url: "https://fake.media/plain.glb" }]);

    net.requests.length = 0;
    const rigged = await run("meshy", { model_glb: glb("plain"), rigged_character_glb: glb("rigged"), basic_animations: { walking_glb: glb("walk"), running_glb: glb("run") } }, true);
    expect(rigged.sent.body).toMatchObject({ enable_rigging: true, should_remesh: true });
    expect(rigged.state.files).toEqual([
      { name: "model", url: "https://fake.media/rigged.glb" },
      { name: "walking", url: "https://fake.media/walk.glb" },
      { name: "running", url: "https://fake.media/run.glb" },
    ]);
  });

  it("fails a finished job that has no model", async () => {
    const { state } = await run(undefined, { timings: {} });
    expect(state).toMatchObject({ status: "failed", error: { kind: "provider", provider: "fal" } });
  });

  it("refuses an unknown model, and a rig the model does not have, before any request", async () => {
    await expect(generator.submitModel({ image: IMAGE, model: "nope" })).rejects.toMatchObject({ kind: "invalid-request" });
    await expect(generator.submitModel({ image: IMAGE, rig: true })).rejects.toMatchObject({ kind: "unsupported" });
    expect(net.requests).toEqual([]);
  });

  it("prices a generation from the catalog, with its options", () => {
    const cost = (model?: string, rig?: boolean) => model3dCostUsd(resolveModel3d("fal", { model, rig }), { rig });
    expect([cost(), cost("tripo"), cost("meshy"), cost("meshy", true)]).toEqual([0.02, 0.4, 1.2, 1.4]);
  });
});
