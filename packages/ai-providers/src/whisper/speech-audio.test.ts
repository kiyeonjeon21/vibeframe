import { describe, expect, it } from "vitest";

import { SAMPLE_RATE, loudness, snapToSound, splitAtPauses } from "./speech-audio.js";

/** Audio from [seconds, loudness] stretches; a loud one is a tone, 0 is silence. */
function audio(...stretches: Array<[seconds: number, level: number]>): Float32Array {
  return Float32Array.from(
    stretches.flatMap(([seconds, level]) =>
      Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, (_, i) => level * Math.sin(i * 0.3))
    )
  );
}

describe("splitAtPauses", () => {
  it("keeps audio Whisper can hear whole in one part", () => {
    const parts = splitAtPauses(audio([28, 0.5]));
    expect(parts.map((p) => [p.startSeconds, p.samples.length / SAMPLE_RATE])).toEqual([[0, 28]]);
  });

  it("cuts long audio inside its pauses and loses no sample", () => {
    const samples = audio([20, 0.5], [0.4, 0], [22, 0.5], [0.4, 0], [20, 0.5]);
    const parts = splitAtPauses(samples);

    expect(parts).toHaveLength(3);
    expect(parts[1].startSeconds).toBeGreaterThan(20);
    expect(parts[1].startSeconds).toBeLessThan(20.4);
    expect(parts[2].startSeconds).toBeGreaterThan(42.4);
    expect(parts[2].startSeconds).toBeLessThan(42.8);
    expect(parts.reduce((sum, p) => sum + p.samples.length, 0)).toBe(samples.length);
  });

  it("never makes a part longer than 28 seconds, even without a pause", () => {
    for (const part of splitAtPauses(audio([100, 0.5]))) {
      expect(part.samples.length / SAMPLE_RATE).toBeLessThanOrEqual(28);
    }
  });

  it("leaves out silence and empty audio", () => {
    expect(splitAtPauses(audio([5, 0]))).toEqual([]);
    expect(splitAtPauses(new Float32Array(0))).toEqual([]);
  });
});

describe("snapToSound", () => {
  const frames = loudness(audio([1, 0], [1, 0.5]));

  it("moves a start inside a pause to where the sound begins", () => {
    expect(snapToSound([{ text: "hi", start: 0.4, end: 1.5 }], frames)).toEqual([{ text: "hi", start: 1, end: 1.5 }]);
  });

  it("leaves a start on sound, and a word that is silent throughout", () => {
    const words = [
      { start: 1.2, end: 1.5 },
      { start: 0.2, end: 0.6 },
    ];
    expect(snapToSound(words, frames)).toEqual(words);
  });
});
