import { describe, expect, it } from "vitest";
import { positionAt } from "./replay";

describe("replay interpolation", () => {
  const samples = [
    { t: 0, u: 0.2, v: 0.4 },
    { t: 10, u: 0.8, v: 0.6 },
  ];

  it("interpolates normalized coordinates between samples", () => {
    expect(positionAt(samples, 5)).toEqual({ t: 5, u: 0.5, v: 0.5 });
  });

  it("holds the nearest known endpoint outside the sample interval", () => {
    expect(positionAt(samples, -1)).toEqual(samples[0]);
    expect(positionAt(samples, 20)).toEqual(samples[1]);
  });

  it("returns null for tracks without positions", () => {
    expect(positionAt([], 1)).toBeNull();
  });
});