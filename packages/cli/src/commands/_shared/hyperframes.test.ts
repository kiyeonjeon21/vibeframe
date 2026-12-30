import { describe, expect, it } from "vitest";

import { describeLoadError, loadHyperframes } from "./hyperframes.js";

describe("loadHyperframes", () => {
  it("loads the renderer", async () => {
    expect((await loadHyperframes()).runHyperframeLint).toBeTypeOf("function");
  });

  it("names a missing package and how to get it back", () => {
    const missing = Object.assign(new Error("Cannot find package 'esbuild' imported from /x/index.js"), { code: "ERR_MODULE_NOT_FOUND" });
    expect(describeLoadError(missing)).toMatchObject({ message: expect.stringMatching(/"esbuild" is missing.*npm install -g @vibeframe\/cli/) });
    const other = new Error("boom");
    expect(describeLoadError(other)).toBe(other);
  });
});
