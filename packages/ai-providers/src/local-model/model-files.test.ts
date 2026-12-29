import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeProviderNetwork } from "../testing/fake-provider-network.js";
import { ensureModelFiles, isModelDownloaded, type ModelDownloadEvent, type PinnedModel } from "./model-files.js";

const content = { "config.json": "{}", "onnx/model.onnx": "weights" };
const model: PinnedModel = {
  provider: "local",
  label: "Test model",
  repo: "someone/tiny",
  revision: "0123456789abcdef",
  files: Object.entries(content).map(([path, text]) => ({
    path,
    bytes: text.length,
    sha256: createHash("sha256").update(text).digest("hex"),
  })),
};

let root: string;
let net: FakeProviderNetwork;
let weights: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vibe-model-files-"));
  process.env.VIBEFRAME_MODEL_DIR = root;
  delete process.env.VIBE_NO_MODEL_DOWNLOAD;
  weights = content["onnx/model.onnx"];
  net = new FakeProviderNetwork()
    .on("GET", "huggingface.co", /config\.json$/, () => new Response(content["config.json"]))
    .on("GET", "huggingface.co", /model\.onnx$/, () => new Response(weights));
  net.install();
});

afterEach(() => {
  net.uninstall();
  process.env = { ...savedEnv };
  rmSync(root, { recursive: true, force: true });
});

describe("ensureModelFiles", () => {
  const dir = () => join(root, "tiny-01234567");

  it("downloads the pinned revision once and reports the bytes of all files together", async () => {
    const events: ModelDownloadEvent[] = [];
    expect(await isModelDownloaded(model)).toBe(false);

    await ensureModelFiles(model, (event) => events.push(event));

    expect(net.requests.map((r) => r.path)).toEqual([
      "/someone/tiny/resolve/0123456789abcdef/config.json",
      "/someone/tiny/resolve/0123456789abcdef/onnx/model.onnx",
    ]);
    expect(readFileSync(join(dir(), "onnx/model.onnx"), "utf8")).toBe("weights");
    expect(events[0]).toEqual({ label: "Test model", loadedBytes: 0, totalBytes: 9 });
    expect(events.at(-1)).toEqual({ label: "Test model", loadedBytes: 9, totalBytes: 9 });

    expect(await isModelDownloaded(model)).toBe(true);
    await ensureModelFiles(model);
    expect(net.requests).toHaveLength(2);
  });

  it("never keeps a file with the wrong content, and continues after the ones it has", async () => {
    weights = "tampere";
    await expect(ensureModelFiles(model)).rejects.toMatchObject({ kind: "provider", message: expect.stringContaining("checksum") });
    expect(existsSync(join(dir(), "config.json"))).toBe(true);
    expect(readdirSync(join(dir(), "onnx"))).toEqual([]);

    weights = "weights";
    await ensureModelFiles(model);
    expect(net.requests.filter((r) => r.path.endsWith("config.json"))).toHaveLength(1);
    expect(await isModelDownloaded(model)).toBe(true);
  });

  it("clears what a killed download left, but not one that is still running", async () => {
    mkdirSync(join(dir(), "onnx"), { recursive: true });
    const [old, running] = ["old", "running"].map((id) => join(dir(), "onnx", `model.onnx.${id}.part`));
    for (const path of [old, running]) writeFileSync(path, "half");
    const anHourAgo = Date.now() / 1000 - 3600;
    utimesSync(old, anHourAgo, anHourAgo);

    await ensureModelFiles(model);

    expect(readdirSync(join(dir(), "onnx")).sort()).toEqual(["model.onnx", "model.onnx.running.part"]);
  });

  it("does not go to the network when VIBE_NO_MODEL_DOWNLOAD is set", async () => {
    process.env.VIBE_NO_MODEL_DOWNLOAD = "1";
    await expect(ensureModelFiles(model)).rejects.toMatchObject({ kind: "unsupported" });
    expect(net.requests).toHaveLength(0);
  });
});
