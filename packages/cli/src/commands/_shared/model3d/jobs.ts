/**
 * 3D generation jobs at a provider: open it with the user's key, submit
 * pictures or a model to rig, follow the job, and save its files.
 * `vibe generate model`, `vibe generate rig`, the job refresh of
 * `vibe status`, and the job engine all go through here.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  createModel3dGenerator,
  isProviderError,
  model3dCostUsd,
  resolveModel3d,
  waitForJob,
  type Model3dFile,
  type Model3dGenerator,
  type Model3dJob,
  type Model3dJobState,
  type Model3dRequest,
  type ProviderErrorKind,
} from "@vibeframe/ai-providers";

import { detectFileMime } from "../../../execution/artifacts.js";
import { withTake, type TakeContext, type TakeRequest } from "../../../takes/record.js";
import { ApiKeyError, requireConfiguredApiKey } from "../../../utils/api-key.js";

/** Env var and display name of each 3D provider's key. */
export const MODEL3D_PROVIDER_ENV: Readonly<Record<string, string>> = { fal: "FAL_API_KEY" };
export const MODEL3D_PROVIDER_LABELS: Readonly<Record<string, string>> = { fal: "fal.ai" };
export const DEFAULT_MODEL3D_PROVIDER = "fal";

/** The image types every 3D model takes. */
export const MODEL3D_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** How long a waiting call polls before handing back the job to check later. */
const WAIT_TIMEOUT_MS = 15 * 60_000;

export async function openModel3dGenerator(provider: string, apiKey?: string): Promise<Model3dGenerator> {
  const envVar = MODEL3D_PROVIDER_ENV[provider];
  return createModel3dGenerator(provider, envVar ? await requireConfiguredApiKey(envVar, MODEL3D_PROVIDER_LABELS[provider], apiKey) : "");
}

/** The path a job's file is saved to: the output itself for the model, `<name>-walking.glb` beside it for a clip. */
export function model3dFilePath(output: string, name: Model3dFile["name"]): string {
  return name === "model" ? output : output.replace(/\.glb$/i, "") + `-${name}.glb`;
}

/** The clips a rigged model comes with, each saved beside it. */
const CLIPS = ["walking", "running"] as const;

export function model3dClipPaths(output: string): Array<{ name: (typeof CLIPS)[number]; path: string }> {
  return CLIPS.map((name) => ({ name, path: model3dFilePath(output, name) }));
}

export interface CollectedModel3d {
  state: Model3dJobState;
  /** The saved files, the model first; empty unless the job completed. */
  saved: Array<{ name: Model3dFile["name"]; path: string }>;
}

/**
 * Read a job, or wait for it, and save its files beside `output` once it
 * completed. Throws when the job or a file cannot be read or written; the
 * job itself is not lost, so calling again picks it up.
 */
export async function collectModel3dJob(
  generator: Model3dGenerator,
  job: Model3dJob,
  options: { output: string; wait?: boolean; waitTimeoutMs?: number; onProgress?: (state: Model3dJobState) => void },
): Promise<CollectedModel3d> {
  const read = () => generator.getModelJob(job);
  const state = options.wait ? await waitForJob(job, read, { timeoutMs: options.waitTimeoutMs ?? WAIT_TIMEOUT_MS, onProgress: options.onProgress }) : await read();
  if (state.status !== "completed") return { state, saved: [] };

  const files: Array<{ name: Model3dFile["name"]; path: string; bytes: Uint8Array }> = [];
  for (const file of state.files ?? []) {
    const { bytes, declaredBytes } = await generator.fetchModelFile(file);
    if (declaredBytes !== undefined && declaredBytes !== bytes.length) {
      throw new Error(`The download of the ${file.name} file stopped at ${bytes.length} of ${declaredBytes} bytes.`);
    }
    files.push({ name: file.name, path: resolve(model3dFilePath(options.output, file.name)), bytes });
  }
  await mkdir(dirname(resolve(options.output)), { recursive: true });
  for (const file of files) await writeFile(file.path, file.bytes);
  return { state, saved: files.map(({ name, path }) => ({ name, path })) };
}

/** A 3D request whose files are local paths, or http(s) URLs the provider reads itself. */
export interface RunModel3dOptions extends Model3dRequest {
  provider: string;
  apiKey?: string;
  /** Where to save the model. Without it the job is only submitted. */
  output?: string;
  waitTimeoutMs?: number;
  /** Called as soon as the provider accepts the job, so a crash while waiting does not lose it. */
  onSubmitted?: (job: Model3dJob) => void | Promise<void>;
  onProgress?: (state: Model3dJobState) => void;
  take: TakeContext;
}

