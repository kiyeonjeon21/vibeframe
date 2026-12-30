import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { buildServerBundle } from "./build.js";

/**
 * Package the MCP server as an MCPB Desktop Extension (.mcpb).
 *
 * An .mcpb is a zip with manifest.json at the archive root; Claude Desktop
 * installs it via Settings → Extensions (drag & drop) and manages the server
 * lifecycle itself — no claude_desktop_config.json entry, no node/npx on the
 * user's machine (Desktop ships its own Node runtime for type "node").
 *
 * The extension runs from Desktop's install directory, so the bundle must be
 * self-contained (bundleHostDeps) and the user's workspace folder reaches the
 * server via the VIBE_MCP_WORKSPACE env mapping below. Local kokoro TTS ships
 * as a pruned WASM-only runtime under server/kokoro-runtime (see
 * stageModelRuntime) so free narration works with zero npm steps. Local
 * Whisper transcription runs on the same transformers.js build.
 */

const pkg = JSON.parse(readFileSync("package.json", "utf8"));

const stageRoot = resolve("dist-mcpb");
const stage = join(stageRoot, "stage");
rmSync(stageRoot, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

await buildServerBundle({ outDir: join(stage, "server"), bundleHostDeps: true });

stageModelRuntime(join(stage, "server", "kokoro-runtime"));

/**
 * Stage the engine of the local models (Kokoro speech, Whisper transcription)
 * so that it runs with no npm install: `findTransformers` in ai-providers
 * finds it through VIBE_KOKORO_RUNTIME below.
 *
 * Its Node build needs onnxruntime-node and sharp, native binaries that cannot
 * ship in one zip for every platform. The web build runs on onnxruntime-web
 * instead and has everything else inlined. "onnxruntime-web/webgpu", the
 * browser runtime it imports, leads here to onnxruntime-web's Node entry,
 * which runs on one WASM file.
 */
function stageModelRuntime(runtimeRoot) {
  // `require.resolve("<pkg>/package.json")` throws for packages whose exports
  // leave it out, so climb from the entry to the package.json with that name.
  const pkgDir = (name, from) => {
    let dir = dirname(createRequire(join(from, "package.json")).resolve(name));
    for (;;) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest) && readJson(manifest).name === name) return dir;
      if (dirname(dir) === dir) throw new Error(`package root not found for ${name}`);
      dir = dirname(dir);
    }
  };
  const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
  /** Copy `files` of a package, its license, and its package.json with `changes`. */
  const stagePackage = (name, dir, files, changes) => {
    const out = join(runtimeRoot, "node_modules", name);
    for (const file of [...files, "LICENSE"]) {
      if (existsSync(join(dir, file))) cpSync(join(dir, file), join(out, file), { recursive: true });
      else if (file !== "LICENSE") throw new Error(`${name} has no ${file} any more`);
    }
    writeFileSync(join(out, "package.json"), JSON.stringify({ ...readJson(join(dir, "package.json")), ...changes }, null, 2) + "\n");
  };

  const transformers = pkgDir("@huggingface/transformers", resolve("."));
  const ortWeb = pkgDir("onnxruntime-web", transformers);

  stagePackage("phonemizer", pkgDir("phonemizer", resolve(".")), ["dist/phonemizer.js", "dist/phonemizer.cjs"], {});
  stagePackage("onnxruntime-common", pkgDir("onnxruntime-common", ortWeb), ["dist"], {});
  const ortEntry = "dist/ort.node.min.mjs";
  stagePackage("onnxruntime-web", ortWeb, [ortEntry, "dist/ort-wasm-simd-threaded.mjs", "dist/ort-wasm-simd-threaded.wasm"], {
    exports: { ".": `./${ortEntry}`, "./webgpu": `./${ortEntry}` },
  });
  const webEntry = "dist/transformers.web.js";
  stagePackage("@huggingface/transformers", transformers, [webEntry], { main: `./${webEntry}`, exports: `./${webEntry}` });

  console.log(`Staged the WASM runtime of the local models at ${runtimeRoot}`);
}

