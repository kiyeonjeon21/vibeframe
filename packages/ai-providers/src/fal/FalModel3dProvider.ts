import { ProviderError } from "../shared/errors.js";
import { fetchDeclaredBytes } from "../shared/http.js";
import type { Model3dFile, Model3dGenerator, Model3dJob, Model3dJobState, Model3dRequest } from "../model3d/contract.js";
import { resolveModel3d } from "../model3d/registry.js";
import type { VideoDownload } from "../video/contract.js";
import { FalQueue } from "./queue.js";

/** What differs between fal's 3D models: the input each takes and where its GLB is in the output. */
interface Adapter {
  input(imageUrl: string, request: Model3dRequest): Record<string, unknown>;
  files(output: Record<string, unknown>): Array<{ name: Model3dFile["name"]; url: string | undefined }>;
}

/** The first of `values` that is a fal file, preferring one that says it is a GLB. */
function glbUrl(...values: unknown[]): string | undefined {
  const files = values.filter((value): value is { url: string; file_name?: string; content_type?: string } => typeof (value as { url?: unknown } | null)?.url === "string" && (value as { url: string }).url !== "");
  const isGlb = (file: (typeof files)[number]) => file.content_type === "model/gltf-binary" || /\.glb$/i.test(file.file_name ?? "") || /\.glb(\?|$)/i.test(file.url);
  return (files.find(isGlb) ?? files[0])?.url;
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** By catalog id, which is the fal endpoint. */
const ADAPTERS: Readonly<Record<string, Adapter>> = {
  "fal-ai/trellis": {
    input: (image_url) => ({ image_url }),
    files: (output) => [{ name: "model", url: glbUrl(output.model_mesh) }],
  },
  "tripo3d/h3.5/image-to-3d": {
    input: (image_url) => ({ image_url }),
    // `model_mesh` may be an FBX; `model_urls` names the format.
    files: (output) => {
      const urls = record(output.model_urls);
      return [{ name: "model", url: glbUrl(urls.glb, urls.pbr_model, output.model_mesh) }];
    },
  },
  "meshy/v7.5/image-to-3d": {
    input: (image_url, request) => ({
      image_url,
      target_formats: ["glb"],
      // Rigging needs the remesh phase. An A-pose separates the limbs from the body.
      ...(request.rig ? { enable_rigging: true, should_remesh: true, pose_mode: "a-pose" } : {}),
    }),
    files: (output) => {
      const clips = record(output.basic_animations);
      return [
        { name: "model", url: glbUrl(output.rigged_character_glb) ?? glbUrl(output.model_glb) },
        { name: "walking", url: glbUrl(clips.walking_glb) },
        { name: "running", url: glbUrl(clips.running_glb) },
      ];
    },
  },
};

/** 3D models from an image, on fal.ai. The queue, uploads and errors are `FalQueue`'s. */
export class FalModel3dProvider implements Model3dGenerator {
  readonly id = "fal";
  private readonly queue: FalQueue;

  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError({ kind: "auth", provider: "fal", message: "fal.ai API key not configured. Set FAL_API_KEY in .env." });
    this.queue = new FalQueue(this.id, apiKey);
  }

  async submitModel(request: Model3dRequest): Promise<Model3dJob> {
    const model = resolveModel3d(this.id, request).id;
    const imageUrl = await this.queue.publicUrl(request.image);
    return {
      provider: this.id,
      id: await this.queue.submit(model, this.adapter(model).input(imageUrl, request)),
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
