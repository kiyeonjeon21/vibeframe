/**
 * What a build could not do is told to the caller: in the envelope's own
 * `warnings`, where every command puts them, and on stderr in a terminal.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createFakeProviderNetwork, jsonResponse, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { __setFfmpegToolsForTests } from "./_shared/ffmpeg-gate.js";
import { buildCommand } from "./build.js";

const WARNING = /^No word timings for hook, so captions there are not synced to speech: .*401/;

let projectDir: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  __setFfmpegToolsForTests(true);
  projectDir = mkdtempSync(join(tmpdir(), "vibe-build-warnings-"));
  mkdirSync(join(projectDir, "scenes"));
  writeFileSync(join(projectDir, "STORYBOARD.md"), "# Film\n");
  writeFileSync(
    join(projectDir, "scenes", "01-hook.md"),
    '---\ntype: Scene\nnarration: "A paper boat drifts."\nduration: 4\n---\n\nHook.\n'
  );
  process.env.ELEVENLABS_API_KEY = "test-elevenlabs";
  net = createFakeProviderNetwork();
  net.on("POST", "api.elevenlabs.io", /^\/v1\/speech-to-text$/, () =>
    jsonResponse({ detail: { message: "invalid key" } }, 401)
  );
  net.install();
});

afterEach(() => {
  __setFfmpegToolsForTests(null);
  net.uninstall();
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
  rmSync(projectDir, { recursive: true, force: true });
});

const build = (stage: "assets" | "transcript") =>
  buildCommand.parseAsync([projectDir, "--stage", stage, "--tts", "elevenlabs", "--skip-backdrop"], { from: "user" });

it("puts them in the JSON envelope", async () => {
  process.env.VIBE_JSON_OUTPUT = "1";
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await build("assets");
  await build("transcript");
  const envelope = JSON.parse(String(log.mock.lastCall![0]));
  expect(envelope.warnings).toEqual([expect.stringMatching(WARNING)]);
});

it("prints them in a terminal", async () => {
  delete process.env.VIBE_JSON_OUTPUT;
  vi.spyOn(console, "log").mockImplementation(() => {});
  const lines: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => lines.push(String(chunk)) > 0) as never);
  await build("assets");
  await build("transcript");
  expect(lines.join("")).toContain("Warning: No word timings for hook");
});
