/**
 * Unit tests for the TTS router. The actual provider classes are mocked at
 * the module level so we can drive resolution outcomes deterministically.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// vi.mock factories are hoisted above imports — so any references must come
// from vi.hoisted (which is also hoisted) rather than module-scope variables.
const mocks = vi.hoisted(() => {
  return {
    createSpeechGenerator: vi.fn(),
    synthesize: vi.fn(),
    getConfiguredApiKey: vi.fn(),
    getApiKey: vi.fn(),
  };
});

vi.mock("@vibeframe/ai-providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vibeframe/ai-providers")>()),
  createSpeechGenerator: (...args: unknown[]) => mocks.createSpeechGenerator(...args),
  isProviderError: () => false,
}));

vi.mock("../../utils/api-key.js", () => ({
  getConfiguredApiKey: (...args: unknown[]) => mocks.getConfiguredApiKey(...args),
  getApiKey: (...args: unknown[]) => mocks.getApiKey(...args),
}));

const { createSpeechGenerator, synthesize, getConfiguredApiKey, getApiKey } = mocks;

import { ApiKeyError } from "../../utils/api-key-error.js";
import {
  resolveTtsProvider,
  TtsKeyMissingError,
} from "./tts-resolve.js";
import { parseTtsProviderName } from "./tts-providers.js";

describe("parseTtsProviderName", () => {
  it("defaults to auto when undefined or empty", () => {
    expect(parseTtsProviderName(undefined)).toBe("auto");
    expect(parseTtsProviderName("")).toBe("auto");
  });

  it("accepts the four valid values, in any case", () => {
    expect(parseTtsProviderName("auto")).toBe("auto");
    expect(parseTtsProviderName("elevenlabs")).toBe("elevenlabs");
    expect(parseTtsProviderName("gemini")).toBe("gemini");
    expect(parseTtsProviderName("kokoro")).toBe("kokoro");
    expect(parseTtsProviderName("KOKORO")).toBe("kokoro");
  });

  it("throws for unknown providers", () => {
    expect(() => parseTtsProviderName("azure")).toThrow(
      'Unknown narration provider "azure". Available: auto, elevenlabs, gemini, kokoro.',
    );
  });

  it("says why openai is refused and what to use instead", () => {
    expect(() => parseTtsProviderName("openai")).toThrow(
      /shut down on 2027-01-06; use gemini \(GOOGLE_API_KEY\), elevenlabs \(ELEVENLABS_API_KEY\), or kokoro/,
    );
  });
});

describe("resolveTtsProvider", () => {
  beforeEach(() => {
    createSpeechGenerator.mockReset();
    synthesize.mockReset();
    getConfiguredApiKey.mockReset();
    getApiKey.mockReset();
    createSpeechGenerator.mockImplementation(async (provider: string) => ({ speechProvider: provider, synthesize }));
    synthesize.mockResolvedValue({ bytes: new Uint8Array([1]), mimeType: "audio/mpeg", extension: "mp3", model: "m", characters: 6 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("auto", () => {
    it("picks ElevenLabs when ELEVENLABS_API_KEY is set", async () => {
      getConfiguredApiKey.mockResolvedValue("sk-test");
      getApiKey.mockResolvedValue("sk-test");

      const r = await resolveTtsProvider("auto");

      expect(r.provider).toBe("elevenlabs");
      expect(r.audioExtension).toBe("mp3");
      expect(getConfiguredApiKey).toHaveBeenCalledWith("ELEVENLABS_API_KEY", undefined, {});
      expect(createSpeechGenerator).toHaveBeenCalledWith("elevenlabs", "sk-test");
    });

    it("picks Gemini when only GOOGLE_API_KEY is set", async () => {
      getConfiguredApiKey.mockImplementation(async (envVar: unknown) =>
        envVar === "GOOGLE_API_KEY" ? "AIza-test" : undefined,
      );

      const r = await resolveTtsProvider("auto", { cwd: "/project" });

      expect(r.provider).toBe("gemini");
      expect(r.audioExtension).toBe("wav");
      // The key of the project being built, wherever the command runs.
      expect(getConfiguredApiKey).toHaveBeenLastCalledWith("GOOGLE_API_KEY", undefined, { cwd: "/project" });
      expect(createSpeechGenerator).toHaveBeenCalledWith("gemini", "AIza-test");
    });

    it("tries ElevenLabs, then Gemini before falling back to Kokoro", async () => {
      getConfiguredApiKey.mockResolvedValue(undefined);

      await resolveTtsProvider("auto");

      expect(getConfiguredApiKey.mock.calls.map(([envVar]) => envVar)).toEqual([
        "ELEVENLABS_API_KEY",
        "GOOGLE_API_KEY",
      ]);
    });

    it("picks local Kokoro when only OPENAI_API_KEY is set", async () => {
      getConfiguredApiKey.mockImplementation(async (envVar: unknown) =>
        envVar === "OPENAI_API_KEY" ? "sk-openai" : undefined,
      );

      const r = await resolveTtsProvider("auto");

      expect(r.provider).toBe("kokoro");
      expect(createSpeechGenerator).toHaveBeenCalledWith("kokoro", undefined);
    });

    it("falls back to Kokoro when no key is set", async () => {
      getConfiguredApiKey.mockResolvedValue(undefined);

      const r = await resolveTtsProvider("auto");

      expect(r.provider).toBe("kokoro");
      expect(r.audioExtension).toBe("wav");
      expect(createSpeechGenerator).toHaveBeenCalledWith("kokoro", undefined);
      expect(getApiKey).not.toHaveBeenCalled();
    });

    it("treats undefined preferred the same as auto", async () => {
      getConfiguredApiKey.mockResolvedValue(undefined);

      const r = await resolveTtsProvider();

      expect(r.provider).toBe("kokoro");
    });
  });

  describe("explicit elevenlabs", () => {
    it("uses ElevenLabs when key is present", async () => {
      getApiKey.mockResolvedValue("sk-real");

      const r = await resolveTtsProvider("elevenlabs");

      expect(r.provider).toBe("elevenlabs");
      expect(createSpeechGenerator).toHaveBeenCalledWith("elevenlabs", "sk-real");
    });

    it("throws TtsKeyMissingError when key is absent", async () => {
      getApiKey.mockResolvedValue(undefined);

      await expect(resolveTtsProvider("elevenlabs")).rejects.toBeInstanceOf(
        TtsKeyMissingError,
      );
      expect(createSpeechGenerator).not.toHaveBeenCalled();
    });
  });

  describe("explicit gemini", () => {
    it("asks for the Google key when none is configured", async () => {
      getApiKey.mockResolvedValue("AIza-real");

      const r = await resolveTtsProvider("gemini");

      expect(r).toMatchObject({ provider: "gemini", audioExtension: "wav" });
      expect(createSpeechGenerator).toHaveBeenCalledWith("gemini", "AIza-real");
      expect(getApiKey).toHaveBeenCalledWith("GOOGLE_API_KEY", "Google");
    });

    it("throws TtsKeyMissingError naming GOOGLE_API_KEY when the key is absent", async () => {
      getApiKey.mockResolvedValue(undefined);

      const error = await resolveTtsProvider("gemini").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TtsKeyMissingError);
      expect((error as TtsKeyMissingError).envVar).toBe("GOOGLE_API_KEY");
      expect((error as Error).message).toMatch(/Google API key required \(GOOGLE_API_KEY\).*--tts kokoro/);
      expect(createSpeechGenerator).not.toHaveBeenCalled();
    });
  });

  describe("explicit kokoro", () => {
    it("uses Kokoro without checking any key", async () => {
      const r = await resolveTtsProvider("kokoro");

      expect(r.provider).toBe("kokoro");
      expect(r.audioExtension).toBe("wav");
      expect(createSpeechGenerator).toHaveBeenCalledWith("kokoro", undefined);
      expect(getApiKey).not.toHaveBeenCalled();
      expect(getConfiguredApiKey).not.toHaveBeenCalled();
    });
  });

  describe("call dispatch", () => {
    it.each([
      ["elevenlabs", "rachel", 1.1],
      ["gemini", "Kore", 0.9],
    ] as const)("forwards voice + speed to %s through the speech contract", async (provider, voice, speed) => {
      getApiKey.mockResolvedValue("sk-test");

      const r = await resolveTtsProvider(provider);
      const result = await r.call("Hello.", { voice, speed });

      expect(synthesize).toHaveBeenCalledWith({ text: "Hello.", voice, speed, model: undefined }, { onDownload: expect.any(Function) });
      expect(result).toMatchObject({ success: true, characterCount: 6, model: "m" });
      expect(Buffer.isBuffer(result.audioBuffer)).toBe(true);
    });

    it("forwards voice + speed + onDownload to Kokoro", async () => {
      const r = await resolveTtsProvider("kokoro");
      const onDownload = vi.fn();
      await r.call("Hello.", { voice: "af_heart", speed: 1.0, onDownload });

      expect(synthesize).toHaveBeenCalledWith({ text: "Hello.", voice: "af_heart", speed: 1.0, model: undefined }, { onDownload });
    });

    it("returns a provider failure as data instead of throwing", async () => {
      synthesize.mockRejectedValue(new Error("quota exceeded"));
      const r = await resolveTtsProvider("kokoro");

      await expect(r.call("Hello.")).resolves.toMatchObject({ success: false, error: "quota exceeded" });
    });
  });
});

describe("TtsKeyMissingError", () => {
  it("provides actionable elevenlabs message", () => {
    const err = new TtsKeyMissingError("elevenlabs");
    expect(err.message).toMatch(/ELEVENLABS_API_KEY/);
    expect(err.message).toMatch(/--tts kokoro/);
    expect(err.provider).toBe("elevenlabs");
  });

  it("is identifiable via instanceof", () => {
    const err = new TtsKeyMissingError("elevenlabs");
    expect(err).toBeInstanceOf(TtsKeyMissingError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("TtsKeyMissingError");
  });

  it("is an ApiKeyError, so commands report it as API_KEY_MISSING", () => {
    const err = new TtsKeyMissingError("gemini");
    expect(err).toBeInstanceOf(ApiKeyError);
    expect(err.envVar).toBe("GOOGLE_API_KEY");
    expect(err.toStructured()).toMatchObject({ code: "API_KEY_MISSING", exitCode: 4, error: "Google API key required." });
  });
});
