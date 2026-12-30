/**
 * What a misbehaving engine does to the process that uses it: real child
 * processes, and a program that aborts whatever process it is in when that
 * process exits, as onnxruntime-node did before 1.30.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openModelProcess } from "./model-host.js";

const PROGRAM = `
process.on("exit", () => process.abort());
export default () => ({
  async speak({ text }) {
    if (text === "fail") throw new Error("inference failed");
    if (text === "crash") { console.error("engine exploded"); process.kill(process.pid, "SIGKILL"); }
    if (text === "hang") await new Promise(() => setInterval(() => {}, 1000));
    return text === "pid" ? process.pid : text.length;
  },
});
`;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-model-process-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a model in a child process", () => {
  it("keeps concurrent calls apart and survives a failed one", async () => {
    const host = openModelProcess(PROGRAM, { label: "Test", onClosed: () => {} });
    const [one, failed, three] = await Promise.allSettled(["a", "fail", "abc"].map((text) => host.call("speak", { text })));

    expect(one).toMatchObject({ value: 1 });
    expect(failed).toMatchObject({ reason: { message: "inference failed" } });
    expect(three).toMatchObject({ value: 3 });
    host.close(new Error("done"));
  });

  it("rejects with the reason when the child dies, and says a new one is needed", async () => {
    const onClosed = vi.fn();
    const host = openModelProcess(PROGRAM, { label: "Test", onClosed });

    await expect(host.call("speak", { text: "crash" })).rejects.toThrow(/Test process stopped \(.+\): engine exploded/);
    expect(onClosed).toHaveBeenCalledTimes(1);
    await expect(host.call("speak", { text: "a" })).rejects.toThrow("Test process stopped");
  });

  // Each case is a whole parent process, the way a CLI command ends.
  it.each([
    ["process.exit after a call", `process.exit(5);`, 5],
    ["process.exit during a call", `host.call("speak", { text: "hang" }); setTimeout(() => process.exit(5), 100);`, 5],
    ["a natural end, without waiting for the idle child", `process.exitCode = 5;`, 5],
    ["an uncaught error", `throw new Error("boom");`, 1],
  ])("leaves the parent's exit code alone: %s", async (_name, ending, status) => {
    const moduleUrl = new URL("./model-host.ts", import.meta.url).href;
    const script = join(dir, `parent-${status}-${ending.length}.mjs`);
    writeFileSync(
      script,
      `import { openModelProcess } from ${JSON.stringify(moduleUrl)};
const host = openModelProcess(${JSON.stringify(PROGRAM)}, { label: "Test", onClosed: () => {} });
console.log(await host.call("speak", { text: "pid" }));
${ending}
`
    );
    const parent = spawnSync(process.execPath, ["--import", "tsx", script], { encoding: "utf8", timeout: 20_000 });

    expect({ status: parent.status, signal: parent.signal }).toEqual({ status, signal: null });
    if (status === 5) expect(parent.stderr).toBe("");
    const childPid = Number(parent.stdout);
    expect(childPid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(childPid, 0)).toThrow(), { timeout: 5000 });
  });
});
