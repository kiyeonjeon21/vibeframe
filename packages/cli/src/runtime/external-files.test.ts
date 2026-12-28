/**
 * Collecting an external job that returns several files: the main one goes
 * to the requested output, the others stay in the artifact store, and the
 * job and its receipt list them all. A damaged file fails the job without
 * delivering any. No operation returns several files yet, so the client is
 * a stand-in; everything after it is the real engine and store.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExternalFile } from "../execution/external.js";
import { openJobStore, type JobStore } from "../jobs/store.js";
import { createFakeProviderNetwork, simulateAsyncVideoProvider, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { createJobEngine, type JobEngine } from "./engine.js";

let files: ExternalFile[];

vi.mock("../execution/external.js", () => ({
  openExternalJobs: async () => ({ poll: async () => ({ status: "completed", download: async () => files }) }),
}));

const file = (text: string, mimeType: string): ExternalFile => ({ bytes: Buffer.from(text), mimeType });

let root: string;
let store: JobStore;
let engine: JobEngine;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vibe-external-files-"));
  mkdirSync(join(root, "film"));
  process.env.RUNWAY_API_SECRET = "test-runway";
  net = createFakeProviderNetwork();
  net.install();
  simulateAsyncVideoProvider(net, { pollsUntilDone: 1 });
  store = openJobStore(join(root, "state"));
  engine = createJobEngine({ store, stateDir: join(root, "state"), concurrency: 1, pollIntervalMs: 1000 });
});

afterEach(async () => {
  engine.halt();
  await engine.idle();
  store.close();
  net.uninstall();
  process.env = { ...savedEnv };
  rmSync(root, { recursive: true, force: true });
});

async function runJob() {
  const submitted = await engine.submit({
    operation: "video.generate",
    params: { provider: "runway", prompt: "x", duration: 5, output: "main.mp4" },
    cwd: join(root, "film"),
    via: "cli",
  });
  if (!submitted.ok) throw new Error(submitted.failure.error);
  await engine.idle();
  await engine.tick();
  await engine.idle();
  return store.getJob(submitted.job.id)!;
}

describe("an external job with several files", () => {
  it("delivers the main file and keeps the others in the artifact store", async () => {
    files = [file("main", "video/mp4"), file("second", "image/png")];
    const job = await runJob();
    const output = join(root, "film", "main.mp4");
    expect(readFileSync(output, "utf-8")).toBe("main");
    expect(job.artifacts.map((a) => [a.mimeType, a.bytes])).toEqual([["video/mp4", 4], ["image/png", 6]]);
    expect(job.artifacts[0].path).toBe(output);
    expect(job.artifacts[0].storePath).not.toBe(output);
    expect(job.artifacts[1].path).toBe(job.artifacts[1].storePath);
    expect(readFileSync(job.artifacts[1].path, "utf-8")).toBe("second");
    expect(job.receipt?.outputs.map((o) => o.path)).toEqual(job.artifacts.map((a) => a.path));
  });

  it("delivers nothing when one of the files is damaged", async () => {
    files = [file("main", "video/mp4"), { ...file("second", "image/png"), declaredBytes: 99 }];
    const job = await runJob();
    expect(job).toMatchObject({ state: "failed", error: { code: "ARTIFACT_INTEGRITY_FAILED" } });
    expect(existsSync(join(root, "film", "main.mp4"))).toBe(false);
  });

  it("fails when the provider finished without a file", async () => {
    files = [];
    expect(await runJob()).toMatchObject({ state: "failed", error: { code: "ARTIFACT_DOWNLOAD_FAILED" } });
  });
});
