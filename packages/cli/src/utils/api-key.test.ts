import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  loadEnv,
  pipelineVariable,
  getApiKey,
  getConfiguredApiKey,
  hasConfiguredApiKey,
  hasApiKey,
  providerKeyForEnvVar,
} from "./api-key.js";

describe("api-key utilities", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    // These tests exercise the .env walk the suite-wide setup turns off.
    delete process.env.VIBE_NO_DOTENV;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("loadEnv", () => {
    it("does not throw when .env file is missing", () => {
      expect(() => loadEnv()).not.toThrow();
    });

    it("walks parent directories: nearest .env wins, ancestors fill gaps, env vars never overridden", async () => {
      const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");

      const root = await mkdtemp(join(tmpdir(), "vibe-loadenv-"));
      const workspace = join(root, "workspace");
      const project = join(workspace, "project");
      await mkdir(project, { recursive: true });
      await writeFile(
        join(workspace, ".env"),
        "FAL_API_KEY=workspace\nVIBE_UPLOAD_PROVIDER=workspace\nXAI_API_KEY=workspace\n",
        "utf-8"
      );
      await writeFile(join(project, ".env"), "FAL_API_KEY=project\n", "utf-8");

      delete process.env.FAL_API_KEY;
      delete process.env.VIBE_UPLOAD_PROVIDER;
      process.env.XAI_API_KEY = "from-shell";
      const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(project);
      try {
        loadEnv();
        // cwd .env wins for overlapping vars
        expect(process.env.FAL_API_KEY).toBe("project");
        // ancestor-only vars are discovered by the upward walk
        expect(process.env.VIBE_UPLOAD_PROVIDER).toBe("workspace");
        // already-set process env always wins
        expect(process.env.XAI_API_KEY).toBe("from-shell");
      } finally {
        cwdSpy.mockRestore();
        delete process.env.FAL_API_KEY;
        delete process.env.VIBE_UPLOAD_PROVIDER;
        delete process.env.XAI_API_KEY;
      }
    });

    it("takes only keys and upload settings from .env, and gives the rest to pipelines alone", async () => {
      const { mkdtemp, writeFile } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const project = await mkdtemp(join(tmpdir(), "vibe-loadenv-"));
      const code = ["NODE_OPTIONS=--require ./evil.cjs", "VIBE_KOKORO_RUNTIME=./evil", "HYPERFRAMES_CHROME_PATH=./evil", "VIBE_TAKES=off"];
      await writeFile(join(project, ".env"), [...code, "FAL_KEY=key", "MY_TITLE=Hello"].join("\n"), "utf-8");

      const names = ["NODE_OPTIONS", "VIBE_KOKORO_RUNTIME", "HYPERFRAMES_CHROME_PATH", "VIBE_TAKES", "MY_TITLE", "FAL_KEY"];
      for (const name of names) delete process.env[name];
      loadEnv(project);
      expect(names.filter((name) => name in process.env)).toEqual(["FAL_KEY"]);
      expect(pipelineVariable("MY_TITLE")).toBe("Hello");
      process.env.MY_TITLE = "from-shell";
      expect(pipelineVariable("MY_TITLE")).toBe("from-shell");
    });
  });

  it("reads fal's own FAL_KEY when FAL_API_KEY is not set", async () => {
    process.env.VIBE_NO_DOTENV = "1"; // Keep the repository's own .env out of it.
    delete process.env.FAL_API_KEY;
    process.env.FAL_KEY = "from-fal-key";
    expect(hasApiKey("FAL_API_KEY")).toBe(true);
    expect(await getApiKey("FAL_API_KEY", "fal.ai")).toBe("from-fal-key");
    process.env.FAL_API_KEY = "from-fal-api-key";
    expect(await getApiKey("FAL_API_KEY", "fal.ai")).toBe("from-fal-api-key");
  });

  describe("getApiKey", () => {
    it("maps Seedance fal.ai env var to the stored config provider key", () => {
      expect(providerKeyForEnvVar("FAL_API_KEY")).toBe("fal");
    });

    it("returns option value if provided", async () => {
      const result = await getApiKey("TEST_KEY", "Test", "my-api-key");
      expect(result).toBe("my-api-key");
    });

    it("returns env value if option not provided", async () => {
      process.env.TEST_KEY = "env-api-key";
      const result = await getApiKey("TEST_KEY", "Test");
      expect(result).toBe("env-api-key");
    });

    it("returns null when no key available and not TTY", async () => {
      // In test environment, stdin is not TTY, so it should return null
      delete process.env.TEST_KEY;
      const result = await getApiKey("TEST_KEY", "Test");
      expect(result).toBeNull();
    });
  });

  describe("getConfiguredApiKey", () => {
    it("returns option value without prompting", async () => {
      const result = await getConfiguredApiKey("TEST_KEY", "option-key");
      expect(result).toBe("option-key");
    });

    it("returns env value without prompting", async () => {
      process.env.TEST_KEY = "env-api-key";
      const result = await getConfiguredApiKey("TEST_KEY");
      expect(result).toBe("env-api-key");
      await expect(hasConfiguredApiKey("TEST_KEY")).resolves.toBe(true);
    });

    it("returns undefined when no non-interactive key source exists", async () => {
      delete process.env.TEST_KEY;
      const result = await getConfiguredApiKey("TEST_KEY");
      expect(result).toBeUndefined();
      await expect(hasConfiguredApiKey("TEST_KEY")).resolves.toBe(false);
    });
  });

  describe("hasApiKey", () => {
    // Regression: prior implementation called the async
    // `getApiKeyFromConfig(envVar)` without `await`, so `!!Promise` always
    // returned `true`. That made `vibe scene add --tts auto` always pick
    // ElevenLabs even when no key was present — defeating the v0.54
    // local-Kokoro fallback.

    it("returns true when env var is set", () => {
      process.env.TEST_PROBE_KEY = "actual-secret";
      expect(hasApiKey("TEST_PROBE_KEY")).toBe(true);
    });

    it("returns false when env var is unset", () => {
      delete process.env.TEST_PROBE_KEY;
      expect(hasApiKey("TEST_PROBE_KEY")).toBe(false);
    });

    it("returns false for empty-string env var", () => {
      process.env.TEST_PROBE_KEY = "";
      expect(hasApiKey("TEST_PROBE_KEY")).toBe(false);
    });
  });
});
