/**
 * The contract for making a 3D model from images, or a rigged model from a
 * finished one. Like video, a request starts a job that is polled until its
 * files can be downloaded.
 */

import type { ProviderErrorInfo } from "../shared/errors.js";
import type { VideoDownload, VideoJob, VideoJobState } from "../video/contract.js";

/** Pictures of the same object from its other sides, each as an http(s) URL or a data URI. Left and right are the object's own. */
export interface Model3dViews {
  left?: string;
  back?: string;
  right?: string;
}

/** A finished model to give a humanoid skeleton. */
export interface Model3dRigSource {
  /** The GLB, as an http(s) URL or a data URI. */
  model: string;
  /** How tall the character is, in meters. */
  heightMeters: number;
  /** Give the hands finger bones. */
  fingers?: boolean;
}

/** Takes either `image`, with its options, or `rigModel`. */
export interface Model3dRequest {
  /** The image to model, as an http(s) URL or a data URI; the front when there are `views`. */
  image?: string;
  /** More sides of the object. Only for models with a several-views endpoint in the catalog. */
  views?: Model3dViews;
  /** Catalog model ID or alias; the provider's default when omitted. */
  model?: string;
  /** Add a humanoid skeleton, with walking and running clips. Only for models whose catalog entry prices `rig`. */
  rig?: boolean;
  /** Ask for detailed geometry and textures. Only for models whose catalog entry prices `detail`. */
  detail?: boolean;
  /** Rig this model instead of making one from `image`. */
  rigModel?: Model3dRigSource;
}

/** An accepted job as plain JSON, the same handle a video job has. */
export type Model3dJob = VideoJob;

/** One GLB of a finished job. */
export interface Model3dFile {
  /** `model` is what was asked for; a rigged model also comes as `walking` and `running`, each with that clip. */
  name: "model" | "walking" | "running";
  url: string;
}

export interface Model3dJobState {
  status: VideoJobState["status"];
  /** Why the job failed; set when `failed`. */
  error?: ProviderErrorInfo;
  /** Set once `completed`; `model` first. */
  files?: Model3dFile[];
}

export interface Model3dGenerator {
  readonly id: string;
  /** Start a generation. Throws `ProviderError` when the provider refuses it. */
  submitModel(request: Model3dRequest): Promise<Model3dJob>;
  /** Read a job's current state. Throws `ProviderError` only when the state cannot be read. */
  getModelJob(job: Model3dJob): Promise<Model3dJobState>;
  /** Stop a queued or running job; best effort. */
  cancelModelJob(job: Model3dJob): Promise<void>;
  /** Download a finished job's file, with the size and digest the server declared. */
  fetchModelFile(file: Model3dFile): Promise<VideoDownload>;
}
