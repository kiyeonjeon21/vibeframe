/**
 * Paid work whose result did not come back, over the real build, provider,
 * job record, and take paths (only `fetch` is faked).
 *
 * The contract: once a provider has a job, nothing pays for it again. A
 * failed download or a job still running leaves its record and its take, and
 * the next build collects it. A request the provider never confirmed is
 * recorded at its estimate, and no retry is offered for it.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeProviderNetwork, jsonResponse, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { executeVideoGenerate } from "../commands/ai-video.js";
import { executeMusic } from "../commands/generate/music.js";
import { __setFfmpegToolsForTests } from "../commands/_shared/ffmpeg-gate.js";
import { executeSceneBuild } from "../commands/_shared/scene-build.js";
import { listJobRecords } from "../commands/_shared/status-jobs.js";
import { listTakes, projectTakeStore } from "./take.js";

let projectDir: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

function storyboard(providers: string, cue: string): void {
  writeFileSync(
    join(projectDir, "STORYBOARD.md"),
    `---\nproject: jobs\nproviders:\n  ${providers}\n---\n\n## Beat pond - Pond\n\n\`\`\`yaml\nduration: 5\n${cue}\n\`\`\`\n`,
  );
}

beforeEach(() => {
  __setFfmpegToolsForTests(true);
  for (const key of ["KLING_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY", "RUNWAY_API_SECRET", "VIBE_TAKES"]) delete process.env[key];
  Object.assign(process.env, { FAL_API_KEY: "test-fal", REPLICATE_API_TOKEN: "test-replicate", OPENAI_API_KEY: "test-openai" });
  projectDir = mkdtempSync(join(tmpdir(), "vibe-uncollected-"));
  mkdirSync(join(projectDir, "compositions"), { recursive: true });
  writeFileSync(join(projectDir, "DESIGN.md"), "# Design\n");
  net = createFakeProviderNetwork();
  net.install();
});

afterEach(() => {
  net.uninstall();
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
  rmSync(projectDir, { recursive: true, force: true });
});

const build = () => executeSceneBuild({ projectDir, stage: "assets" });
const takes = () => listTakes(projectTakeStore(projectDir));
const submits = (host: string, path = /.*/) => net.requests.filter((r) => r.method === "POST" && r.host === host && path.test(r.path)).length;

describe("a clip that was made but could not be downloaded", () => {
  let lost: boolean;
  beforeEach(() => {
    lost = true;
    net.on("GET", "queue.fal.run", /\/requests\/[^/]+$/, () => jsonResponse({ video: { url: "https://lost.media/clip.mp4" } }));
    net.on("GET", "lost.media", /.*/, () => (lost ? new Response("gone", { status: 404 }) : new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]), { status: 200 })));
  });

  it("is collected by the next build instead of paid for again", async () => {
    storyboard("video: seedance", "video: A paper boat drifts");

    const first = await build();
    expect(first.stageReports?.assets.status).toBe("pending-jobs");
    expect(first.warnings?.join("\n")).toMatch(/Beat "pond" video: The video could not be collected yet: .*404.*without a new charge/);
    const [submitted] = await takes();
    expect(submitted).toMatchObject({ status: "submitted" });
    expect(submitted.cost.usd).toBeCloseTo(1.51, 2);

    const second = await build();
    expect(second.stageReports?.assets.status).toBe("pending-jobs");
    expect(second.warnings?.join("\n")).toMatch(/404/);
    expect(second.costUsd).toBe(0);
    expect(submits("queue.fal.run")).toBe(1);

    lost = false;
    const third = await build();
    expect(third.stageReports?.assets.status).toBe("done");
    expect(existsSync(join(projectDir, "assets", "video-pond.mp4"))).toBe(true);
    expect(submits("queue.fal.run")).toBe(1);
    const settled = await takes();
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ id: submitted.id, status: "completed" });
    expect(settled[0].cost.usd).toBeCloseTo(1.51, 2);
  });

  it("comes back from a direct call as a job still to collect", async () => {
    const result = await executeVideoGenerate({ prompt: "a paper boat", provider: "seedance", output: join(projectDir, "boat.mp4") });
    expect(result).toMatchObject({ success: true, status: "processing", uncollected: expect.stringMatching(/404/) });
    expect(result.job?.id).toBe(result.taskId);
  });
});

