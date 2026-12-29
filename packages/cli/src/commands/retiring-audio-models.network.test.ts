/**
 * OpenAI's speech and Whisper models shut down in early 2027 and are gone
 * here: naming OpenAI for narration or transcription is refused, with the
 * alternatives, before any request.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFakeProviderNetwork, type FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { executeTranscribe } from "./ai-audio.js";
import { executeSpeech } from "./generate/speech.js";

let dir: string;
let net: FakeProviderNetwork;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-retiring-audio-"));
  writeFileSync(join(dir, "speech.wav"), Buffer.from("RIFF0000WAVEfmt "));
  net = createFakeProviderNetwork();
  net.install();
  Object.assign(process.env, { OPENAI_API_KEY: "test-openai", ELEVENLABS_API_KEY: "test-elevenlabs", GOOGLE_API_KEY: "test-google" });
});

afterEach(() => {
  net.uninstall();
  process.env = { ...savedEnv };
  rmSync(dir, { recursive: true, force: true });
});

describe("OpenAI audio models that shut down", () => {
  it("narration with OpenAI is refused with the alternatives, before any request", async () => {
    const result = await executeSpeech({ text: "Hello there.", provider: "openai", cwd: dir });

    expect(result).toMatchObject({ success: false, errorKind: "invalid-request" });
    expect(result.error).toContain("shut down on 2027-01-06; use gemini");
    expect(net.requests).toHaveLength(0);
  });

  it("narration with Gemini TTS carries no warning", async () => {
    const result = await executeSpeech({ text: "Hello there.", provider: "gemini", cwd: dir });

    expect(result.success).toBe(true);
    expect(result.warnings).toBeUndefined();
  });

  it("transcription with OpenAI is refused with the alternatives, before any request", async () => {
    await expect(executeTranscribe({ audioPath: join(dir, "speech.wav"), provider: "openai" })).rejects.toThrow(
      /shuts down on 2027-02-26.*use local .* or elevenlabs/
    );
    expect(net.requests).toHaveLength(0);
  });

  it("transcription with Scribe carries no warning", async () => {
    const result = await executeTranscribe({ audioPath: join(dir, "speech.wav"), provider: "elevenlabs" });

    expect(result.success).toBe(true);
    expect(result.warnings).toBeUndefined();
  });
});
