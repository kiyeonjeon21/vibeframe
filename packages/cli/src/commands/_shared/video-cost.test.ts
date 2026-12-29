import { afterEach, describe, expect, it, vi } from "vitest";

const probed = vi.hoisted(() => [] as string[]);
vi.mock("../../utils/exec-safe.js", () => ({
  ffprobeDuration: async (file: string) => {
    probed.push(file);
    if (!file.endsWith("clip.mp4")) throw new Error("no such file");
    return 4;
  },
}));

import { referenceVideoSeconds } from "./video-cost.js";

afterEach(() => {
  probed.length = 0;
});

describe("referenceVideoSeconds", () => {
  it("adds up local files", async () => {
    expect(await referenceVideoSeconds(["a/clip.mp4", "/b/clip.mp4"])).toBe(8);
    expect(await referenceVideoSeconds(undefined)).toBeUndefined();
  });

  it("hands ffprobe only file paths, never a URL, a protocol or an option", async () => {
    for (const value of ["https://x.test/a", "rtmp://x.test/a", "concat:http://x.test/a", "-i"]) {
      expect(await referenceVideoSeconds([value])).toBe("unknown");
    }
    expect(probed.every((file) => file.startsWith("/"))).toBe(true);
  });
});