describe("Replicate music", () => {
  let status: "processing" | "succeeded";
  const POST = /predictions/;
  beforeEach(() => {
    status = "processing";
    net.on("POST", "api.replicate.com", /.*/, () => jsonResponse({ id: "music-1", status: "starting" }, 201));
    net.on("GET", "api.replicate.com", /predictions\/music-1$/, () => jsonResponse({ id: "music-1", status, output: status === "succeeded" ? "https://fake.media/music.mp3" : null }));
    net.on("GET", "fake.media", /music\.mp3$/, () => new Response(new Uint8Array([73, 68, 51, 4]), { status: 200 }));
  });

  it("still being made is not submitted again by the next build, and is collected once done", async () => {
    storyboard("music: replicate", "music: calm piano");
    await build();
    const second = await build();
    expect(second.stageReports?.assets.status).toBe("pending-jobs");
    expect(submits("api.replicate.com", POST)).toBe(1);
    expect(await listJobRecords(projectDir)).toHaveLength(1);

    status = "succeeded";
    const third = await build();
    expect(third.stageReports?.assets.status).toBe("done");
    expect(existsSync(join(projectDir, "assets", "music-pond.mp3"))).toBe(true);
    expect(submits("api.replicate.com", POST)).toBe(1);
    expect(await takes()).toMatchObject([{ status: "completed" }]);
  });

  it("is not called failed because Replicate could not be asked", async () => {
    storyboard("music: replicate", "music: calm piano");
    await build();
    net.on("GET", "api.replicate.com", /predictions\/music-1$/, () => jsonResponse({ detail: "Forbidden" }, 403));
    const second = await build();
    expect(second.stageReports?.assets.status).toBe("pending-jobs");
    expect(submits("api.replicate.com", POST)).toBe(1);

    const direct = await executeMusic({ prompt: "calm piano", provider: "replicate", output: join(projectDir, "m.mp3") });
    expect(direct).toMatchObject({ success: true, status: "processing", taskId: "music-1", uncollected: expect.any(String) });
  });
});

describe("a request the provider never confirmed", () => {
  it("is recorded at its estimate, and no retry is offered", async () => {
    storyboard("image: openai", "backdrop: a still pond at dawn");
    net.on("POST", "api.openai.com", /images/, () => new Response("upstream timed out", { status: 504 }));

    const report = await build();
    expect(report.success).toBe(false);
    expect(report.suggestion).toMatch(/dashboard before building again/);
    // Only a build that leaves the backdrop alone may be offered.
    expect(report.retryWith?.filter((command) => command.includes("--stage assets") && !command.includes("--skip-backdrop"))).toEqual([]);
    expect(report.warnings?.join("\n")).toMatch(/never confirmed backdrop for beat "pond"/);
    expect(await takes()).toMatchObject([{ status: "failed", cost: { usd: 0.0412, basis: "upper-bound" }, error: { kind: "unconfirmed" } }]);
  });

  it("differs from a plain failure, whose retry does not remake the assets that worked", async () => {
    storyboard("image: openai", "backdrop: a still pond at dawn");
    net.on("POST", "api.openai.com", /images/, () => jsonResponse({ error: { message: "bad prompt" } }, 400));
    const report = await build();
    expect(report.retryWith).toContain(`vibe build ${projectDir} --beat pond --stage assets --json`);
    expect(report.retryWith?.join("\n")).not.toContain("--force");
    expect(await takes()).toEqual([]);
  });
});
