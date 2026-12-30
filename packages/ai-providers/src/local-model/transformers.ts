import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import nodePath, { dirname, join, sep, type PlatformPath } from "node:path";
import { pathToFileURL } from "node:url";

import { ProviderError } from "../shared/errors.js";
import { modelRoot } from "./model-files.js";
import { openModelProcess, openModelWorker, type ModelHost, type ModelHostOptions } from "./model-host.js";

/**
 * The engine both local models run on, at the exact version we checked. The
 * Whisper program corrects the word times of this version, so a change here
 * needs a new measurement (.agents/references/providers/whisper-local.md).
 */
export const TRANSFORMERS_VERSION = "4.3.2";
export const PHONEMIZER_VERSION = "1.2.1";

export interface TransformersRuntime {
  /** URL of the module to import. */
  entry: string;
  /** Set for the web build, which runs on WASM. */
  wasmPaths?: string;
  /** URL of phonemizer (eSpeak NG), which Kokoro needs. */
  phonemizer?: string;
}

/**
 * Whether `file` is somewhere in `folder`. The two may be spelled
 * differently: with a symbolic link on the way, or on Windows with other
 * slashes, as Claude Desktop writes the extension's folder.
 */
export function isInsideFolder(folder: string, file: string, path: PlatformPath = nodePath): boolean {
  const real = (name: string) => {
    try {
      return realpathSync.native(name);
    } catch {
      return name;
    }
  };
  const way = path.relative(real(folder), real(file));
  return way !== "" && way !== ".." && !way.startsWith(".." + path.sep) && !path.isAbsolute(way);
}

/** The version of the package whose `dist/` holds `entry`. */
function packageVersion(entry: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(dirname(entry), "..", "package.json"), "utf8")) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/**
 * Find transformers.js at our version: in this install, then the
 * workspace's, then the WASM build inside the Claude Desktop extension
 * (`VIBE_KOKORO_RUNTIME`).
 */
export function findTransformers(
  provider: string,
  label: string,
  alternative: string,
  bundled = process.env.VIBE_KOKORO_RUNTIME?.trim(),
  origins = [import.meta.url, join(process.cwd(), "package.json"), ...(bundled ? [join(bundled, "package.json")] : [])]
): TransformersRuntime {
  for (const origin of origins) {
    const require = createRequire(origin);
    const resolve = (name: string): string | undefined => {
      try {
        return require.resolve(name);
      } catch {
        return undefined;
      }
    };
    const path = resolve("@huggingface/transformers");
    if (!path || packageVersion(path) !== TRANSFORMERS_VERSION) continue;
    const phonemizer = resolve("phonemizer");
    return {
      entry: pathToFileURL(path).href,
      ...(phonemizer ? { phonemizer: pathToFileURL(phonemizer).href } : {}),
      ...(bundled && isInsideFolder(bundled, path)
        ? { wasmPaths: pathToFileURL(join(bundled, "node_modules", "onnxruntime-web", "dist") + sep).href }
        : {}),
    };
  }
  throw new ProviderError({
    kind: "unsupported",
    provider,
    message:
      `${label} is unavailable: its engine (@huggingface/transformers ${TRANSFORMERS_VERSION}) is not installed. ` +
      `Install it with \`npm i @huggingface/transformers@${TRANSFORMERS_VERSION} phonemizer@${PHONEMIZER_VERSION}\` in your workspace folder, or ${alternative}.`,
  });
}

/**
 * Start a model program and have it load its model. It runs in a child
 * process, but the WASM build runs in a worker thread: it starts threads of
 * its own, which fails in a child whose code came from a string.
 */
export async function openModel(
  program: string,
  runtime: TransformersRuntime,
  model: Record<string, unknown>,
  options: ModelHostOptions
): Promise<ModelHost> {
  const open = runtime.wasmPaths || process.versions.electron ? openModelWorker : openModelProcess;
  const host = open(program, options);
  try {
    await host.call("load", { ...runtime, root: modelRoot(), ...model });
  } catch (error) {
    host.close(error as Error);
    throw error;
  }
  return host;
}

/**
 * Source for a model program: `openTransformers({ entry, root, wasmPaths })`
 * imports the engine and points it at the files under `root`. Those are
 * already on disk, checked against their pinned hashes, so it never goes to
 * the network.
 */
export const OPEN_TRANSFORMERS = `
import { readFile } from "node:fs/promises";
async function openTransformers({ entry, root, wasmPaths }) {
  // The web build only runs on WASM, and reads whole files, outside Node.
  if (wasmPaths) Object.defineProperty(process, "release", { value: { name: "wasm" } });
  const module = await import(entry);
  const tf = module.env ? module : module.default;
  const { env } = tf;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.localModelPath = root;
  if (wasmPaths) {
    env.backends.onnx.wasm.wasmPaths = wasmPaths;
    env.useWasmCache = false;
    // The web build has no file access of its own.
    env.useCustomCache = true;
    env.customCache = {
      match: (path) => readFile(path).then((bytes) => new Response(bytes), () => undefined),
      put: async () => {},
    };
  }
  return tf;
}
`;
