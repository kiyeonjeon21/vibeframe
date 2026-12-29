import { spawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { encodeFloatWav } from "./wav.js";
import type { KokoroFactory, KokoroLoadOptions, KokoroModel } from "./runtime-types.js";

/**
 * Runs kokoro-js in a child process.
 *
 * Its native engine (onnxruntime-node) aborts the process that loaded it when
 * that process calls `process.exit()` or dies of an uncaught error, replacing
 * the exit code with 134, and its phonemizer installs global error handlers.
 * In a child neither can reach VibeFrame. A worker thread is not enough: it
 * still aborts when the process exits in the middle of an inference.
 *
 * The child's program is a string because the CLI and the MCP server ship as
 * single-file bundles, with no second module to point `node` at.
 */
const CHILD_PROGRAM = `
let KokoroTTS, model;
const plain = (value) => JSON.parse(JSON.stringify(value ?? {}));
const handlers = {
  async import({ entry }) {
    ({ KokoroTTS } = await import(entry));
    if (!KokoroTTS) throw new Error("kokoro-js has no KokoroTTS export");
  },
  async load({ modelId, options }) {
    model = await KokoroTTS.from_pretrained(modelId, {
      ...options,
      progress_callback: (event) => process.connected && process.send({ progress: plain(event) }),
    });
  },
  async generate({ text, options }) {
    const speech = await model.generate(text, options);
    return { audio: speech.audio, sampling_rate: speech.sampling_rate };
  },
};
process.on("message", async ({ id, method, params }) => {
  let reply;
  try {
    reply = { id, result: await handlers[method](params) };
  } catch (error) {
    reply = { id, error: { message: error?.message ?? String(error), code: error?.code } };
  }
  if (process.connected) process.send(reply);
});
// The parent is gone. SIGKILL skips the native teardown that aborts.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
`;

interface ChildReply {
  id?: number;
  result?: unknown;
  error?: { message: string; code?: string };
  progress?: unknown;
}

interface PendingCall {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/** Enough of the child's stderr to explain why it died. */
const STDERR_TAIL_CHARS = 2000;

/**
 * Start a child and import kokoro-js from `entryUrl` in it. Rejects with the
 * import's own error (its `code` included) when kokoro-js cannot load there.
 *
 * The child stays up for later calls but never keeps this process alive on its
 * own. `onClosed` reports that a working child died and a new one is needed.
 */
export async function openKokoroChild(entryUrl: string, onClosed: () => void): Promise<KokoroFactory> {
  const child = spawn(process.execPath, ["--input-type=module", "--eval", CHILD_PROGRAM], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    // Structured clone, so audio samples cross as a Float32Array.
    serialization: "advanced",
    windowsHide: true,
  });
  const pending = new Map<number, PendingCall>();
  let nextId = 0;
  let stderrTail = "";
  let closed: Error | undefined;
  let onProgress: ((event: unknown) => void) | undefined;

  const close = (reason: string): void => {
    if (closed) return;
    const detail = stderrTail.trim();
    closed = new Error(`${reason}${detail ? `: ${detail}` : ""}`);
    onClosed();
    for (const call of pending.values()) call.reject(closed);
    pending.clear();
  };

  child.stderr?.setEncoding("utf8").on("data", (text: string) => {
    stderrTail = (stderrTail + text).slice(-STDERR_TAIL_CHARS);
  });
  child.on("error", (error) => close(`The Kokoro process failed (${error.message})`));
  // "close" follows the end of stderr, so the reason is complete.
  child.on("close", (code, signal) => close(`The Kokoro process stopped (${signal ?? `exit code ${code}`})`));
  child.on("message", (message) => {
    const reply = message as ChildReply;
    if (reply.id === undefined) {
      onProgress?.(reply.progress);
      return;
    }
    const call = pending.get(reply.id);
    if (!call) return;
    pending.delete(reply.id);
    if (pending.size === 0) setKeepsParentAlive(child, false);
    if (reply.error) call.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
    else call.resolve(reply.result);
  });

  /** Drop a child that never became usable; its caller already has the error. */
  const discard = (error: Error): void => {
    closed = error;
    child.kill("SIGKILL");
  };

  const call = <T>(method: string, params: Record<string, unknown>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(closed);
      const id = nextId++;
      pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      setKeepsParentAlive(child, true);
      // A failed send means the child is going away; "close" rejects the call.
      child.send({ id, method, params }, () => {});
    });

  try {
    await call("import", { entry: entryUrl });
  } catch (error) {
    discard(error as Error);
    throw error;
  }

  return {
    async from_pretrained(modelId: string, options: KokoroLoadOptions = {}): Promise<KokoroModel> {
      const { progress_callback, ...plainOptions } = options;
      onProgress = progress_callback;
      try {
        await call("load", { modelId, options: plainOptions });
      } catch (error) {
        discard(error as Error);
        throw error;
      } finally {
        onProgress = undefined;
      }
      return {
        async generate(text, voiceOptions) {
          const speech = await call<{ audio: Float32Array; sampling_rate: number }>("generate", {
            text,
            options: voiceOptions,
          });
          return {
            ...speech,
            toWav: () => new Uint8Array(encodeFloatWav(speech.audio, speech.sampling_rate)).buffer,
          };
        },
      };
    },
  };
}

function setKeepsParentAlive(child: ChildProcess, keep: boolean): void {
  const handles = [child, child.channel, child.stderr as Socket | null];
  for (const handle of handles) {
    if (keep) handle?.ref();
    else handle?.unref();
  }
}
