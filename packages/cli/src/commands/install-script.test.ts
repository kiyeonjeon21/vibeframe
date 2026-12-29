/**
 * The installer (scripts/install.sh, served at vibeframe.ai/install.sh) keeps
 * the user's data: ~/.vibeframe holds the settings, the spend ledger and the
 * takes, and also the checkout of an install made before May 2026.
 *
 * Runs the real script in a temporary home. A stand-in `git` answers
 * `--version` and stops the script at the clone or update, so nothing after
 * it (dependencies, build, symlinks) runs.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SCRIPT = join(REPO, "scripts/install.sh");
const STOPPED_AT_GIT = 99;

const USER_DATA = {
  "config.yaml": "providers: {}\n",
  "ledger.jsonl": '{"usd":1.25}\n',
  "takes/take-1.json": "{}\n",
  "runtime/jobs.db": "jobs",
  "policy.yaml": "budget: 5\n",
};

let root: string;
let home: string;

function write(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(home, ".vibeframe", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

function install(env: Record<string, string> = {}) {
  const run = spawnSync("bash", [SCRIPT, "--skip-setup"], {
    cwd: root,
    encoding: "utf-8",
    env: { HOME: home, PATH: [join(root, "bin"), process.env.PATH].join(delimiter), ...env },
  });
  expect(run.status, run.stderr).toBe(STOPPED_AT_GIT);
  return run.stdout;
}

function expectKept(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    expect(readFileSync(join(home, ".vibeframe", name), "utf-8"), name).toBe(content);
  }
}

describe.skipIf(process.platform === "win32")("install.sh", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "vibe-install-"));
    home = join(root, "home");
    mkdirSync(home);
    mkdirSync(join(root, "bin"));
    const git = join(root, "bin", "git");
    writeFileSync(git, `#!/bin/sh\n[ "$1" = "--version" ] && echo "git version 2.0.0" && exit 0\nexit ${STOPPED_AT_GIT}\n`);
    chmodSync(git, 0o755);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps the settings, spend ledger and takes", () => {
    write(USER_DATA);
    expect(install()).not.toContain("older VibeFrame checkout");
    expectKept(USER_DATA);
  });

  it("keeps them when an update runs again", () => {
    write(USER_DATA);
    mkdirSync(join(home, ".local/share/vibeframe"), { recursive: true });
    expect(install()).toContain("Updating existing installation");
    expectKept(USER_DATA);
  });

  it("keeps them when the settings live in another folder", () => {
    write(USER_DATA);
    install({ VIBEFRAME_CONFIG_HOME: join(home, "config") });
    expectKept(USER_DATA);
  });

  it("names an older checkout and deletes nothing from it", () => {
    const checkout = { ".git/HEAD": "ref: refs/heads/main\n", "packages/cli/mine.txt": "my notes" };
    write({ ...USER_DATA, ...checkout });
    expect(install()).toContain("An older VibeFrame checkout is still in");
    expectKept({ ...USER_DATA, ...checkout });
  });

  it("creates no data folder on a first install", () => {
    install();
    expect(existsSync(join(home, ".vibeframe"))).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });

  it("is the copy the website serves", () => {
    expect(readFileSync(join(REPO, "apps/web/public/install.sh"), "utf-8")).toBe(readFileSync(SCRIPT, "utf-8"));
  });
});
