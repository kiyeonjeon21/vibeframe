import { spawn } from "node:child_process";
import type { Socket } from "node:net";
import { Worker } from "node:worker_threads";

/**
 * Runs a local model (Kokoro speech, Whisper transcription) in a child process.
 *
 * Their native engine (onnxruntime-node) aborts the process that loaded it
 * when that process calls `process.exit()` or dies of an uncaught error,
 * replacing the exit code with 134, and kokoro-js's phonemizer installs global
 * error handlers. In a child neither can reach VibeFrame. A worker thread is
 * not enough: it still aborts when the process exits in the middle of an
 * inference.
 *
 * What the child runs is an ES module in a string, because the CLI and the MCP
 * server ship as single-file bundles, with no second module to point `node`
 * at. Its default export takes `progress` and returns the methods:
 *
 *     export default (progress) => ({ async load(params) {...} })
 */
export type ModelProgram = string;

/** The methods of a {@link ModelProgram}, wherever it runs. */
export interface ModelHost {
  call<T>(method: string, params: Record<string, unknown>): Promise<T>;
  /** Receives what the program passes to `progress`. */
  onProgress?: (event: unknown) => void;
  /** Stop a host that is no longer wanted; its calls reject with `reason`. */
  close(reason: Error): void;
}

const moduleUrl = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

/** The host's own code, given `send` and `receive`: answers calls with the program's methods. */
const answerCalls = (program: ModelProgram) => `
const { default: create } = await import(${JSON.stringify(moduleUrl(program))});
const methods = create((event) => send({ progress: JSON.parse(JSON.stringify(event ?? {})) }));
receive(async ({ id, method, params }) => {
  try {
    send({ id, result: await methods[method](params) });
  } catch (error) {
    send({ id, error: { message: error?.message ?? String(error), code: error?.code } });
  }
});
`;

const inChild = (program: ModelProgram) => `
const send = (message) => process.connected && process.send(message);
const receive = (answer) => process.on("message", answer);
// The parent is gone. SIGKILL skips the native teardown that aborts.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
${answerCalls(program)}`;

const inWorker = (program: ModelProgram) => `
import { parentPort } from "node:worker_threads";
const send = (message) => parentPort.postMessage(message);
const receive = (answer) => parentPort.on("message", answer);
${answerCalls(program)}`;

interface HostReply {
  id?: number;
  result?: unknown;
  error?: { message: string; code?: string };
  progress?: unknown;
}

interface PendingCall {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

export interface ModelHostOptions {
  /** Names the process in errors ("Kokoro"). */
  label: string;
  /** The host died or went idle by itself, so a new host is needed. Not called after `close()`. */
  onClosed: () => void;
  /** End the host after this long without a call, to give its memory back. Default: keep it. */
  idleMs?: number;
}

/** Where a program runs: a child process or a worker thread. */
interface Channel {
  send(message: unknown): void;
  /** Whether it may keep this process alive. */
  keepAlive(keep: boolean): void;
  kill(): void;
}

interface ChannelEvents {
  onReply(reply: HostReply): void;
  /** It ended by itself. */
  onEnd(reason: string): void;
}

/** Enough of a child's stderr to explain why it died. */
const STDERR_TAIL_CHARS = 2000;

/**
 * Run the program in a child process. The child stays up for later calls but
 * never keeps this process alive on its own.
 */
export function openModelProcess(program: ModelProgram, options: ModelHostOptions): ModelHost {
  return openHost(options, ({ onReply, onEnd }) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", inChild(program)], {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      // Structured clone, so audio samples cross as a Float32Array.
      serialization: "advanced",
      windowsHide: true,
    });
    let stderrTail = "";
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      stderrTail = (stderrTail + text).slice(-STDERR_TAIL_CHARS);
    });
    const detail = () => (stderrTail.trim() ? `: ${stderrTail.trim()}` : "");
    child.on("error", (error) => onEnd(`failed (${error.message})${detail()}`));
    // "close" follows the end of stderr, so the reason is complete.
    child.on("close", (code, signal) => onEnd(`stopped (${signal ?? `exit code ${code}`})${detail()}`));
    child.on("message", (message) => onReply(message as HostReply));
    const handles = [child, child.channel, child.stderr as Socket | null];
    return {
      // A failed send means the child is going away; "close" rejects the call.
      send: (message) => void child.send(message as object, () => {}),
      keepAlive: (keep) => handles.forEach((handle) => (keep ? handle?.ref() : handle?.unref())),
      kill: () => void child.kill("SIGKILL"),
    };
  });
}

/**
 * Run the program in a worker thread, for hosts with no Node to spawn: under
 * Electron (the Claude Desktop extension host) `process.execPath` is the app
 * itself. Safe for WASM engines.
 */
export function openModelWorker(program: ModelProgram, options: ModelHostOptions): ModelHost {
  return openHost(options, ({ onReply, onEnd }) => {
    const worker = new Worker(new URL(moduleUrl(inWorker(program))), { stdout: true, stderr: true });
    worker.on("error", (error) => onEnd(`failed: ${error.message}`));
    worker.on("exit", (code) => onEnd(`stopped (exit code ${code})`));
    worker.on("message", (message) => onReply(message as HostReply));
    return {
      send: (message) => worker.postMessage(message),
      keepAlive: (keep) => (keep ? worker.ref() : worker.unref()),
      kill: () => void worker.terminate(),
    };
  });
}

function openHost(options: ModelHostOptions, open: (events: ChannelEvents) => Channel): ModelHost {
  const pending = new Map<number, PendingCall>();
  let nextId = 0;
  let closed: Error | undefined;
  let idleTimer: NodeJS.Timeout | undefined;

  const end = (reason: Error): void => {
    closed = reason;
    clearTimeout(idleTimer);
    for (const call of pending.values()) call.reject(reason);
    pending.clear();
  };

  const channel = open({
    onEnd(reason) {
      if (closed) return;
      options.onClosed();
      end(new Error(`The ${options.label} process ${reason}`));
    },
    onReply(reply) {
      if (reply.id === undefined) {
        host.onProgress?.(reply.progress);
        return;
      }
      const call = pending.get(reply.id);
      if (!call) return;
      pending.delete(reply.id);
      if (pending.size === 0) rest();
      if (reply.error) call.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
      else call.resolve(reply.result);
    },
  });

  const host: ModelHost = {
    call: <T>(method: string, params: Record<string, unknown>) =>
      new Promise<T>((resolve, reject) => {
        if (closed) return reject(closed);
        clearTimeout(idleTimer);
        const id = nextId++;
        pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
        channel.keepAlive(true);
        channel.send({ id, method, params });
      }),
    close(reason) {
      end(reason);
      channel.kill();
    },
  };

  /** Nothing to do: let the process exit, and end the host if that lasts. */
  function rest(): void {
    channel.keepAlive(false);
    if (options.idleMs === undefined) return;
    idleTimer = setTimeout(() => {
      options.onClosed();
      host.close(new Error(`The ${options.label} process was idle and has ended`));
    }, options.idleMs);
    idleTimer.unref();
  }

  return host;
}
