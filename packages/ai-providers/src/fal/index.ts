export * from "./FalProvider.js";

import { defineProvider } from "../define-provider.js";

defineProvider({
  id: "seedance",
  label: "Seedance 2.0",
  displayName: "Seedance 2.0",
  gateway: "fal.ai",
  models: ["seedance-2.0", "seedance-2.0-fast"],
  capabilities: ["text-to-video", "image-to-video", "reference-to-video", "native-audio"],
  apiKey: "fal",
  kinds: ["video"],
  resolverPriority: { video: 1 },
  commandsUnlocked: [
    "generate video -p seedance (Seedance 2.0 via fal.ai — default since v0.57)",
    "generate video -p seedance --seedance-model fast (lower-latency variant)",
    "generate video -p seedance -i <image> (image-to-video)",
    "generate video -p seedance --ref-images <images...> (reference-to-video)",
  ],
});

defineProvider({
  id: "fal",
  label: "fal.ai",
  displayName: "3D models",
  gateway: "fal.ai",
  models: ["trellis", "tripo", "meshy"],
  capabilities: ["image-to-3d"],
  apiKey: "fal",
  kinds: ["model"],
  resolverPriority: { model: 1 },
  commandsUnlocked: ["generate model (3D model from an image)", "generate rig (skeleton for a 3D model)"],
});
