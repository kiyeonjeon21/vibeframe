/** Real child processes and worker threads. What happens to the parent's exit code is covered by kokoro-process.test.ts. */

import { describe, expect, it, vi } from "vitest";

import { openModelProcess, openModelWorker } from "./model-host.js";

const PROGRAM = `
let count = 0;
export default (progress) => ({
  async add({ samples }) {
    progress({ at: ++count });
    return samples.map((x) => x + 1);
  },
  async fail() {
    throw Object.assign(new Error("nope"), { code: "E_NOPE" });
  },
  async die() {
    setTimeout(() => { throw new Error("engine exploded"); });
    return new Promise(() => {});
  },
});
`;

describe.each([
  ["openModelProcess", openModelProcess],
  ["openModelWorker", openModelWorker],
])("%s", (_name, open) => {
  it("answers calls, passes progress on, and keeps error codes", async () => {
    const host = open(PROGRAM, { label: "Test", onClosed: () => {} });
    host.onProgress = vi.fn();

    expect(await host.call("add", { samples: Float32Array.from([1, 2]) })).toEqual(Float32Array.from([2, 3]));
    expect(host.onProgress).toHaveBeenCalledWith({ at: 1 });
    await expect(host.call("fail", {})).rejects.toMatchObject({ message: "nope", code: "E_NOPE" });
    host.close(new Error("done"));
    await expect(host.call("add", {})).rejects.toThrow("done");
  });

  it("rejects running calls and reports once when it dies", async () => {
    const onClosed = vi.fn();
    const host = open(PROGRAM, { label: "Test", onClosed });
    await expect(host.call("die", {})).rejects.toThrow(/The Test process .*engine exploded/s);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("ends itself after the idle time, but not during a call", async () => {
    const onClosed = vi.fn();
    const host = open(PROGRAM, { label: "Test", onClosed, idleMs: 50 });
    await host.call("add", { samples: new Float32Array(1) });
    expect(onClosed).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1), { timeout: 2000 });
    await expect(host.call("add", {})).rejects.toThrow("The Test process was idle and has ended");
  });
});
