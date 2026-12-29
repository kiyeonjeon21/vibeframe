/** Sample-level work around Whisper: decoding, cutting long audio, and finding where a word is really heard. */

import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProviderError } from "../shared/errors.js";

/** The rate Whisper listens at. */
export const SAMPLE_RATE = 16_000;

const FRAME_SAMPLES = SAMPLE_RATE / 100;
const FRAMES_PER_SECOND = 100;

/** Whisper hears 30 seconds at a time; a part is cut a little shorter. */
const MAX_PART_SECONDS = 28;
const MIN_PART_SECONDS = 14;
/** The length of the pause a cut is placed in. */
const PAUSE_FRAMES = 20;

/** Below this loudness (about -60 dB) a part holds no speech. Whisper makes up words for silence. */
const SILENCE_RMS = 0.001;
/** A word is heard once the sound passes this share of the loudest moment. */
const ONSET_SHARE = 0.02;
/** A moved start leaves at least this much of the word. */
const MIN_WORD_FRAMES = 5;

export interface AudioPart {
  startSeconds: number;
  samples: Float32Array;
}

/** Loudness (RMS) of every 10 ms. */
export function loudness(samples: Float32Array): Float32Array {
  const frames = new Float32Array(Math.ceil(samples.length / FRAME_SAMPLES));
  for (let i = 0; i < frames.length; i++) {
    const end = Math.min(samples.length, (i + 1) * FRAME_SAMPLES);
    let sum = 0;
    for (let j = i * FRAME_SAMPLES; j < end; j++) sum += samples[j] * samples[j];
    frames[i] = Math.sqrt(sum / (end - i * FRAME_SAMPLES));
  }
  return frames;
}

function peak(frames: Float32Array): number {
  return frames.reduce((max, value) => Math.max(max, value), 0);
}

/**
 * Split audio into parts Whisper can hear whole, cut at the quietest moment
 * so no word is split. Silent parts are left out.
 */
export function splitAtPauses(samples: Float32Array, frames = loudness(samples)): AudioPart[] {
  const cuts = [0];
  for (;;) {
    const from = cuts[cuts.length - 1];
    if (frames.length - from <= MAX_PART_SECONDS * FRAMES_PER_SECOND) break;
    cuts.push(quietestFrame(frames, from + MIN_PART_SECONDS * FRAMES_PER_SECOND, from + MAX_PART_SECONDS * FRAMES_PER_SECOND));
  }
  cuts.push(frames.length);

  const parts: AudioPart[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    if (peak(frames.subarray(cuts[i], cuts[i + 1])) < SILENCE_RMS) continue;
    parts.push({
      startSeconds: cuts[i] / FRAMES_PER_SECOND,
      samples: samples.slice(cuts[i] * FRAME_SAMPLES, cuts[i + 1] * FRAME_SAMPLES),
    });
  }
  return parts;
}

/** The middle of the quietest pause between two frames; the later one when equal. */
function quietestFrame(frames: Float32Array, from: number, to: number): number {
  let best = to;
  let bestSum = Infinity;
  for (let i = from; i <= to - PAUSE_FRAMES; i++) {
    let sum = 0;
    for (let k = 0; k < PAUSE_FRAMES; k++) sum += frames[i + k];
    if (sum <= bestSum) {
      bestSum = sum;
      best = i + PAUSE_FRAMES / 2;
    }
  }
  return best;
}

/**
 * Whisper often starts a word inside the pause before it. Move such a start
 * to where the sound begins, but never past the word itself.
 */
export function snapToSound<T extends { start: number; end: number }>(words: readonly T[], frames: Float32Array): T[] {
  const threshold = peak(frames) * ONSET_SHARE;
  return words.map((word) => {
    const last = Math.floor(word.end * FRAMES_PER_SECOND) - MIN_WORD_FRAMES;
    let frame = Math.round(word.start * FRAMES_PER_SECOND);
    while (frame < last && frames[frame] < threshold) frame++;
    return frame < last ? { ...word, start: Math.max(word.start, frame / FRAMES_PER_SECOND) } : word;
  });
}

/** Decode any audio or video file to 16 kHz mono samples with FFmpeg. */
export async function decodeAudio(bytes: Uint8Array): Promise<Float32Array> {
  // A file, not a pipe: MP4 and M4A often keep their index at the end.
  const dir = await mkdtemp(join(tmpdir(), "vibe-stt-"));
  try {
    const input = join(dir, "input");
    await writeFile(input, bytes);
    const pcm = await runFfmpeg(["-v", "error", "-i", input, "-vn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "pipe:1"]);
    const samples = new Float32Array(Math.floor(pcm.length / 4));
    new Uint8Array(samples.buffer).set(pcm.subarray(0, samples.length * 4));
    return samples;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runFfmpeg(args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const output: Buffer[] = [];
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        new ProviderError({
          kind: "unsupported",
          provider: "local",
          message:
            error.code === "ENOENT"
              ? "Local transcription needs FFmpeg to read the audio. Install it, then try again (`vibe doctor` checks it)."
              : `FFmpeg could not start: ${error.message}`,
        })
      )
    );
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else {
        const reason = errors.trim().split("\n").pop() ?? "";
        reject(new ProviderError({ kind: "invalid-request", provider: "local", message: `FFmpeg could not read the audio: ${reason}` }));
      }
    });
  });
}
