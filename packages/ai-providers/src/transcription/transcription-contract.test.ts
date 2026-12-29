import { describe, expect, it } from "vitest";

import { audioFilename } from "./contract.js";
import { TRANSCRIBER_PROVIDERS, createTranscriber } from "./registry.js";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));

describe("audioFilename", () => {
  it("names the upload by the container in the bytes", () => {
    expect(audioFilename(text("RIFF\0\0\0\0WAVEfmt "))).toBe("audio.wav");
    expect(audioFilename(text("ID3\x04\0\0"))).toBe("audio.mp3");
    expect(audioFilename(bytes(0xff, 0xfb, 0x90, 0x00))).toBe("audio.mp3");
    expect(audioFilename(text("\0\0\0\x20ftypM4A "))).toBe("audio.m4a");
    expect(audioFilename(text("OggS\0\x02"))).toBe("audio.ogg");
    expect(audioFilename(text("fLaC\0\0"))).toBe("audio.flac");
    expect(audioFilename(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe("audio.webm");
  });
});

describe("createTranscriber", () => {
  it("opens every listed provider, local without a key", async () => {
    for (const provider of TRANSCRIBER_PROVIDERS) {
      const transcriber = await createTranscriber(provider, provider === "local" ? undefined : "k");
      expect(transcriber.transcriptionProvider).toBe(provider);
    }
  });

  it.each(["deepgram", "openai"])("refuses %s", async (provider) => {
    await expect(createTranscriber(provider, "k")).rejects.toMatchObject({ kind: "invalid-request" });
  });
});
