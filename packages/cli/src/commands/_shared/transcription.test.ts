/**
 * Transcription provider selection: `auto` follows the registry's
 * transcription priority (ElevenLabs Scribe with a key, else local Whisper), and a named
 * provider's missing key is an `ApiKeyError` before any request.
 */

import { afterEach, describe, expect, it } from "vitest";

import { ApiKeyError } from "../../utils/api-key-error.js";
import { findSttProvider, parseSttProviderName, resolveSttProvider, sttOptionError } from "./transcription.js";

const savedEnv = { ...process.env };

function keys(env: { ELEVENLABS_API_KEY?: string; OPENAI_API_KEY?: string }): void {
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.OPENAI_API_KEY;
  Object.assign(process.env, env);
}

afterEach(() => {
  process.env = { ...savedEnv };
});

describe("parseSttProviderName", () => {
  it("defaults to auto and accepts the provider ids", () => {
    expect(parseSttProviderName(undefined)).toBe("auto");
    expect(parseSttProviderName("")).toBe("auto");
    expect(parseSttProviderName("elevenlabs")).toBe("elevenlabs");
    expect(parseSttProviderName("local")).toBe("local");
  });

  it("rejects anything else", () => {
    expect(() => parseSttProviderName("whisper")).toThrow(/Valid: auto, elevenlabs, local/);
  });

  it("explains why openai is gone and what to use", () => {
    expect(() => parseSttProviderName("openai")).toThrow(/shuts down on 2027-02-26.*use local .* or elevenlabs/);
    expect(sttOptionError("openai")).toMatchObject({ code: "USAGE_ERROR", suggestion: expect.stringContaining("2027-02-26") });
  });
});

describe("auto selection", () => {
  it("prefers ElevenLabs Scribe when both keys are set", async () => {
    keys({ ELEVENLABS_API_KEY: "xi", OPENAI_API_KEY: "sk" });
    expect(await resolveSttProvider("auto")).toEqual({ provider: "elevenlabs", apiKey: "xi" });
    expect(await resolveSttProvider(undefined)).toEqual({ provider: "elevenlabs", apiKey: "xi" });
  });

  it("falls back to local Whisper, also when only an OpenAI key is set", async () => {
    keys({});
    expect(await resolveSttProvider("auto")).toEqual({ provider: "local" });
    keys({ OPENAI_API_KEY: "sk" });
    expect(await resolveSttProvider("auto")).toEqual({ provider: "local" });
  });

  it("takes an explicit key as an ElevenLabs key, but never sends one that looks like OpenAI's", async () => {
    keys({});
    expect(await resolveSttProvider("auto", { apiKey: "sk_flag" })).toEqual({ provider: "elevenlabs", apiKey: "sk_flag" });
    await expect(resolveSttProvider("auto", { apiKey: "sk-proj-1" })).rejects.toThrow(/looks like an OpenAI key.*use local/);
    await expect(resolveSttProvider("elevenlabs", { apiKey: "sk-proj-1" })).rejects.toThrow(/looks like an OpenAI key/);
  });
});

describe("a named provider", () => {
  it("uses its own key even when auto would pick the other", async () => {
    keys({ ELEVENLABS_API_KEY: "xi", OPENAI_API_KEY: "sk" });
    expect(await resolveSttProvider("local")).toEqual({ provider: "local" });
  });

  it("without its key throws for that key, not a fallback", async () => {
    keys({});
    expect(await findSttProvider("elevenlabs")).toBeUndefined();
    const error = await resolveSttProvider("elevenlabs").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiKeyError);
    expect((error as ApiKeyError).envVar).toBe("ELEVENLABS_API_KEY");
  });

  it("takes an explicit key for itself", async () => {
    keys({});
    expect(await resolveSttProvider("elevenlabs", { apiKey: "xi-flag" })).toEqual({ provider: "elevenlabs", apiKey: "xi-flag" });
  });
});
