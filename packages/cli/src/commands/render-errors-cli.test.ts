/**
 * A failed render, preview or assemble reports like every other command: the
 * error envelope alone on stderr, nothing on stdout, and a non-zero exit. Spawns the
 * built CLI on a new project, whose scenes are not written yet.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "vibe-render-errors-")));
const env = {
  PATH: process.env.PATH ?? "",
  HOME: mkdtempSync(join(tmpdir(), "vibe-render-errors-home-")),
  VIBE_NO_DOTENV: "1",
};

function run(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      [CLI, ...args, "--json"],
      { cwd, env, encoding: "utf-8", timeout: 60_000 },
      (_error, stdout, stderr) => done({ code: child.exitCode, stdout, stderr })
    );
    child.stdin?.end();
  });
}

describe("a render that fails", () => {
  beforeAll(() => {
    const made = spawnSync(process.execPath, [CLI, "init", "p", "--profile", "full", "--json"], {
      cwd,
      env,
    });
    if (made.status !== 0) throw new Error(`init failed: ${made.stderr}`);
  });

  it.each(["render", "preview", "assemble"])(
    "%s writes the error envelope to stderr",
    async (command) => {
      const result = await run([command, "p"]);

      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      const error = JSON.parse(result.stderr);
      expect(error).toMatchObject({ success: false, code: "ERROR", exitCode: 1, retryable: false });
      expect(error.error).toEqual(expect.stringMatching(/\S/));
      expect(error.data).toMatchObject({ success: false, error: error.error });
    }
  );
});
