import type { ReplaySample } from "./data/types";

export function positionAt(samples: ReplaySample[], time: number): ReplaySample | null {
  if (samples.length === 0) return null;
  if (time <= samples[0].t) return samples[0];
  for (let index = 1; index < samples.length; index += 1) {
    const right = samples[index];
    if (time <= right.t) {
      const left = samples[index - 1];
      const span = right.t - left.t;
      if (span <= 0) return right;
      const progress = (time - left.t) / span;
      return {
        t: time,
        u: left.u + (right.u - left.u) * progress,
        v: left.v + (right.v - left.v) * progress,
      };
    }
  }
  return samples[samples.length - 1];
}