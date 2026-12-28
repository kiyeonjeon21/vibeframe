/**
 * The parts of glTF Transform and meshoptimizer the model edit uses, loaded
 * only when a model is edited. They are named here, in static imports, so the
 * bundler drops the rest: importing `@gltf-transform/functions` as a whole
 * pulls in `sharp`, a native module the CLI does not install.
 */

export { Logger, NodeIO } from "@gltf-transform/core";
export { ALL_EXTENSIONS } from "@gltf-transform/extensions";
export { simplify, weld } from "@gltf-transform/functions";
export { MeshoptDecoder, MeshoptSimplifier } from "meshoptimizer";
