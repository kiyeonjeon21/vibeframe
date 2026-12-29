import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Node arguments that run the CLI from its source, from any directory. `npx
 * tsx` downloads tsx when the working directory is not in the repository.
 */
export const SOURCE_CLI_ARGS = [
  createRequire(import.meta.url).resolve("tsx/cli"),
  fileURLToPath(new URL("../index.ts", import.meta.url)),
];
