import { describe, expect, it } from "vitest";

import { framePasses } from "./samples.js";

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

describe("framePasses", () => {
  it("draws a single pass from the middle of everything", () => {
    expect(framePasses(1)).toEqual([{ pixel: [0, 0], lens: [0, 0], shutter: 0, sky: [0.5, 0.5], light: [0, 0] }]);
  });

  it.each([2, 8, 12, 32, 64, 210, 256])("is the same every time, in range and centered for %i passes", (count) => {
    const passes = framePasses(count);
    expect(framePasses(count)).toEqual(passes);
    expect(passes).toHaveLength(count);
    for (const { pixel, lens, shutter, sky, light } of passes) {
      for (const v of [...pixel, shutter]) expect(Math.abs(v)).toBeLessThanOrEqual(0.5);
      for (const point of [lens, light]) expect(Math.hypot(...point)).toBeLessThanOrEqual(1);
      for (const v of sky) expect(v >= 0 && v < 1).toBe(true);
    }
    expect(mean(passes.map((pass) => pass.shutter))).toBeCloseTo(0);
    // Every point of the lens, the light and the sky is used once.
    for (const key of ["lens", "light", "sky"] as const) expect(new Set(passes.map((pass) => pass[key].join())).size).toBe(count);
  });

  it("does not move the lens together with the shutter or the sky", () => {
    const passes = framePasses(64);
    const together = (a: number[], b: number[]) => {
      const [x, y] = [mean(a), mean(b)];
      const spread = (v: number[], m: number) => Math.sqrt(mean(v.map((n) => (n - m) ** 2)));
      return Math.abs(mean(a.map((v, i) => (v - x) * (b[i] - y))) / (spread(a, x) * spread(b, y)));
    };
    const radius = passes.map((pass) => Math.hypot(...pass.lens));
    expect(together(radius, passes.map((pass) => pass.shutter))).toBeLessThan(0.3);
    expect(together(radius, passes.map((pass) => pass.sky[0]))).toBeLessThan(0.3);
  });
});
