import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { SOURCE_CLI_ARGS } from "../testing/source-cli.js";

const [TSX] = SOURCE_CLI_ARGS;
const MODULE = pathToFileURL(fileURLToPath(new URL("./blocking-output.ts", import.meta.url))).href;
const BYTES = 1_000_000;

const dir = mkdtempSync(join(tmpdir(), "vibe-blocking-output-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Bytes that arrive from a process that writes BYTES to the stream and exits at once. */
function bytesReceived(stream: "stdout" | "stderr"): Promise<number> {
  const script = join(dir, `${stream}.mts`);
  writeFileSync(
    script,
    `import { makeOutputBlocking } from ${JSON.stringify(MODULE)};
makeOutputBlocking();
process.${stream}.write("x".repeat(${BYTES}));
process.exit(1);
`
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX, script], { stdio: ["ignore", "pipe", "pipe"] });
    let received = 0;
    child[stream].on("data", (chunk: Buffer) => (received += chunk.length));
    child.on("error", reject);
    child.on("close", () => resolve(received));
  });
}

describe("makeOutputBlocking", () => {
  // Only macOS drops output without it; Linux writes to pipes synchronously.
  it("delivers a long stdout and stderr in full before process.exit", async () => {
    expect(await Promise.all([bytesReceived("stdout"), bytesReceived("stderr")])).toEqual([BYTES, BYTES]);
  });
});
