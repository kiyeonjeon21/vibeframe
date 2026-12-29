/**
 * The child process that runs a local model, tested through Kokoro: real child
 * processes, and a stand-in kokoro-js that behaves as badly as the native
 * engine. It aborts whatever process it is in when that process exits.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openKokoroProcess } from "./kokoro-process.js";
import { encodeFloatWav } from "./wav.js";

const FAKE_KOKORO = `
process.on("exit", () => process.abort());
export const KokoroTTS = {
  async from_pretrained(modelId, { progress_callback, ...options }) {
    progress_callback({ status: "progress", progress: 50 });
    if (modelId === "missing") throw new Error("model download failed");
    return {
      async generate(text, voiceOptions) {
        if (text === "fail") throw new Error("inference failed");
        if (text === "crash") { console.error("engine exploded"); process.kill(process.pid, "SIGKILL"); }
        if (text === "hang") await new Promise(() => setInterval(() => {}, 1000));
        if (text === "pid") return { audio: new Float32Array([process.pid]), sampling_rate: 24000 };
        return { audio: new Float32Array([voiceOptions.speed, text.length]), sampling_rate: 24000 };
      },
    };
  },
};
`;

let dir: string;
let fakeUrl: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-kokoro-child-"));
  const file = join(dir, "kokoro.mjs");
  writeFileSync(file, FAKE_KOKORO);
  fakeUrl = pathToFileURL(file).href;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("openKokoroProcess", () => {
  it("relays load progress and returns samples and WAV bytes", async () => {
    const factory = await openKokoroProcess(fakeUrl, () => {});
    const progress: unknown[] = [];
    const model = await factory.from_pretrained("m", { progress_callback: (event) => progress.push(event) });
    const speech = await model.generate("Hello", { voice: "af_heart", speed: 1.5 });

    expect(progress).toEqual([{ status: "progress", progress: 50 }]);
    expect(speech.audio).toEqual(new Float32Array([1.5, 5]));
    expect(Buffer.from(speech.toWav())).toEqual(encodeFloatWav(new Float32Array([1.5, 5]), 24000));
  });

  it("keeps concurrent calls apart and survives a failed one", async () => {
    const model = await (await openKokoroProcess(fakeUrl, () => {})).from_pretrained("m");
    const [one, failed, three] = await Promise.allSettled([
      model.generate("a", { speed: 1 }),
      model.generate("fail", { speed: 1 }),
      model.generate("abc", { speed: 1 }),
    ]);

    expect(one).toMatchObject({ value: { audio: new Float32Array([1, 1]) } });
    expect(failed).toMatchObject({ reason: { message: "inference failed" } });
    expect(three).toMatchObject({ value: { audio: new Float32Array([1, 3]) } });
  });

  it("keeps the code of an import error, which picks the install advice", async () => {
    const onClosed = vi.fn();
    const missing = pathToFileURL(join(dir, "nope.mjs")).href;
    await expect(openKokoroProcess(missing, onClosed)).rejects.toMatchObject({ code: "ERR_MODULE_NOT_FOUND" });
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("reports a failed model load", async () => {
    const factory = await openKokoroProcess(fakeUrl, () => {});
    await expect(factory.from_pretrained("missing")).rejects.toThrow("model download failed");
  });

  it("rejects with the reason when the child dies, and says a new one is needed", async () => {
    const onClosed = vi.fn();
    const model = await (await openKokoroProcess(fakeUrl, onClosed)).from_pretrained("m");

    await expect(model.generate("crash", {})).rejects.toThrow(/Kokoro process stopped \(.+\): engine exploded/);
    expect(onClosed).toHaveBeenCalledTimes(1);
    await expect(model.generate("Hello", {})).rejects.toThrow("Kokoro process stopped");
  });

  // Each case is a whole parent process, the way a CLI command ends.
  it.each([
    ["process.exit after speech", `process.exit(5);`, 5],
    ["process.exit during speech", `model.generate("hang", {}); setTimeout(() => process.exit(5), 100);`, 5],
    ["a natural end, without waiting for the idle child", `process.exitCode = 5;`, 5],
    ["an uncaught error", `throw new Error("boom");`, 1],
  ])("leaves the parent's exit code alone: %s", async (_name, ending, status) => {
    const moduleUrl = new URL("./kokoro-process.ts", import.meta.url).href;
    const script = join(dir, `parent-${status}-${ending.length}.mjs`);
    writeFileSync(
      script,
      `import { openKokoroProcess } from ${JSON.stringify(moduleUrl)};
const factory = await openKokoroProcess(${JSON.stringify(fakeUrl)}, () => {});
const model = await factory.from_pretrained("m");
console.log((await model.generate("pid", {})).audio[0]);
${ending}
`
    );
    const parent = spawnSync(process.execPath, ["--import", "tsx", script], {
      encoding: "utf8",
      timeout: 20_000,
    });

    expect({ status: parent.status, signal: parent.signal }).toEqual({ status, signal: null });
    if (status === 5) expect(parent.stderr).toBe("");
    const childPid = Number(parent.stdout);
    expect(childPid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(childPid, 0)).toThrow(), { timeout: 5000 });
  });
});
