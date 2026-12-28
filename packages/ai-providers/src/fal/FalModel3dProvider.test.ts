import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listModels } from "../catalog/catalog.js";
import { createModel3dGenerator, listModel3dChoices, model3dCostUsd, resolveModel3d, type Model3dRequest, type Model3dSelection } from "../model3d/index.js";
import { FakeProviderNetwork, jsonResponse } from "../testing/fake-provider-network.js";

const HOST = "queue.fal.run";
const IMAGE = "https://example.com/robot.png";
const TRIPO = "tripo3d/h3.5/image-to-3d";
const MULTIVIEW = "tripo3d/h3.5/multiview-to-3d";
const RIGGING = "fal-ai/meshy/rigging";
const dataUri = (type: string, text: string) => `data:${type};base64,${Buffer.from(text).toString("base64")}`;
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
    for (const { id, viewsOf } of listModels({ provider: "fal", kind: "model" })) {
      const views = viewsOf ? { back: IMAGE } : undefined;
      await expect(generator.submitModel({ image: IMAGE, views, model: id })).resolves.toMatchObject({ provider: "fal", id: "r1", model: id });
    }
    for (const { id } of listModels({ provider: "fal", kind: "rig" })) {
      await expect(generator.submitModel({ rigModel: { model: "https://example.com/a.glb", heightMeters: 1.7 }, model: id })).resolves.toMatchObject({ provider: "fal", id: "r1", model: id });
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

  /** What a request sends to the queue. */
  async function submitted(request: Model3dRequest) {
    net.requests.length = 0;
    const job = await generator.submitModel(request);
    const [sent, ...more] = net.to(HOST);
    expect(more).toEqual([]);
    return { job, path: sent.path, body: sent.body };
  }

  /** fal storage that gives each upload a URL naming its place in the order; returns the bodies it received. */
  function fakeStorage() {
    const uploads: Array<Promise<string>> = [];
    let initiated = 0;
    net
      .on("POST", "rest.fal.ai", /initiate$/, () => jsonResponse({ upload_url: "https://fake.media/target", file_url: `https://fal.storage/${++initiated}` }))
      .on("PUT", "fake.media", /target$/, (req) => {
        uploads.push((req.body as Blob).text());
        return new Response(null, { status: 200 });
      });
    return () => Promise.all(uploads);
  }

  it("sends several views to Tripo's multiview endpoint as front, left, back, right, without gaps", async () => {
    const [left, back, right] = ["left", "back", "right"].map((side) => `https://example.com/${side}.png`);
    const cases: Array<[Model3dRequest["views"], string[]]> = [
      [{ back }, [IMAGE, back]],
      [{ right, back }, [IMAGE, back, right]],
      [{ right, back, left }, [IMAGE, left, back, right]],
    ];
    for (const [views, image_urls] of cases) {
      for (const model of [undefined, "tripo", TRIPO, MULTIVIEW]) {
        expect(await submitted({ image: IMAGE, views, model })).toMatchObject({ path: `/${MULTIVIEW}`, body: { image_urls }, job: { model: MULTIVIEW } });
      }
    }
    expect((await submitted({ image: IMAGE, views: { back } })).body).toEqual({ image_urls: [IMAGE, back] });
    expect(await submitted({ image: IMAGE, views: { back: undefined }, model: MULTIVIEW })).toMatchObject({ path: `/${TRIPO}`, body: { image_url: IMAGE } });
  });

  it("uploads every local view once, in order", async () => {
    const uploads = fakeStorage();
    const png = (side: string) => dataUri("image/png", side);
    const { body } = await submitted({ image: png("front"), views: { left: png("left"), back: png("back"), right: png("right") } });
    expect(await uploads()).toEqual(["front", "left", "back", "right"]);
    expect(body).toEqual({ image_urls: [1, 2, 3, 4].map((n) => `https://fal.storage/${n}`) });
  });

  it("reads a multiview result like Tripo's image endpoint", async () => {
    net.on("GET", HOST, /\/r1$/, () => jsonResponse({ model_mesh: { url: "https://fake.media/out.fbx" }, model_urls: { glb: glb("views") } }));
    const { job } = await submitted({ image: IMAGE, views: { back: IMAGE } });
    expect(await generator.getModelJob(job)).toEqual({ status: "completed", files: [{ name: "model", url: "https://fake.media/views.glb" }] });
  });

  it("asks both Tripo endpoints for detailed geometry and textures", async () => {
    const quality = { geometry_quality: "detailed", texture_quality: "detailed" };
    expect(await submitted({ image: IMAGE, detail: true })).toMatchObject({ path: `/${TRIPO}`, body: { image_url: IMAGE, ...quality } });
    expect(await submitted({ image: IMAGE, views: { back: IMAGE }, detail: true })).toMatchObject({ path: `/${MULTIVIEW}`, body: { image_urls: [IMAGE, IMAGE], ...quality } });
    expect((await submitted({ image: IMAGE, model: "tripo" })).body).toEqual({ image_url: IMAGE });
  });

  it("uploads a model to rig and returns the rigged character with its clips", async () => {
    const uploads = fakeStorage();
    net.on("GET", HOST, /\/r1$/, () => jsonResponse({ rigged_character_glb: glb("rigged"), basic_animations: { walking_glb: glb("walk"), running_glb: glb("run") }, rig_task_id: "t" }));
    const rigModel = { model: dataUri("model/gltf-binary", "glTF"), heightMeters: 1.8 };
    const { job, path, body } = await submitted({ rigModel });
    expect(await uploads()).toEqual(["glTF"]);
    expect(path).toBe(`/${RIGGING}`);
    expect(body).toEqual({ model_url: "https://fal.storage/1", height_meters: 1.8, include_fingers: false });
    expect(await generator.getModelJob(job)).toEqual({
      status: "completed",
      files: [
        { name: "model", url: "https://fake.media/rigged.glb" },
        { name: "walking", url: "https://fake.media/walk.glb" },
        { name: "running", url: "https://fake.media/run.glb" },
      ],
    });
    expect((await submitted({ rigModel: { ...rigModel, fingers: true } })).body).toMatchObject({ include_fingers: true });
  });

  it("reports a model that cannot be rigged as a failed job", async () => {
    net.on("GET", HOST, /\/r1$/, () => jsonResponse({ detail: [{ msg: "Pose estimation failed", type: "value_error" }] }, 422));
    const { job } = await submitted({ rigModel: { model: "https://example.com/a.glb", heightMeters: 1.7 } });
    expect(await generator.getModelJob(job)).toMatchObject({ status: "failed", error: { kind: "invalid-request", status: 422 } });
  });

  it("fails a finished job that has no model", async () => {
    const { state } = await run(undefined, { timings: {} });
    expect(state).toMatchObject({ status: "failed", error: { kind: "provider", provider: "fal" } });
  });

  it("refuses an unknown model, and a rig the model does not have, before any request", async () => {
    await expect(generator.submitModel({ image: IMAGE, model: "nope" })).rejects.toMatchObject({ kind: "invalid-request" });
    await expect(generator.submitModel({ image: IMAGE, rig: true })).rejects.toMatchObject({ kind: "unsupported", message: expect.stringContaining("`--model meshy`") });
    expect(net.requests).toEqual([]);
  });

  it("refuses views and detail for a model without them, naming the one that has them, before any request", async () => {
    const image = dataUri("image/png", "front");
    const views = { back: image };
    for (const model of ["trellis", "meshy"]) {
      for (const options of [{ views }, { detail: true }, { views, detail: true }]) {
        await expect(generator.submitModel({ image, model, ...options })).rejects.toMatchObject({ kind: "unsupported", message: expect.stringContaining("Use `--model tripo`.") });
      }
    }
    // No model has both a skeleton and detail.
    for (const model of [undefined, "tripo", MULTIVIEW]) {
      await expect(generator.submitModel({ image, model, detail: true, rig: true })).rejects.toMatchObject({ kind: "unsupported", message: expect.stringMatching(/^Tripo H3.5 cannot add a skeleton\. `--model meshy` can, but not/) });
    }
    expect(net.requests).toEqual([]);
  });

  it("refuses a request that is neither an image nor a model to rig, or both, before any request", async () => {
    const rigModel = { model: dataUri("model/gltf-binary", "glTF"), heightMeters: 1.7 };
    for (const request of [{}, { image: IMAGE, rigModel }, { rigModel, detail: true }, { rigModel, rig: true }, { rigModel, views: { back: IMAGE } }, { rigModel, model: "meshy" }]) {
      await expect(generator.submitModel(request)).rejects.toMatchObject({ kind: "invalid-request" });
    }
    await expect(generator.submitModel({ image: IMAGE, model: RIGGING })).rejects.toMatchObject({ kind: "invalid-request", message: expect.stringContaining("Valid: trellis, tripo, meshy.") });
    expect(net.requests).toEqual([]);
  });

  it("offers one choice per model, not the endpoints behind it", () => {
    expect(listModel3dChoices("fal").map((spec) => spec.aliases?.[0])).toEqual(["trellis", "tripo", "meshy"]);
  });

  it("prices a generation from the catalog, with its options", () => {
    const cost = (model?: string, rig?: boolean) => model3dCostUsd(resolveModel3d("fal", { model, rig }), { rig });
    expect([cost(), cost("tripo"), cost("meshy"), cost("meshy", true)]).toEqual([0.02, 0.4, 1.2, 1.4]);

    const priced = (request: Model3dSelection) => model3dCostUsd(resolveModel3d("fal", request), request);
    const views = { back: IMAGE };
    expect([priced({ views }), priced({ detail: true }), priced({ views, detail: true }), priced({ rigModel: {} })]).toEqual([0.4, 0.65, 0.65, 0.2]);
  });
});
