import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";

import { ProviderError } from "../shared/errors.js";

/** One file of a model, pinned by content. */
export interface ModelFile {
  path: string;
  bytes: number;
  sha256: string;
}

/** A Hugging Face model at one exact revision. */
export interface PinnedModel {
  /** Catalog provider id, for errors. */
  provider: string;
  /** What people call it ("Whisper small"). */
  label: string;
  repo: string;
  revision: string;
  files: readonly ModelFile[];
}

/** Progress of a first-use download, over all of the model's files. */
export interface ModelDownloadEvent {
  label: string;
  loadedBytes: number;
  totalBytes: number;
}

/**
 * Where VibeFrame keeps local models: `VIBEFRAME_MODEL_DIR`, else a directory
 * per user, so an upgrade of the package or the extension keeps them.
 */
export function modelRoot(): string {
  return process.env.VIBEFRAME_MODEL_DIR?.trim() || join(homedir(), ".cache", "vibeframe", "models");
}

/** The model's directory name under {@link modelRoot}. A new revision gets a new one. */
export function modelDirName(model: PinnedModel): string {
  return `${model.repo.split("/").pop()}-${model.revision.slice(0, 8)}`;
}

export function modelBytes(model: PinnedModel): number {
  return model.files.reduce((sum, file) => sum + file.bytes, 0);
}

/** Files that still have to be downloaded. A file only gets its final name once its content is checked. */
async function missingFiles(model: PinnedModel): Promise<ModelFile[]> {
  const dir = join(modelRoot(), modelDirName(model));
  const present = await Promise.all(
    model.files.map(async (file) => (await stat(join(dir, file.path)).catch(() => undefined))?.size === file.bytes)
  );
  return model.files.filter((_, i) => !present[i]);
}

export async function isModelDownloaded(model: PinnedModel): Promise<boolean> {
  return (await missingFiles(model)).length === 0;
}

/** Make sure every file of the model is on disk, downloading what is missing. */
export async function ensureModelFiles(
  model: PinnedModel,
  onProgress?: (event: ModelDownloadEvent) => void
): Promise<void> {
  const missing = await missingFiles(model);
  if (missing.length === 0) return;

  const totalBytes = missing.reduce((sum, file) => sum + file.bytes, 0);
  if (process.env.VIBE_NO_MODEL_DOWNLOAD) {
    throw new ProviderError({
      kind: "unsupported",
      provider: model.provider,
      message: `${model.label} is not downloaded, and VIBE_NO_MODEL_DOWNLOAD is set. Unset it to download ${megabytes(totalBytes)} to ${modelRoot()}.`,
    });
  }
  let loadedBytes = 0;
  const report = (bytes: number) => {
    loadedBytes += bytes;
    onProgress?.({ label: model.label, loadedBytes, totalBytes });
  };
  report(0);
  for (const file of missing) await downloadFile(model, file, report);
}

export function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6)} MB`;
}

/** A download writes all the time; a partial file this old belongs to a process that was killed. */
const ABANDONED_MS = 10 * 60_000;

async function removeAbandonedPartials(target: string): Promise<void> {
  const dir = dirname(target);
  for (const name of await readdir(dir)) {
    if (!name.startsWith(`${basename(target)}.`) || !name.endsWith(".part")) continue;
    const path = join(dir, name);
    const modified = (await stat(path).catch(() => undefined))?.mtimeMs;
    if (modified !== undefined && Date.now() - modified > ABANDONED_MS) await rm(path, { force: true });
  }
}

async function downloadFile(model: PinnedModel, file: ModelFile, report: (bytes: number) => void): Promise<void> {
  const target = join(modelRoot(), modelDirName(model), file.path);
  const partial = `${target}.${randomUUID()}.part`;
  const failed = (kind: "network" | "provider", reason: string) =>
    new ProviderError({
      kind,
      provider: model.provider,
      message: `Could not download ${model.label} (${file.path}): ${reason}. Files already downloaded are kept, so running the command again continues.`,
    });

  await mkdir(dirname(target), { recursive: true });
  await removeAbandonedPartials(target);
  try {
    const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${file.path}`;
    const response = await fetch(url).catch((error: Error) => {
      throw failed("network", error.message);
    });
    if (!response.ok || !response.body) throw failed("provider", `HTTP ${response.status}`);

    const hash = createHash("sha256");
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        report(chunk.length);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as ReadableStream), measure, createWriteStream(partial)).catch(
      (error: Error) => {
        throw failed("network", error.message);
      }
    );
    if (hash.digest("hex") !== file.sha256) throw failed("provider", "the content does not match the expected checksum");
    await rename(partial, target);
  } finally {
    await rm(partial, { force: true });
  }
}
