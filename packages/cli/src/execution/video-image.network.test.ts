/**
 * video.generate's image input on a real provider, on the fake provider
 * network (only `fetch` is faked): a durable job submits image-to-video
 * with the image file inlined as the first frame, and the take records the
 * image as an input. The receipt lists the image as it was sent, even when
 * the file changed before the job finished. A text-only request still goes to text-to-video. An
 * image an agent names outside its workspace, or one that is not an image
 * by its content, is refused before any request and creates no job.
 */

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openJobStore, type JobStore } from "../jobs/store.js";
import { createJobEngine, type JobEngine } from "../runtime/engine.js";
import { findTake } from "../takes/query.js";
import { createFakeProviderNetwork, simulateAsyncVideoProvider, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { renderMockPng } from "./mock-image.js";

const RUNWAY_HOST = "api.dev.runwayml.com";

let root: string;
let stateDir: string;
let project: string;
let net: FakeProviderNetwork;
let store: JobStore;
let engine: JobEngine;
const savedEnv = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vibe-video-image-"));
  stateDir = join(root, "state");
  project = join(root, "film");
  mkdirSync(project);
  writeFileSync(join(project, "frame.png"), renderMockPng({ prompt: "first frame", width: 32, height: 18 }));
  process.env.RUNWAY_API_SECRET = "test-runway";
  delete process.env.VIBE_TAKES;
  net = createFakeProviderNetwork();
  net.install();
  store = openJobStore(stateDir);
  engine = createJobEngine({ store, stateDir, concurrency: 2, pollIntervalMs: 1000 });
});

afterEach(async () => {
  engine.halt();
  await engine.idle();
  store.close();
  net.uninstall();
  process.env = { ...savedEnv };
  rmSync(root, { recursive: true, force: true });
});

const submits = () => net.to(RUNWAY_HOST).filter((r) => r.method === "POST");

describe("video.generate with an image on a catalog provider", () => {
  it("submits image-to-video with the image inlined as the first frame, and the take records it", async () => {
    const sim = simulateAsyncVideoProvider(net, { pollsUntilDone: 1 });
    const submitted = await engine.submit({
      operation: "video.generate",
      params: { provider: "runway", prompt: "the frame comes alive", image: "frame.png", duration: 5 },
      cwd: project,
      via: "cli",
    });
    if (!submitted.ok) throw new Error(`${submitted.failure.code}: ${submitted.failure.error}`);
    await engine.idle();

    const job = store.getJob(submitted.job.id)!;
    expect(job.state).toBe("waiting_external");
    expect(job.request.params.image).toBe("frame.png");
    expect(sim.counts.runway.submits).toBe(1);
    const [submit] = submits();
    expect(submit.path).toBe("/v1/image_to_video");
    const body = submit.body as { promptImage?: string; promptText?: string };
    expect(body.promptText).toBe("the frame comes alive");
    expect(body.promptImage).toBe(`data:image/png;base64,${readFileSync(join(project, "frame.png")).toString("base64")}`);

    const take = (await findTake(job.takeId!, { cwd: project }))!.take;
    expect(take.inputs).toEqual([expect.objectContaining({ role: "image", path: join(project, "frame.png") })]);
  });

  it("lists the image that was sent in the receipt, even when the file changed before the job finished", async () => {
    simulateAsyncVideoProvider(net, { pollsUntilDone: 1 });
    const sent = readFileSync(join(project, "frame.png"));
    const submitted = await engine.submit({ operation: "video.generate", params: { provider: "runway", prompt: "x", image: "frame.png", duration: 5 }, cwd: project, via: "cli" });
    if (!submitted.ok) throw new Error(`${submitted.failure.code}: ${submitted.failure.error}`);
    await engine.idle();
    writeFileSync(join(project, "frame.png"), renderMockPng({ prompt: "another frame", width: 64, height: 36 }));

    for (let i = 0; i < 3; i++) {
      await engine.tick();
      await engine.idle();
    }
    const { state, receipt } = store.getJob(submitted.job.id)!;
    expect(state).toBe("completed");
    expect(receipt?.inputs).toEqual([
      {
        role: "input",
        path: join(project, "frame.png"),
        hash: { algorithm: "sha256", value: createHash("sha256").update(sent).digest("hex") },
        bytes: sent.length,
        mediaType: "image",
        mimeType: "image/png",
        width: 32,
        height: 18,
      },
    ]);
  });

  it("submits text-to-video when the request has no image", async () => {
    simulateAsyncVideoProvider(net, { pollsUntilDone: 1 });
    const submitted = await engine.submit({ operation: "video.generate", params: { provider: "runway", prompt: "a paper boat", duration: 5 }, cwd: project, via: "cli" });
    if (!submitted.ok) throw new Error(`${submitted.failure.code}: ${submitted.failure.error}`);
    await engine.idle();
    expect(submits().map((r) => r.path)).toEqual(["/v1/text_to_video"]);
    expect((submits()[0].body as { promptImage?: string }).promptImage).toBeUndefined();
  });

  it("refuses an image outside an agent's workspace, or one that is not an image, with no request and no job", async () => {
    simulateAsyncVideoProvider(net, { pollsUntilDone: 1 });
    const outside = join(root, "outside.png");
    writeFileSync(outside, renderMockPng({ prompt: "outside", width: 8, height: 8 }));
    writeFileSync(join(project, "notes.png"), "these are notes, not pixels");
    for (const [image, via, code, mentions] of [
      [outside, "mcp", "USAGE_ERROR", "outside the workspace"],
      ["../outside.png", "mcp", "USAGE_ERROR", "outside the workspace"],
      ["notes.png", "cli", "USAGE_ERROR", "application/octet-stream"],
      ["missing.png", "cli", "NOT_FOUND", "missing.png"],
    ] as const) {
      const refused = await engine.submit({ operation: "video.generate", params: { provider: "runway", prompt: "x", image }, cwd: project, via });
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.failure.code).toBe(code);
      expect(refused.failure.error).toContain(mentions);
    }
    await engine.idle();
    expect(net.to(RUNWAY_HOST)).toEqual([]);
    expect(store.listJobs()).toEqual([]);
  });
});