export interface Model3dRun {
  /** `submitted`: the provider has the job and its result was not collected (yet). */
  status: "completed" | "submitted" | "failed";
  job?: Model3dJob;
  saved: CollectedModel3d["saved"];
  /** Why it failed, or why a submitted job could not be collected now. */
  error?: string;
  errorKind?: ProviderErrorKind;
}

function errorOf(error: unknown): { error: string; errorKind?: ProviderErrorKind } {
  if (isProviderError(error)) return { error: error.message, errorKind: error.kind };
  return { error: error instanceof Error ? error.message : String(error) };
}

async function fileInput<T extends string | undefined>(file: T): Promise<T | string> {
  if (file === undefined || /^https?:\/\//i.test(file)) return file;
  return `data:${await detectFileMime(file)};base64,${(await readFile(file)).toString("base64")}`;
}

/** The request with its local files as data URIs. */
async function providerRequest({ image, views, rigModel, rig, detail }: Model3dRequest, model: string): Promise<Model3dRequest> {
  return {
    model,
    rig,
    detail,
    image: await fileInput(image),
    ...(views ? { views: { left: await fileInput(views.left), back: await fileInput(views.back), right: await fileInput(views.right) } } : {}),
    ...(rigModel ? { rigModel: { ...rigModel, model: await fileInput(rigModel.model) } } : {}),
  };
}

/** Every file of a request, for its take. */
function takeInputs({ image, views, rigModel }: Model3dRequest): TakeRequest["inputs"] {
  const files = [
    { role: "image", path: image },
    { role: "left-image", path: views?.left },
    { role: "back-image", path: views?.back },
    { role: "right-image", path: views?.right },
    { role: "source", path: rigModel?.model },
  ] as const;
  return files.flatMap(({ role, path }) => (path === undefined ? [] : [{ role, path }]));
}

/** Submit one request once, and record its take. A missing key throws `ApiKeyError`; every other failure is in the result. */
export async function runModel3d(options: RunModel3dOptions): Promise<Model3dRun & { takeId?: string; takeError?: string }> {
  const { provider, rig, detail, rigModel } = options;
  const spec = resolveModel3d(provider, options);
  const inputs = takeInputs(options);
  const views = inputs.flatMap(({ role }) => (role === "left-image" || role === "back-image" || role === "right-image" ? [role.replace("-image", "")] : []));
  const run = async (): Promise<Model3dRun> => {
    let job: Model3dJob | undefined;
    let generator: Model3dGenerator;
    try {
      generator = await openModel3dGenerator(provider, options.apiKey);
      job = await generator.submitModel(await providerRequest(options, spec.id));
      await options.onSubmitted?.(job);
    } catch (error) {
      if (error instanceof ApiKeyError) throw error;
      return { status: "failed", job, saved: [], ...errorOf(error) };
    }
    if (options.output === undefined) return { status: "submitted", job, saved: [] };
    try {
      const { state, saved } = await collectModel3dJob(generator, job, { output: options.output, wait: true, waitTimeoutMs: options.waitTimeoutMs, onProgress: options.onProgress });
      if (state.status === "completed") return { status: "completed", job, saved };
      return { status: "failed", job, saved, error: state.error?.message ?? `The 3D job was ${state.status}.`, errorKind: state.error?.kind };
    } catch (error) {
      // The provider has the job, and may finish and bill it: it is not failed, only not collected.
      return { status: "submitted", job, saved: [], ...errorOf(error) };
    }
  };
  return withTake(
    options.take,
    {
      kind: "model",
      operation: "generate",
      prompt: "",
      params: { model: spec.id, rig, detail, views: views.length > 0 ? views : undefined, height: rigModel?.heightMeters, fingers: rigModel?.fingers },
      inputs,
    },
    run,
    (result) => ({
      reached: result.job !== undefined,
      status: result.status,
      provider,
      model: spec.id,
      session: result.job,
      outputs: result.saved.map((file) => file.path),
      ...(result.status === "failed" ? { error: { message: result.error ?? "3D generation failed", ...(result.errorKind ? { kind: result.errorKind } : {}) } } : {}),
      // A job the provider reports as failed is not billed; one it never confirmed may be.
      fallbackCost: () => {
        const usd = result.status === "failed" && result.errorKind !== "unconfirmed" ? 0 : model3dCostUsd(spec, options);
        return { usd: usd ?? 0, basis: "estimate" };
      },
    }),
  );
}
