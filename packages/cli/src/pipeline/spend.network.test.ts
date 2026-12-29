/**
 * What a pipeline run may spend, over the real step, build, and provider
 * paths (only `fetch` is faked): `budget.costUsd` holds for a `scene-build`
 * step too, and a resumed run collects paid jobs instead of buying them again.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeProviderNetwork, jsonResponse, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { __setFfmpegToolsForTests } from "../commands/_shared/ffmpeg-gate.js";
import { projectConfigJson } from "../commands/_shared/project-config.js";
import { executePipeline, loadPipeline } from "./executor.js";

let workDir: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  __setFfmpegToolsForTests(true);
  for (const key of ["KLING_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY", "RUNWAY_API_SECRET"]) delete process.env[key];
  Object.assign(process.env, { FAL_API_KEY: "test-fal", VIBE_TAKES: "off" });
  workDir = mkdtempSync(join(tmpdir(), "vibe-pipeline-spend-"));
  net = createFakeProviderNetwork();
  net.install();
});

afterEach(() => {
  net.uninstall();
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
  rmSync(workDir, { recursive: true, force: true });
});

const submits = () => net.requests.filter((r) => r.method === "POST" && r.host === "queue.fal.run").length;

async function pipeline(yaml: string) {
  const file = join(workDir, "pipeline.yaml");
  writeFileSync(file, yaml);
  return loadPipeline(file);
}

/** A project of `beats` 5 s Seedance clips, $1.51 each. */
function film(beats: number, maxCostUsd?: number): void {
  const dir = join(workDir, "film");
  mkdirSync(join(dir, "compositions"), { recursive: true });
  const config = JSON.parse(projectConfigJson({ name: "film", aspect: "16:9" })) as { build: Record<string, unknown> };
  if (maxCostUsd !== undefined) config.build.maxCostUsd = maxCostUsd;
  writeFileSync(join(dir, "vibe.config.json"), JSON.stringify(config));
  writeFileSync(join(dir, "DESIGN.md"), "# Design\n");
  const beat = (i: number) => `## Beat b${i} - Shot ${i}\n\n\`\`\`yaml\nduration: 5\nvideo: "Shot ${i} of a paper boat"\n\`\`\`\n`;
  writeFileSync(join(dir, "STORYBOARD.md"), `---\nproject: film\nproviders:\n  video: seedance\n---\n\n${Array.from({ length: beats }, (_, i) => beat(i + 1)).join("\n")}`);
}

const BUILD = "steps:\n  - id: film\n    action: scene-build\n    project: film\n";

describe("budget.costUsd on a scene-build step", () => {
  it("is compared with the project's plan in a dry run", async () => {
    film(3);
    const plan = await executePipeline(await pipeline(`name: p\nbudget:\n  costUsd: 1\n${BUILD}`), { outputDir: workDir, dryRun: true });
    expect(plan.steps[0].costUsd).toBeCloseTo(4.53, 2);
    expect(plan.budget?.abortedBy).toBe("costUsd");
  });

  it("is nothing for a step that only syncs", async () => {
    film(3);
    const yaml = `name: p\n${BUILD}    skipRender: true\n`;
    const plan = await executePipeline(await pipeline(yaml), { outputDir: workDir, dryRun: true });
    expect(plan.steps[0].costUsd).toBe(0);
    await executePipeline(await pipeline(yaml), { outputDir: workDir });
    expect(submits()).toBe(0);
  });

  it("says when a step's cost is not known yet", async () => {
    const plan = await executePipeline(await pipeline(`name: p\n${BUILD}`), { outputDir: workDir, dryRun: true });
    expect(plan.steps[0].data?.estimatedCost).toBe("unknown until its project exists");
  });

  it("stops the build before it spends past what is left", async () => {
    film(3);
    const run = await executePipeline(await pipeline(`name: p\nbudget:\n  costUsd: 1\n${BUILD}`), { outputDir: workDir });
    expect(run.success).toBe(false);
    expect(run.steps[0].error).toMatch(/\$4\.53.*\$1\.00 left of budget\.costUsd/);
    expect(submits()).toBe(0);
  });

  it("does not lift the project's own lower cap", async () => {
    film(3, 2);
    const run = await executePipeline(await pipeline(`name: p\nbudget:\n  costUsd: 50\n${BUILD}`), { outputDir: workDir });
    expect(run.success).toBe(false);
    expect(submits()).toBe(0);
  });
});

