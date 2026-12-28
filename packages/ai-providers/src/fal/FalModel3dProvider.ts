import { ProviderError } from "../shared/errors.js";
import { fetchDeclaredBytes } from "../shared/http.js";
import type { Model3dFile, Model3dGenerator, Model3dJob, Model3dJobState, Model3dRequest } from "../model3d/contract.js";
import { resolveModel3d } from "../model3d/registry.js";
import type { VideoDownload } from "../video/contract.js";
import { FalQueue } from "./queue.js";

/** What differs between fal's 3D models: the input each takes and where its GLB is in the output. */
interface Adapter {
  /** `urls` are the request's files as fal reads them, in the order of `sourcesOf`. */
  input(urls: string[], request: Model3dRequest): Record<string, unknown>;
  files(output: Record<string, unknown>): Array<{ name: Model3dFile["name"]; url: string | undefined }>;
}

/** The first of `values` that is a fal file, preferring one that says it is a GLB. */
function glbUrl(...values: unknown[]): string | undefined {
  const files = values.filter((value): value is { url: string; file_name?: string; content_type?: string } => typeof (value as { url?: unknown } | null)?.url === "string" && (value as { url: string }).url !== "");
  const isGlb = (file: (typeof files)[number]) => file.content_type === "model/gltf-binary" || /\.glb$/i.test(file.file_name ?? "") || /\.glb(\?|$)/i.test(file.url);
  return (files.find(isGlb) ?? files[0])?.url;
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** The files of a request: the model to rig, or its pictures as front, left, back, right, without a gap for one that is not there. */
function sourcesOf({ image, views, rigModel }: Model3dRequest): string[] {
  return (rigModel ? [rigModel.model] : [image, views?.left, views?.back, views?.right]).filter((source) => source !== undefined);
}

const tripoDetail = (request: Model3dRequest) => (request.detail ? { geometry_quality: "detailed", texture_quality: "detailed" } : {});

/** Tripo's `model_mesh` may be an FBX; `model_urls` names the format. */
const tripoFiles: Adapter["files"] = (output) => {
  const urls = record(output.model_urls);
  return [{ name: "model", url: glbUrl(urls.glb, urls.pbr_model, output.model_mesh) }];
};

/** Meshy's rigged character, and the same character with each clip. */
const meshyRiggedFiles: Adapter["files"] = (output) => {
  const clips = record(output.basic_animations);
  return [
    { name: "model", url: glbUrl(output.rigged_character_glb) },
    { name: "walking", url: glbUrl(clips.walking_glb) },
    { name: "running", url: glbUrl(clips.running_glb) },
  ];
};

/** By catalog id, which is the fal endpoint. */
const ADAPTERS: Readonly<Record<string, Adapter>> = {
  "fal-ai/trellis": {
    input: ([image_url]) => ({ image_url }),
    files: (output) => [{ name: "model", url: glbUrl(output.model_mesh) }],
  },
  "tripo3d/h3.5/image-to-3d": {
    input: ([image_url], request) => ({ image_url, ...tripoDetail(request) }),
    files: tripoFiles,
  },
  "tripo3d/h3.5/multiview-to-3d": {
    // fal documents the order, but not how to mark a view that is missing between two others.
    input: (image_urls, request) => ({ image_urls, ...tripoDetail(request) }),
    files: tripoFiles,
  },
  "meshy/v7.5/image-to-3d": {
    input: ([image_url], request) => ({
      image_url,
      target_formats: ["glb"],
      // Rigging needs the remesh phase. An A-pose separates the limbs from the body.
      ...(request.rig ? { enable_rigging: true, should_remesh: true, pose_mode: "a-pose" } : {}),
    }),
    files: (output) => (glbUrl(output.rigged_character_glb) ? meshyRiggedFiles(output) : [{ name: "model", url: glbUrl(output.model_glb) }]),
  },
  "fal-ai/meshy/rigging": {
    input: ([model_url], { rigModel }) => ({ model_url, height_meters: rigModel?.heightMeters, include_fingers: rigModel?.fingers === true }),
    files: meshyRiggedFiles,
  },
};

/** 3D models from images, and skeletons for finished ones, on fal.ai. The queue, uploads and errors are `FalQueue`'s. */
export class FalModel3dProvider implements Model3dGenerator {
  readonly id = "fal";
  private readonly queue: FalQueue;

  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError({ kind: "auth", provider: "fal", message: "fal.ai API key not configured. Set FAL_API_KEY in .env." });
    this.queue = new FalQueue(this.id, apiKey);
  }

  async submitModel(request: Model3dRequest): Promise<Model3dJob> {
    if ((request.image === undefined) === (request.rigModel === undefined)) {
      throw new ProviderError({ kind: "invalid-request", provider: this.id, message: "A 3D request needs an image to make a model from, or a model to rig, and not both." });
    }
    const model = resolveModel3d(this.id, request).id;
    const adapter = this.adapter(model);
    const urls: string[] = [];
    for (const source of sourcesOf(request)) urls.push(await this.queue.publicUrl(source));
    return {
      provider: this.id,
      id: await this.queue.submit(model, adapter.input(urls, request)),
      model,
      submittedAt: new Date().toISOString(),
    };
  }

  async getModelJob(job: Model3dJob): Promise<Model3dJobState> {
    const adapter = this.adapter(job.model);
    const state = await this.queue.poll(job.model, job.id);
    if (state.status !== "completed") return state;
    const files = adapter.files(record(state.output)).filter((file): file is Model3dFile => file.url !== undefined);
    if (files[0]?.name !== "model") {
      return { status: "failed", error: new ProviderError({ kind: "provider", provider: this.id, message: `fal finished request ${job.id} without a 3D model file.` }).toJSON() };
    }
    return { status: "completed", files };
  }

  async cancelModelJob(job: Model3dJob): Promise<void> {
    this.adapter(job.model);
    await this.queue.cancel(job.model, job.id);
  }

  fetchModelFile(file: Model3dFile): Promise<VideoDownload> {
    return fetchDeclaredBytes(this.id, file.url);
  }

  private adapter(model: string): Adapter {
    const adapter = ADAPTERS[model];
    if (!adapter) throw new ProviderError({ kind: "invalid-request", provider: this.id, message: `No 3D model "${model}" is known on fal.` });
    return adapter;
  }
}
