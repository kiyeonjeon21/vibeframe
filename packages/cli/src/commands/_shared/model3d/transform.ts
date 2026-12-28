/**
 * The parts of glTF Transform and meshoptimizer the model edit uses, loaded
 * only when a model is edited. They are named here, in static imports, so the
 * bundler drops the rest: importing `@gltf-transform/functions` as a whole
 * pulls in `sharp`, a native module the CLI does not install.
 */

import { Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";

export { ALL_EXTENSIONS };
export { simplify, weld } from "@gltf-transform/functions";
export { MeshoptSimplifier } from "meshoptimizer";

export const QUIET = new Logger(Logger.Verbosity.SILENT);

/** A silent GLB reader and writer that knows every extension and reads meshopt compression. */
export async function glbIo(): Promise<NodeIO> {
  await MeshoptDecoder.ready;
  return new NodeIO()
    .setLogger(QUIET)
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder });
}
