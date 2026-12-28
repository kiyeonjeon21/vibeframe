import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeProviderNetwork, jsonResponse } from "../testing/fake-provider-network.js";
import { FalQueue } from "./queue.js";

const HOST = "queue.fal.run";
const KEY = "key-id-for-tests:key-secret-for-tests";

describe("FalQueue", () => {
  let net: FakeProviderNetwork;
  const queue = new FalQueue("some-provider", KEY);
  beforeEach(() => {
    net = new FakeProviderNetwork();
    net.install();
  });
  afterEach(() => net.uninstall());

  it("submits to the endpoint and addresses the request by its app", async () => {
    net
      .on("POST", HOST, /.*/, () => jsonResponse({ request_id: "r1" }))
      .on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED" }))
      .on("GET", HOST, /\/r1$/, () => jsonResponse({ model_mesh: { url: "https://fake.media/a.glb" } }))
      .on("PUT", HOST, /\/cancel$/, () => jsonResponse({ status: "CANCELLATION_REQUESTED" }, 202));

    const id = await queue.submit("vendor/app/v2/image-to-3d", { image_url: "https://example.com/a.png" });
    expect(await queue.poll("vendor/app/v2/image-to-3d", id)).toEqual({ status: "completed", output: { model_mesh: { url: "https://fake.media/a.glb" } } });
    await queue.cancel("vendor/app/v2/image-to-3d", id);
    await queue.cancel("workflows/me/flow/run", id);

    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /vendor/app/v2/image-to-3d",
      "GET /vendor/app/requests/r1/status",
      "GET /vendor/app/requests/r1",
      "PUT /vendor/app/requests/r1/cancel",
      "PUT /workflows/me/flow/requests/r1/cancel",
    ]);
  });

  it("calls an accepted submit without a request ID, or without readable JSON, unconfirmed", async () => {
    net.on("POST", HOST, /.*/, () => jsonResponse({}));
    await expect(queue.submit("a/b", {})).rejects.toMatchObject({ kind: "unconfirmed", retryable: false });
    net.on("POST", HOST, /.*/, () => new Response("<html>", { status: 200 }));
    await expect(queue.submit("a/b", {})).rejects.toMatchObject({ kind: "unconfirmed" });
  });

  it("names errors after the provider that uses it, with fal's error type and without the key", async () => {
    net.on("POST", HOST, /.*/, () => jsonResponse({ detail: [{ loc: ["body"], msg: `bad input for ${KEY}`, type: "image_too_large" }] }, 422));
    const error = await queue.submit("a/b", {}).catch((e) => e);
    expect(error).toMatchObject({ provider: "some-provider", kind: "invalid-request", status: 422, code: "image_too_large" });
    expect(error.message).toContain("bad input");
    expect(error.message).not.toContain("key-secret-for-tests");
  });

  it("reports a job whose result is a rejection as failed, and a result it cannot read as an error", async () => {
    net
      .on("GET", HOST, /\/status$/, () => jsonResponse({ status: "COMPLETED" }))
      .on("GET", HOST, /\/r1$/, () => jsonResponse({ detail: [{ msg: "blocked", type: "content_policy_violation" }] }, 422));
    expect(await queue.poll("a/b", "r1")).toMatchObject({ status: "failed", error: { kind: "moderation", code: "content_policy_violation" } });
    net.on("GET", HOST, /\/r1$/, () => jsonResponse({ detail: "oops" }, 500));
    await expect(queue.poll("a/b", "r1")).rejects.toMatchObject({ kind: "provider", retryable: true });
  });

  it("passes URLs through, and refuses what is neither a URL nor a data URI", async () => {
    expect(await queue.publicUrl("https://example.com/a.png")).toBe("https://example.com/a.png");
    await expect(queue.publicUrl("/tmp/a.png")).rejects.toMatchObject({ kind: "invalid-request" });
    expect(net.requests).toEqual([]);
  });

  it("asks fal to delete an upload after an hour, and says when an upload was refused", async () => {
    net
      .on("POST", "rest.fal.ai", /initiate$/, () => jsonResponse({ upload_url: "https://fake.media/target", file_url: "https://fal.storage/a.png" }))
      .on("PUT", "fake.media", /target$/, () => new Response(null, { status: 200 }));
    expect(await queue.publicUrl("data:image/png;base64,iVBORw0KGgo=")).toBe("https://fal.storage/a.png");
    const initiate = net.requests.find((r) => r.host === "rest.fal.ai")!;
    expect(JSON.stringify(initiate.headers)).toContain("3600");
    await queue.publicUrl("data:model/gltf-binary;base64,Z2xURg==");
    expect(net.to("rest.fal.ai")[1].body).toEqual({ content_type: "model/gltf-binary", file_name: "model.glb" });

    net.on("POST", "rest.fal.ai", /initiate$/, () => jsonResponse({ detail: "Invalid API key" }, 401));
    await expect(queue.publicUrl("data:image/png;base64,iVBORw0KGgo=")).rejects.toMatchObject({ kind: "auth", status: 401 });
  });
});
