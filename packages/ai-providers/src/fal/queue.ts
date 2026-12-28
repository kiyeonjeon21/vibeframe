import { ApiError, createFalClient, type StorageClient } from "@fal-ai/client";

import { ProviderError, classifyProviderError, type ProviderErrorInfo } from "../shared/errors.js";
import { parseErrorBody, providerRequest } from "../shared/http.js";

const QUEUE_URL = "https://queue.fal.run";

/** What one request to a fal model is doing. `output` is the model's own JSON. */
export type FalJobState =
  | { status: "queued" | "processing" | "cancelled" }
  | { status: "failed"; error: ProviderErrorInfo }
  | { status: "completed"; output: unknown };

/**
 * fal's queue, shared by every model we run there: submit, poll, cancel, and
 * upload of local inputs. What a model takes and returns belongs to the
 * provider that uses this.
 *
 * Requests go through `providerRequest`, not fal's client: the client resends
 * a submit up to four times after a 5xx, with no way to turn that off, and
 * each can start a paid job. Uploads stay with the client, because fal
 * documents no HTTP API for them.
 */
export class FalQueue {
  private readonly storage: StorageClient;

  /** `provider` is the id errors carry, e.g. `seedance`. */
  constructor(
    private readonly provider: string,
    private readonly apiKey: string
  ) {
    // The client keeps the `fetch` it is made with. Looking it up per call keeps
    // uploads on the fake network in tests, whenever this object was made.
    this.storage = createFalClient({ credentials: apiKey, fetch: (input, init) => globalThis.fetch(input, init) }).storage;
  }

  /** Start a paid job and return its request ID. */
  async submit(endpoint: string, input: Record<string, unknown>): Promise<string> {
    const response = await this.request(`/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const queued = (await response.json().catch(() => undefined)) as { request_id?: string } | undefined;
    if (!queued?.request_id) {
      throw new ProviderError({
        kind: "unconfirmed",
        provider: this.provider,
        message: "fal accepted the request without a request ID, so it may be running and billed.",
      });
    }
    return queued.request_id;
  }

  /** Throws only when the state could not be read; a job that failed is a state. */
  async poll(endpoint: string, requestId: string): Promise<FalJobState> {
    const path = requestPath(endpoint, requestId);
    const status = (await (await this.request(`${path}/status`)).json()) as { status?: string; error?: string; error_type?: string };
    if (status.status === "IN_QUEUE") return { status: "queued" };
    if (status.status !== "COMPLETED") return { status: "processing" };

    // fal reports a failed or cancelled job as COMPLETED too, with `error` set.
    if (status.error_type === "client_cancelled") return { status: "cancelled" };
    if (status.error) {
      return {
        status: "failed",
        error: classifyProviderError({ provider: this.provider, message: status.error, code: status.error_type }).toJSON(),
      };
    }
    let response: Response;
    try {
      response = await this.request(path);
    } catch (error) {
      // A rejected job (e.g. the 422 likeness filter) surfaces when its
      // result is read: the job failed, the read did not.
      if (error instanceof ProviderError && !error.retryable) return { status: "failed", error: error.toJSON() };
      throw error;
    }
    return { status: "completed", output: await response.json() };
  }

  /** Best effort: a job in progress may still finish. */
  async cancel(endpoint: string, requestId: string): Promise<void> {
    await this.request(`${requestPath(endpoint, requestId)}/cancel`, { method: "PUT" });
  }

  /** The URL to give a model for an input: an http(s) URL as it is, a data URI after uploading it to fal storage for an hour. */
  async publicUrl(value: string): Promise<string> {
    if (/^https?:\/\//.test(value)) return value;
    const file = dataUriToBlob(value);
    if (!file) {
      throw new ProviderError({ kind: "invalid-request", provider: this.provider, message: "fal needs a file as an http(s) URL or a data URI." });
    }
    try {
      return await this.storage.upload(file, { lifecycle: { expiresIn: "1h" } });
    } catch (error) {
      if (error instanceof ApiError) {
        const { message, code } = parseFalError(JSON.stringify(error.body) ?? "");
        throw classifyProviderError({ provider: this.provider, status: error.status, code, message: `fal storage upload -> ${error.status}: ${message}` });
      }
      throw new ProviderError({ kind: "network", provider: this.provider, message: `fal storage upload failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = { ...init.headers, Authorization: `Key ${this.apiKey}` };
    return providerRequest(this.provider, `${QUEUE_URL}${path}`, { ...init, headers }, { parseError: parseFalError });
  }
}

/** A request's path. fal addresses requests by app, the first two segments of the endpoint (three for `workflows/` and `comfy/`). */
function requestPath(endpoint: string, requestId: string): string {
  const segments = endpoint.split("/");
  const app = segments.slice(0, segments[0] === "workflows" || segments[0] === "comfy" ? 3 : 2).join("/");
  return `/${app}/requests/${encodeURIComponent(requestId)}`;
}

/** The message, and as the code fal's documented error `type` (e.g. `content_policy_violation`), the field to branch on. */
function parseFalError(body: string): { message: string; code?: string } {
  const parsed = parseErrorBody(body);
  try {
    const detail = (JSON.parse(body) as { detail?: unknown } | null)?.detail;
    const type = Array.isArray(detail) ? detail.find((item) => typeof item?.type === "string")?.type : undefined;
    return { ...parsed, code: type ?? parsed.code };
  } catch {
    return parsed;
  }
}

function dataUriToBlob(value: string): Blob | undefined {
  const match = /^data:([^;,]+)?(?:;[^;,]+=[^;,]+)*(;base64)?,(.*)$/s.exec(value);
  if (!match) return undefined;
  const [, type = "application/octet-stream", base64, payload] = match;
  const bytes = base64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf-8");
  // fal's client names an upload after its MIME type, which makes a GLB a `.gltf`.
  if (type === "model/gltf-binary") return new File([new Uint8Array(bytes)], "model.glb", { type });
  return new Blob([new Uint8Array(bytes)], { type });
}