describe("a paid clip that could not be collected", () => {
  const CLIP = "name: p\nbudget:\n  costUsd: 6\nsteps:\n  - id: clip\n    action: generate-video\n    provider: seedance\n    prompt: a paper boat\n    duration: 5\n";

  it("fails its step, keeps its cost, and is collected by --resume", async () => {
    let lost = true;
    net.on("GET", "queue.fal.run", /\/requests\/[^/]+$/, () => jsonResponse({ video: { url: "https://lost.media/clip.mp4" } }));
    net.on("GET", "lost.media", /.*/, () => (lost ? new Response("gone", { status: 404 }) : new Response(new Uint8Array([1, 2, 3]), { status: 200 })));

    const first = await executePipeline(await pipeline(CLIP), { outputDir: workDir });
    expect(first.success).toBe(false);
    expect(first.steps[0]).toMatchObject({ errorCode: "JOB_PENDING", costUsd: 1.51, error: expect.stringMatching(/404.*--resume/) });

    const second = await executePipeline(await pipeline(CLIP), { outputDir: workDir, resume: true });
    expect(second.steps[0]).toMatchObject({ success: false, errorCode: "JOB_PENDING" });
    expect(second.budget?.estimatedCostUsd).toBeCloseTo(1.51, 2);

    lost = false;
    const third = await executePipeline(await pipeline(CLIP), { outputDir: workDir, resume: true });
    expect(third.success).toBe(true);
    expect(existsSync(third.steps[0].output!)).toBe(true);
    expect(third.budget?.estimatedCostUsd).toBeCloseTo(1.51, 2);
    expect(submits()).toBe(1);

    const fourth = await executePipeline(await pipeline(CLIP), { outputDir: workDir, resume: true });
    expect(fourth.success).toBe(true);
    expect(submits()).toBe(1);
  });
});

describe("a step parameter that is a reference", () => {
  const IMAGES = "name: p\nbudget:\n  costUsd: 1\nsteps:\n  - id: art\n    action: generate-image\n    provider: openai\n    prompt: a paper boat\n    count: ${IMAGE_COUNT}\n";

  it("is priced at its value, before anything is sent", async () => {
    Object.assign(process.env, { OPENAI_API_KEY: "test-openai", IMAGE_COUNT: "20" });
    const run = await executePipeline(await pipeline(IMAGES), { outputDir: workDir });
    expect(run.budget?.abortedBy).toBe("costUsd");
    expect(net.to("api.openai.com")).toHaveLength(0);

    const plan = await executePipeline(await pipeline(IMAGES), { outputDir: workDir, dryRun: true });
    expect(plan.budget?.abortedBy).toBe("costUsd");
  });

  it("has no known price in a dry run while it waits for an earlier step", async () => {
    const yaml = IMAGES.replace("${IMAGE_COUNT}", "$scenes.data.count");
    const plan = await executePipeline(await pipeline(yaml), { outputDir: workDir, dryRun: true });
    expect(plan.steps[0].data?.estimatedCost).toBe("unknown until earlier steps have run");
  });
});

describe("a paid request whose charge is unknown", () => {
  const CLIPS = "name: p\nbudget:\n  costUsd: 6\nsteps:\n  - id: one\n    action: generate-video\n    provider: seedance\n    prompt: a paper boat\n";

  it("counts against the budget at its upper bound, and still does after --resume", async () => {
    net.on("POST", "queue.fal.run", /.*/, () => new Response("bad gateway", { status: 502 }));
    const first = await executePipeline(await pipeline(CLIPS), { outputDir: workDir });
    expect(first.steps[0]).toMatchObject({ success: false, errorKind: "unconfirmed", costEstimated: true });
    expect(first.steps[0].costUsd).toBeGreaterThan(0);
    const sent = submits();

    const second = await executePipeline(await pipeline(CLIPS), { outputDir: workDir, resume: true });
    expect(second.budget?.abortedBy).toBe("costUsd");
    expect(submits()).toBe(sent);
  });
});

describe("the budget block", () => {
  it.each([
    ["cost_usd: 5", /unknown key 'cost_usd'. Known keys: costUsd, tokens, maxToolErrors/],
    ["maxToolError: 1", /unknown key 'maxToolError'/],
    ["tokens: 500_000", /budget\.tokens must be a number of 0 or more, not "500_000"/],
    ["costUsd: -1", /budget\.costUsd must be a number/],
  ])("refuses %s before any step runs", async (line, message) => {
    await expect(pipeline(`name: p\nbudget:\n  ${line}\n${BUILD}`)).rejects.toThrow(message);
  });
});

describe("budget.tokens", () => {
  it("stops the run once the steps have used that many tokens", async () => {
    process.env.OPENAI_API_KEY = "test-openai";
    net.on("POST", "api.openai.com", /chat\/completions/, () =>
      jsonResponse({ choices: [{ message: { content: "[0] Bonjour" } }], usage: { prompt_tokens: 900, completion_tokens: 200, total_tokens: 1100 } }),
    );
    writeFileSync(join(workDir, "in.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHello\n");
    const step = (id: string) => `  - id: ${id}\n    action: edit-translate-srt\n    input: ${join(workDir, "in.srt")}\n    target: fr\n    provider: openai\n    output: ${id}.srt\n`;
    const run = await executePipeline(await pipeline(`name: p\nbudget:\n  tokens: 1000\nsteps:\n${step("one")}${step("two")}`), { outputDir: workDir });

    expect(run.steps.map((s) => [s.id, s.success])).toEqual([["one", true]]);
    expect(run.budget).toMatchObject({ tokensUsed: 1100, abortedBy: "tokens" });
    expect(run.success).toBe(false);
    expect(net.to("api.openai.com")).toHaveLength(1);

    const resumed = await executePipeline(await pipeline(`name: p\nbudget:\n  tokens: 1000\nsteps:\n${step("one")}${step("two")}`), { outputDir: workDir, resume: true });
    expect(resumed.budget).toMatchObject({ tokensUsed: 1100, abortedBy: "tokens" });
    expect(net.to("api.openai.com")).toHaveLength(1);
  });
});
