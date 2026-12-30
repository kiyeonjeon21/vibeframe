import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PHONEMIZER_VERSION, TRANSFORMERS_VERSION, findTransformers, isInsideFolder } from "./transformers.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-transformers-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A folder with the engine installed in it. */
function install(folder: string, version = TRANSFORMERS_VERSION): string {
  const root = join(dir, folder);
  for (const name of ["phonemizer", "@huggingface/transformers"]) {
    mkdirSync(join(root, "node_modules", name, "dist"), { recursive: true });
    writeFileSync(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version, main: "dist/index.js" }));
    writeFileSync(join(root, "node_modules", name, "dist/index.js"), "");
  }
  return root;
}
const find = (bundled: string | undefined, ...folders: string[]) =>
  findTransformers("local", "Local Whisper", "use the cloud", bundled, folders.map((folder) => join(folder, "package.json")));

describe("isInsideFolder", () => {
  it("compares folders, not spellings, on Windows", () => {
    // As Claude Desktop fills in "${__dirname}/server/kokoro-runtime".
    const folder = "C:\\Users\\k\\AppData\\Claude Extensions\\vibeframe/server/kokoro-runtime";
    const file = "C:\\Users\\k\\AppData\\Claude Extensions\\vibeframe\\server\\kokoro-runtime\\node_modules\\t.js";
    expect(isInsideFolder(folder, file, win32)).toBe(true);
    expect(isInsideFolder(folder.toLowerCase(), file, win32)).toBe(true);
    expect(isInsideFolder(folder, "C:\\Users\\k\\node_modules\\t.js", win32)).toBe(false);
    expect(isInsideFolder(folder, "D:\\node_modules\\t.js", win32)).toBe(false);
  });

  it("does not take a longer name for a folder inside", () => {
    expect(isInsideFolder("/ext/runtime", "/ext/runtime/a.js", posix)).toBe(true);
    expect(isInsideFolder("/ext/runtime/", "/ext/runtime/..a/b.js", posix)).toBe(true);
    expect(isInsideFolder("/ext/runtime", "/ext/runtime-old/a.js", posix)).toBe(false);
    expect(isInsideFolder("/ext/runtime", "/ext/runtime", posix)).toBe(false);
  });
});

describe("findTransformers", () => {
  it.each(["ai-providers", "cli", "mcp-server"])("is what %s installs", (name) => {
    const pkg = JSON.parse(readFileSync(new URL(`../../../${name}/package.json`, import.meta.url), "utf8"));
    expect({ ...pkg.dependencies, ...pkg.optionalDependencies }).toMatchObject({
      "@huggingface/transformers": TRANSFORMERS_VERSION,
      phonemizer: PHONEMIZER_VERSION,
    });
  });

  it("finds this install's", () => {
    expect(findTransformers("local", "x", "y", undefined)).toMatchObject({
      entry: expect.stringMatching(/^file:.*transformers/),
      phonemizer: expect.stringMatching(/^file:.*phonemizer/),
    });
  });

  it("does not take the engine from the working directory", () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(install("project"));
    try {
      expect(findTransformers("local", "x", "y", undefined).entry).not.toContain("/project/");
      expect(cwd).not.toHaveBeenCalled();
    } finally {
      cwd.mockRestore();
    }
  });

  it("uses the extension's WASM files when its folder is reached through a link", () => {
    const real = install("real-runtime");
    const link = join(dir, "linked-runtime");
    symlinkSync(real, link, "junction");

    const found = find(link, link);
    const url = (name: string) => pathToFileURL(join(realpathSync(real), "node_modules", name, "dist/index.js")).href;
    expect(found).toEqual({
      entry: url("@huggingface/transformers"),
      phonemizer: url("phonemizer"),
      wasmPaths: pathToFileURL(join(link, "node_modules/onnxruntime-web/dist/")).href,
    });
    expect(find(undefined, link).wasmPaths).toBeUndefined();
  });

  it("passes over another version, and says how to get the right one", () => {
    const other = install("other", "4.4.0");
    const right = install("right");
    expect(find(undefined, other, right).entry).toContain("/right/");
    expect(() => find(undefined, other)).toThrow(/Local Whisper is unavailable.*@huggingface\/transformers 4\.3\.2.*npm install -g @vibeframe\/cli --include=optional.*use the cloud/);
  });
});
