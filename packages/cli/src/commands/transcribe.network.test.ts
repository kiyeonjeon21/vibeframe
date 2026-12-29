/**
 * Transcription through the real request path: the MCP `audio_transcribe`
 * tool and the jump-cut word transcription run the real provider classes
 * against the fake provider network, and local Whisper with a stand-in model.
 * Both must leave the same files and the same word data behind.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FAKE_SCRIBE_TRANSCRIPT,
  FAKE_SPEECH_WAV,
  fakeWhisperEngine,
  createFakeProviderNetwork,
  type FakeProviderNetwork,
} from "../testing/fake-provider-network.js";
import { __setWhisperEngineForTests } from "@vibeframe/ai-providers";
import { manifest } from "../tools/manifest/index.js";
import { DEFAULT_FILLER_WORDS, detectFillerRanges, transcribeWithWords } from "./_shared/edit/jump-cut.js";
import { resolveSttProvider } from "./_shared/transcription.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

let net: FakeProviderNetwork;
let dir: string;
let audio: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-transcribe-net-"));
  audio = join(dir, "talk.wav");
  writeFileSync(audio, FAKE_SPEECH_WAV);
  __setWhisperEngineForTests(fakeWhisperEngine);
  net = createFakeProviderNetwork();
  net.install();
});

afterEach(() => {
  net.uninstall();
  __setWhisperEngineForTests(undefined);
  process.env = { ...savedEnv };
  rmSync(dir, { recursive: true, force: true });
});

async function runTool(name: string, args: Record<string, unknown>) {
  const tool = manifest.find((entry) => entry.name === name)!;
  return tool.execute(tool.schema.parse(args), { workingDirectory: dir, surface: "mcp" });
}

describe("audio_transcribe", () => {
  it("auto picks Scribe when its key is set and writes the SRT from its words", async () => {
    Object.assign(process.env, { ELEVENLABS_API_KEY: "test-elevenlabs", OPENAI_API_KEY: "test-openai" });
    const output = join(dir, "scribe.srt");

    const result = await runTool("audio_transcribe", { audioPath: audio, output });

    expect(result).toMatchObject({ success: true, data: { provider: "elevenlabs", segmentCount: 2, detectedLanguage: "eng", outputPath: output } });
    expect(net.requests.map((r) => `${r.host}${r.path}`)).toEqual(["api.elevenlabs.io/v1/speech-to-text"]);
    const [request] = net.requests;
    expect(request.headers["xi-api-key"]).toBe("test-elevenlabs");
    const form = request.body as FormData;
    expect(form.get("model_id")).toBe("scribe_v3");
    expect((form.get("file") as File).name).toBe("talk.wav");
    expect(readFileSync(output, "utf-8")).toBe(
      "1\n00:00:00,000 --> 00:00:02,000\nUm, so the paper boat drifts.\n\n2\n00:00:02,600 --> 00:00:03,700\nIt floats away.\n"
    );
  });

  it.skipIf(!hasFfmpeg)("writes the same SRT with local Whisper, without any request", async () => {
    Object.assign(process.env, { ELEVENLABS_API_KEY: "test-elevenlabs" });
    const scribeOut = join(dir, "scribe.srt");
    const whisperOut = join(dir, "whisper.srt");

    await runTool("audio_transcribe", { audioPath: audio, output: scribeOut });
    const result = await runTool("audio_transcribe", { audioPath: audio, output: whisperOut, provider: "local" });

    expect(result).toMatchObject({ success: true, data: { provider: "local", segmentCount: 2, detectedLanguage: "en" } });
    expect(net.requests).toHaveLength(1); // Scribe's
    expect(readFileSync(whisperOut, "utf-8")).toBe(readFileSync(scribeOut, "utf-8"));
  });

  it("explains a retired provider name in the schema error", () => {
    const tool = manifest.find((entry) => entry.name === "audio_transcribe")!;
    const parsed = tool.schema.safeParse({ audioPath: audio, provider: "openai" });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues[0].message).toMatch(/Valid: auto, elevenlabs, local\. OpenAI's Whisper API shuts down on 2027-02-26/);
  });

  it("reports a rejected ElevenLabs key as an auth failure", async () => {
    Object.assign(process.env, { ELEVENLABS_API_KEY: "bad" });
    net.on("POST", "api.elevenlabs.io", /^\/v1\/speech-to-text$/, () =>
      new Response(JSON.stringify({ detail: { status: "invalid_api_key", message: "Invalid API key" } }), { status: 401 })
    );

    const result = await runTool("audio_transcribe", { audioPath: audio, provider: "elevenlabs" });

    expect(result).toMatchObject({ success: false });
    expect(JSON.stringify(result)).toContain("auth");
  });
});

describe("jump-cut word transcription", () => {
  it.skipIf(!hasFfmpeg)("finds the same fillers in Scribe words as in local Whisper words", async () => {
    Object.assign(process.env, { ELEVENLABS_API_KEY: "test-elevenlabs" });

    const scribe = await transcribeWithWords(audio, await resolveSttProvider("elevenlabs"));
    const whisper = await transcribeWithWords(audio, await resolveSttProvider("local"));

    expect(scribe.words).toHaveLength(FAKE_SCRIBE_TRANSCRIPT.words.filter((t) => t.type === "word").length);
    expect(scribe.words.map((w) => [w.start, w.end])).toEqual(whisper.words.map((w) => [w.start, w.end]));
    const strip = (fillers: ReturnType<typeof detectFillerRanges>) => fillers.map(({ start, end }) => ({ start, end }));
    const fromScribe = detectFillerRanges(scribe.words, DEFAULT_FILLER_WORDS, 0.05);
    expect(fromScribe.map((f) => f.word)).toEqual(["Um,", "so"]);
    expect(strip(fromScribe)).toEqual(strip(detectFillerRanges(whisper.words, DEFAULT_FILLER_WORDS, 0.05)));
  });
});
