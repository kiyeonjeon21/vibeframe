/**
 * The plan and the build agree on narration and stills, over the real plan,
 * build, and provider paths (only `fetch` is faked): the same provider, the
 * same keys, the same price, and the same answer on what is up to date.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeProviderNetwork, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { createBuildPlan, type CreateBuildPlanOptions } from "../commands/_shared/build-plan.js";
import { __setFfmpegToolsForTests } from "../commands/_shared/ffmpeg-gate.js";
import { projectConfigJson } from "../commands/_shared/project-config.js";
import { executeSceneBuild } from "../commands/_shared/scene-build.js";

let projectDir: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  __setFfmpegToolsForTests(true);
  for (const key of ["FAL_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY", "OPENAI_API_KEY", "VIBE_TAKES"]) delete process.env[key];
  Object.assign(process.env, { ELEVENLABS_API_KEY: "test-eleven" });
  projectDir = mkdtempSync(join(tmpdir(), "vibe-narration-plan-"));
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

function storyboard(cue: string, frontmatter = ""): void {
  writeFileSync(join(projectDir, "STORYBOARD.md"), `---\nproject: jobs\n${frontmatter}---\n\n## Beat pond - Pond\n\n\`\`\`yaml\nduration: 5\n${cue}\n\`\`\`\n`);
}

const plan = (options: Partial<CreateBuildPlanOptions> = {}) => createBuildPlan({ projectDir, stage: "assets", ...options });
const build = (options = {}) => executeSceneBuild({ projectDir, stage: "assets", ...options });
const paid = () => net.requests.filter((r) => r.method === "POST").length;

describe("narration", () => {
  it("is priced by its length, so the cap holds for a long one", async () => {
    storyboard(`narration: "${"The paper boat drifts on. ".repeat(160).trim()}"`);
    expect((await plan()).estimatedCostUsd).toBe(0.34);
    expect(await build({ maxCostUsd: 0.25 })).toMatchObject({ success: false, code: "COST_CAP_EXCEEDED" });
    expect(paid()).toBe(0);
  });

  it("is not spoken again because another provider's key came or went", async () => {
    storyboard('narration: "Say the thing."');
    await build();
    expect(paid()).toBe(1);
    delete process.env.ELEVENLABS_API_KEY;
    process.env.GOOGLE_API_KEY = "test-google";
    expect((await plan()).beats[0].assets.narration?.willGenerate).toBe(false);
    await build();
    expect(paid()).toBe(1);
  });

  it("is spoken again, as planned, when another provider or voice is asked for", async () => {
    storyboard('narration: "Say the thing."');
    await build();
    process.env.GOOGLE_API_KEY = "test-google";
    expect((await plan({ ttsProvider: "gemini" })).beats[0].assets.narration).toMatchObject({ willGenerate: true, provider: "gemini" });
    expect((await plan({ voice: "other-voice" })).beats[0].assets.narration?.willGenerate).toBe(true);
    await build({ ttsProvider: "gemini" });
    expect(net.to("generativelanguage.googleapis.com")).toHaveLength(1);
  });

  it("uses the key in the project's own .env, wherever the command runs", async () => {
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.VIBE_NO_DOTENV;
    // Run from somewhere else, and never from a folder whose .env holds real keys.
    vi.spyOn(process, "cwd").mockReturnValue(tmpdir());
    writeFileSync(join(projectDir, ".env"), "ELEVENLABS_API_KEY=test-from-project\n");
    storyboard('narration: "Say the thing."');
    expect((await plan()).beats[0].assets.narration?.provider).toBe("elevenlabs");
    await build();
    expect(net.to("api.elevenlabs.io")).toHaveLength(1);
    expect(net.to("api.elevenlabs.io")[0].headers["xi-api-key"]).toBe("test-from-project");
  });
});

describe("stills", () => {
  it("follow the project's aspect and quality, at the price planned", async () => {
    process.env.OPENAI_API_KEY = "test-openai";
    const config = JSON.parse(projectConfigJson({ name: "p", aspect: "9:16" })) as { build: Record<string, unknown> };
    config.build.imageQuality = "standard";
    writeFileSync(join(projectDir, "vibe.config.json"), JSON.stringify(config));
    storyboard("backdrop: a still pond at dawn", "providers:\n  image: openai\n");

    // GPT Image 2.5, medium, portrait: $0.0103, rounded up.
    expect((await plan()).estimatedCostUsd).toBe(0.02);
    await build();
    expect(net.to("api.openai.com")[0].body).toMatchObject({ size: "1024x1536", quality: "medium" });
    expect((await plan()).beats[0].assets.backdrop?.willGenerate).toBe(false);
  });
});
