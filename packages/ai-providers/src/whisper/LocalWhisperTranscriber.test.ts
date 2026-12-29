import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

import { pcmToWav } from "../speech/wav.js";
import { LocalWhisperTranscriber, __setWhisperEngineForTests, withoutSoundTags } from "./LocalWhisperTranscriber.js";
import type { WhisperChunk, WhisperEngine, WhisperImpression } from "./whisper-engine.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

/** A WAV from [seconds, loud?] stretches, at a rate Whisper does not use. */
function wav(...stretches: Array<[seconds: number, loud: boolean]>): Uint8Array {
  const sampleRate = 8_000;
  const values = stretches.flatMap(([seconds, loud]) =>
    Array.from({ length: seconds * sampleRate }, (_, i) => (loud ? Math.round(9000 * Math.sin(i * 0.5)) : 0))
  );
  return pcmToWav({ data: new Uint8Array(Int16Array.from(values).buffer), sampleRate, channels: 1, bitsPerSample: 16 });
}

const speech: WhisperImpression = { language: "en", languageProbability: 0.97, noSpeechProbability: 0.02 };
const noise: WhisperImpression = { language: "nn", languageProbability: 0.07, noSpeechProbability: 0.8 };
const hello: WhisperChunk[] = [
  { text: " Hello", start: 0, end: 0.5 },
  { text: " there.", start: 0.5, end: 1 },
];

/** An engine that answers part by part, and records what it was asked. */
function engine(impressions: WhisperImpression[], chunks: WhisperChunk[] = hello) {
  const heard: Array<{ seconds: number; language: string }> = [];
  let running = 0;
  const standIn: WhisperEngine = {
    listen: async () => impressions.shift() ?? speech,
    transcribe: async (samples, language) => {
      expect(++running).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      heard.push({ seconds: samples.length / 16_000, language });
      return chunks;
    },
  };
  __setWhisperEngineForTests(standIn);
  return heard;
}

afterEach(() => __setWhisperEngineForTests(undefined));

describe("withoutSoundTags", () => {
  const chunks = (...texts: string[]) => texts.map((text, i) => ({ text, start: i, end: i + 1 }));
  const texts = (kept: WhisperChunk[]) => kept.map((chunk) => chunk.text);

  it("drops tags, also ones that span chunks, and music notes", () => {
    expect(texts(withoutSoundTags(chunks(" [BLANK", "_AUDIO]", " Hi", " [Music]", " there", " ♪")))).toEqual([" Hi", " there"]);
    expect(withoutSoundTags(chunks(" (wind", " blowing)", " ♪", " (door", " closes)"))).toEqual([]);
  });

  it("keeps an aside in round brackets, and words that touch a tag", () => {
    const aside = [" We", " left", " (or", " so", " they", " said)", " at", " noon."];
    expect(texts(withoutSoundTags(chunks(...aside)))).toEqual(aside);
    expect(texts(withoutSoundTags(chunks(" (Well),", " yes.")))).toEqual([" (Well),", " yes."]);
    expect(texts(withoutSoundTags(chunks(" [Music]Hello", " there.")))).toEqual([" [Music]Hello", " there."]);
  });

  it("keeps a bracket that never closes", () => {
    expect(texts(withoutSoundTags(chunks(" (so", " on")))).toEqual([" (so", " on"]);
  });
});

describe.skipIf(!hasFfmpeg)("LocalWhisperTranscriber", () => {
  const whisper = new LocalWhisperTranscriber();

  it("detects the language, resamples, and returns text, segments and words", async () => {
    const heard = engine([{ ...speech, language: "ko" }]);

    const result = await whisper.transcribeAudio({ audio: wav([2, true]), granularity: "both" });

    expect(heard).toEqual([{ seconds: 2, language: "ko" }]);
    expect(result).toEqual({
      text: "Hello there.",
      language: "ko",
      model: "onnx-community/whisper-small_timestamped",
      segments: [{ id: "segment-0", startTime: 0, endTime: 1, text: "Hello there.", confidence: 1 }],
      words: [
        { text: "Hello", start: 0, end: 0.5 },
        { text: "there.", start: 0.5, end: 1 },
      ],
    });
  });

  it("uses the language it is given", async () => {
    const heard = engine([]);
    const result = await whisper.transcribeAudio({ audio: wav([1, true]), language: "ja-JP" });
    expect(heard[0].language).toBe("ja");
    expect(result.language).toBe("ja");
  });

  it("times words in long audio from its start", async () => {
    engine([]);
    const result = await whisper.transcribeAudio({ audio: wav([20, true], [1, false], [20, true]), granularity: "word" });
    expect(result.text).toBe("Hello there. Hello there.");
    expect(result.words![2].start).toBeCloseTo(21, 1); // moved out of the pause the cut is in
    expect(result.segments).toBeUndefined();
  });

  it("skips parts where nobody speaks, and does not take the language from them", async () => {
    const heard = engine([noise, { ...speech, language: "es" }]);
    const result = await whisper.transcribeAudio({ audio: wav([20, true], [1, false], [20, true]) });
    expect(heard).toHaveLength(1);
    expect(result).toMatchObject({ text: "Hello there.", language: "es" });
  });

  it("silence is an empty transcript, without loading the model", async () => {
    const result = await whisper.transcribeAudio({ audio: wav([2, false]), granularity: "both" });
    expect(result).toMatchObject({ text: "", segments: [], words: [] });
  });

  it("a last word without an end lasts until the end of the audio", async () => {
    engine([], [{ text: " Hi", start: 1 }]);
    const result = await whisper.transcribeAudio({ audio: wav([2, true]), granularity: "word" });
    expect(result.words).toEqual([{ text: "Hi", start: 1, end: 2 }]);
  });

  it("runs one transcription at a time, and a failure does not stop the next", async () => {
    const heard = engine([]);
    const results = await Promise.allSettled([
      whisper.transcribeAudio({ audio: wav([1, true]) }),
      whisper.transcribeAudio({ audio: new Uint8Array([1, 2, 3]) }),
      whisper.transcribeAudio({ audio: wav([1, true]) }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ kind: "invalid-request", provider: "local" });
    expect(heard).toHaveLength(2);
  });

  it("without the model on disk, says what is missing (tests may not download it)", async () => {
    await expect(whisper.transcribeAudio({ audio: wav([1, true]) })).rejects.toMatchObject({
      kind: "unsupported",
      message: expect.stringMatching(/Whisper small is not downloaded.*252 MB/),
    });
  });
});
