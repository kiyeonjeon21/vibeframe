/** The provider with a stand-in engine, so no model is downloaded. The engine has its own test. */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KOKORO_DEFAULT_VOICE, KOKORO_MAX_CHUNK_CHARS, KokoroProvider, __setKokoroEngineForTests } from "./KokoroProvider.js";
import type { KokoroEngine } from "./kokoro-engine.js";
import { KOKORO_VOICES, kokoroModel } from "./kokoro-model.js";
import { encodeFloatWav } from "./wav.js";

function useEngine() {
  const speak = vi.fn<KokoroEngine["speak"]>(async () => new Float32Array(10).fill(0.5));
  __setKokoroEngineForTests({ speak });
  return speak;
}

afterEach(() => {
  __setKokoroEngineForTests(undefined);
  vi.unstubAllEnvs();
});

describe("KokoroProvider", () => {
  const provider = new KokoroProvider();

  it("needs no key", () => {
    expect(provider).toMatchObject({ id: "kokoro", isAvailable: true, capabilities: ["text-to-speech"] });
    expect(provider.isConfigured()).toBe(true);
  });

  it.each([
    [{ text: "   " }, /^Empty text$/],
    [{ text: "Hi.", voice: "marin" }, /^Unknown Kokoro voice "marin"\. Available voices: af_heart, /],
  ])("refuses %j without loading the model", async (request, message) => {
    const speak = useEngine();
    await expect(provider.synthesize(request)).rejects.toMatchObject({ kind: "invalid-request", message: expect.stringMatching(message) });
    expect(speak).not.toHaveBeenCalled();
  });

  it("speaks with the default voice and speed, and returns a WAV", async () => {
    const speak = useEngine();
    const result = await provider.synthesize({ text: "Hello world." });
    expect(speak.mock.calls).toEqual([["Hello world.", KOKORO_DEFAULT_VOICE, 1]]);
    expect(result).toMatchObject({ mimeType: "audio/wav", extension: "wav", characters: 12, model: "onnx-community/Kokoro-82M-v1.0-ONNX" });
    expect(Buffer.from(result.bytes)).toEqual(encodeFloatWav(new Float32Array(10).fill(0.5), 24_000));
  });

  it("passes voice and speed on", async () => {
    const speak = useEngine();
    await provider.synthesize({ text: "Hi.", voice: " BM_George ", speed: 1.2 });
    expect(speak).toHaveBeenCalledWith("Hi.", "bm_george", 1.2);
  });

  it("speaks long narration in chunks of whole sentences instead of losing the end", async () => {
    const speak = useEngine();
    const text = Array.from({ length: 12 }, () => "The keeper climbed the stairs and lit the lamp before the storm arrived.").join(" ");
    const result = await provider.synthesize({ text });
    const chunks = speak.mock.calls.map(([chunk]) => chunk);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= KOKORO_MAX_CHUNK_CHARS && chunk.endsWith("."))).toBe(true);
    expect(chunks.join(" ")).toBe(text);
    // 44-byte header + 10 float samples per chunk.
    expect(result.bytes.length).toBe(44 + chunks.length * 40);
  });

  it("reports a failed engine as a provider error", async () => {
    useEngine().mockRejectedValue(new Error("inference crashed"));
    await expect(provider.synthesize({ text: "Hi." })).rejects.toMatchObject({ kind: "provider", message: "inference crashed" });
  });

  it("keeps the reason when the model may not be downloaded, for every waiting call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vibe-kokoro-"));
    vi.stubEnv("VIBEFRAME_MODEL_DIR", dir);
    vi.stubEnv("VIBE_NO_MODEL_DOWNLOAD", "1");
    const calls = await Promise.allSettled([provider.synthesize({ text: "One." }), provider.synthesize({ text: "Two." })]);
    for (const call of calls) {
      expect(call).toMatchObject({ reason: { kind: "unsupported", message: expect.stringContaining("download 93 MB") } });
    }
    expect(existsSync(join(dir, "Kokoro-82M-v1.0-ONNX-1939ad2a"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("kokoroModel", () => {
  it("adds only the asked voice to the shared files", () => {
    const paths = (voice: (typeof KOKORO_VOICES)[number]) => kokoroModel(voice).files.map((file) => file.path);
    expect(KOKORO_VOICES).toHaveLength(28);
    expect(paths("af_heart").filter((path) => !paths("bm_lewis").includes(path))).toEqual(["voices/af_heart.bin"]);
  });
});

describe("encodeFloatWav", () => {
  it("writes a mono 32-bit float WAV header", () => {
    const wav = encodeFloatWav(new Float32Array([0, 0.5, -0.5]), 24000);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt16LE(20)).toBe(3);
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt32LE(40)).toBe(12);
    expect(wav.readFloatLE(48)).toBeCloseTo(0.5);
  });
});
