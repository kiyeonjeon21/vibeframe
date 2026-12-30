/** The part of Node's stream handle that `net.Socket` does not declare. */
interface BlockableStream {
  _handle?: { setBlocking?: (blocking: boolean) => unknown } | null;
}

/**
 * Makes writes to stdout and stderr finish before the next statement runs.
 *
 * On macOS, writes to a pipe are asynchronous, so `process.exit()` right after
 * a long JSON error dropped everything past the pipe's buffer (8 KB when the
 * caller runs Node 20). On Linux they are already synchronous.
 */
export function makeOutputBlocking(): void {
  for (const stream of [process.stdout, process.stderr] as BlockableStream[]) {
    stream._handle?.setBlocking?.(true);
  }
}
