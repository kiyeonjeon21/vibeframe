import { describe, expect, it } from "vitest";

import { cameraAt, clipTimeAt, moveAt, type CameraKey } from "./timeline.js";

const keys: CameraKey[] = [
  { time: 1, position: [0, 0, 10], target: [0, 0, 0] },
  { time: 3, position: [10, 0, 10], target: [0, 2, 0], fov: 55, ease: "linear" },
  { time: 4, position: [10, 0, 0], target: [0, 2, 0], fov: 55 },
];

describe("a stage's timeline", () => {
  it("holds the first and last camera keys and moves between them", () => {
    expect(cameraAt(keys, 0)).toEqual({ position: [0, 0, 10], target: [0, 0, 0], fov: 35 });
    expect(cameraAt(keys, 2)).toEqual({ position: [5, 0, 10], target: [0, 1, 0], fov: 45 });
    expect(cameraAt(keys, 3).position).toEqual([10, 0, 10]);
    expect(cameraAt(keys, 99).position).toEqual([10, 0, 0]);
  });

  it("eases into a key, slowly at both ends by default", () => {
    expect(cameraAt(keys, 3.25).position[2]).toBeCloseTo(10 - 10 * 0.15625);
    expect(cameraAt([keys[0], { ...keys[1], ease: "in" }], 2).position[0]).toBeCloseTo(2.5);
    expect(cameraAt([keys[0], { ...keys[1], ease: "out" }], 2).position[0]).toBeCloseTo(7.5);
  });

  it("moves and turns a model", () => {
    const path = [{ time: 0, position: [0, 0, 0] as [number, number, number] }, { time: 2, position: [0, 0, 4] as [number, number, number], rotation: [0, 90, 0] as [number, number, number], ease: "linear" as const }];
    expect(moveAt(path, 1)).toEqual({ position: [0, 0, 2], rotation: [0, 45, 0] });
  });

  it("loops a clip, or holds its end", () => {
    expect(clipTimeAt({ name: "walk" }, 2, 5)).toBe(1);
    expect(clipTimeAt({ name: "walk", offset: 0.5, speed: 2 }, 2, 0.5)).toBe(1.5);
    expect(clipTimeAt({ name: "fall", loop: false }, 2, 5)).toBe(2);
    expect(clipTimeAt({ name: "still" }, 0, 5)).toBe(0);
  });
});
