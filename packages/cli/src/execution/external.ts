/**
 * What the job engine needs from an async operation, whatever it makes: a
 * request the provider accepts, a handle to poll and cancel it with, and
 * the files to collect when it is done.
 *
 * An operation gives the engine two things: a plan (`ExternalPlan`, from
 * preparing the request) that submits it, and a client (`ExternalJobs`,
 * from `openExternalJobs`) that follows an accepted job. The client is
 * opened again from the stored handle, so a job outlives the process that
 * submitted it.
 */

import type { ProviderErrorKind, VideoJob, VideoJobState } from "@vibeframe/ai-providers";

import type { Artifact, OperationId } from "./contract.js";
import { openModelJobs } from "./model-generate.js";
import { openVideoJobs } from "./video-generate.js";

/** A provider's job as plain JSON: enough to poll, cancel, or download from another process. */
export type ExternalHandle = VideoJob;

/** One file of a finished job, with what the server declared about its bytes. */
export interface ExternalFile {
  bytes: Uint8Array;
  /** The type the operation says the file is, used when the request named no output path. */
  mimeType: string;
  declaredBytes?: number;
  /** Lowercase hex. */
  declaredSha256?: string;
}

export interface ExternalJobState extends Pick<VideoJobState, "status" | "error" | "usage"> {
  /** Download the finished job's files, the main one first. Called only when `status` is `completed`. */
  download(): Promise<ExternalFile[]>;
}

/** The accepted jobs of one provider, opened with one workspace's key. */
export interface ExternalJobs {
  /** Read a job's current state. Throws `ProviderError` only when the state cannot be read. */
  poll(handle: ExternalHandle): Promise<ExternalJobState>;
  /** Stop a queued or running job. Absent when the provider has no cancel API. */
  cancel?(handle: ExternalHandle): Promise<void>;
}

/** How a submit ended. No `error` means the provider accepted it. */
export interface ExternalSubmission {
  takeId?: string;
  error?: string;
  errorKind?: ProviderErrorKind;
}

/** A checked async request: what the engine needs to price and submit it. */
export interface ExternalPlan {
  provider: string;
  /** Catalog id of the model the job runs on. */
  model: string;
  /** Absolute path the finished main file is also copied to, when the request named one. */
  output?: string;
  /** The MIME type the output's extension promises. */
  outputMimeType?: string;
  /** The files the request reads, hashed when it was prepared; the job's receipt lists them. */
  inputs: Artifact[];
  /**
   * What the request is expected to cost in USD, priced from the catalog;
   * undefined when the catalog cannot price it. Opens no connection. Rejects
   * with the ProviderError a provider that meters its submissions would
   * refuse the request with.
   */
  expectedCostUsd(): Promise<number | undefined>;
  /** Send the request once and record its take. `onAccepted` runs as soon as the provider returns the job. */
  submit(onAccepted: (handle: ExternalHandle) => Promise<void>): Promise<ExternalSubmission>;
}

/** The jobs of `operation` at `provider`, opened with the key the workspace `cwd` resolves to. */
export async function openExternalJobs(operation: string, provider: string, cwd: string): Promise<ExternalJobs> {
  switch (operation as OperationId) {
    case "video.generate":
      return openVideoJobs(provider, cwd);
    case "model.generate":
    case "model.rig":
      return openModelJobs(provider, cwd);
    default:
      throw new Error(`${operation} is not an async operation.`);
  }
}