// Extension icon — the square web logo (512x512 PNG, Desktop-recommended size).
copyFileSync(resolve("../../apps/web/public/logo-512.png"), join(stage, "icon.png"));

const manifest = {
  manifest_version: "0.3",
  name: "vibeframe",
  display_name: "VibeFrame",
  version: pkg.version,
  description: pkg.description,
  long_description:
    "VibeFrame, the media execution engine for humans and agents, in Claude Desktop: AI video generation " +
    "on your own provider keys, behind dry runs and cost caps. " +
    "Draft a storyboard, generate narration, backdrops, and video clips, author HTML/GSAP scenes " +
    "(scene_submit lets Claude write them in-chat), and render the result to MP4 - " +
    "all inside the workspace folder you pick below. Free local narration (Kokoro) and transcription (Whisper) are built in and need no " +
    "install; rendering requires Google Chrome and ffmpeg on this machine.",
  author: {
    name: "VibeFrame Contributors",
    url: "https://github.com/kiyeonjeon21/vibeframe",
  },
  repository: {
    type: "git",
    url: "https://github.com/kiyeonjeon21/vibeframe",
  },
  homepage: "https://github.com/kiyeonjeon21/vibeframe#mcp-integration",
  documentation: "https://github.com/kiyeonjeon21/vibeframe/blob/main/packages/mcp-server/README.md",
  support: "https://github.com/kiyeonjeon21/vibeframe/issues",
  icon: "icon.png",
  license: "MIT",
  keywords: pkg.keywords,
  // Directory requirement: URLs to policies covering external services that
  // handle user data (narration/image/video providers the user opts into).
  privacy_policies: ["https://vibeframe.ai/privacy"],
  server: {
    type: "node",
    entry_point: "server/index.js",
    mcp_config: {
      command: "node",
      args: ["${__dirname}/server/index.js"],
      env: {
        VIBE_MCP_WORKSPACE: "${user_config.workspace}",
        VIBE_KOKORO_RUNTIME: "${__dirname}/server/kokoro-runtime",
        ANTHROPIC_API_KEY: "${user_config.anthropic_api_key}",
        OPENAI_API_KEY: "${user_config.openai_api_key}",
        GOOGLE_API_KEY: "${user_config.google_api_key}",
        ELEVENLABS_API_KEY: "${user_config.elevenlabs_api_key}",
      },
    },
  },
  user_config: {
    workspace: {
      type: "directory",
      title: "Workspace folder",
      description:
        "Video projects are created here. A .env file in this folder (or any parent) is also loaded, " +
        "so API keys can live there instead of the fields below.",
      required: true,
      default: "${HOME}/VibeFrame",
    },
    anthropic_api_key: {
      type: "string",
      title: "Anthropic API key",
      description:
        "Optional. Used by the batch scene composer and storyboard revision. " +
        "Not needed when Claude authors scenes itself via scene_submit.",
      sensitive: true,
      required: false,
    },
    openai_api_key: {
      type: "string",
      title: "OpenAI API key",
      description: "Optional. Backdrop image generation.",
      sensitive: true,
      required: false,
    },
    google_api_key: {
      type: "string",
      title: "Google API key",
      description: "Optional. Gemini-backed generation and review.",
      sensitive: true,
      required: false,
    },
    elevenlabs_api_key: {
      type: "string",
      title: "ElevenLabs API key",
      description:
        "Optional. Premium narration voices and Scribe transcription (bundled Kokoro and Whisper are the free alternatives).",
      sensitive: true,
      required: false,
    },
  },
  compatibility: {
    platforms: ["darwin", "win32", "linux"],
    runtimes: {
      node: ">=20",
    },
  },
};

writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const outName = `vibeframe-${pkg.version}.mcpb`;
// zip from inside the stage so manifest.json sits at the archive root.
execFileSync("zip", ["-q", "-r", join("..", outName), "."], { cwd: stage, stdio: "inherit" });

const sizeMb = (statSync(join(stageRoot, outName)).size / 1024 / 1024).toFixed(1);
console.log(`MCPB bundle complete: dist-mcpb/${outName} (${sizeMb} MB)`);
