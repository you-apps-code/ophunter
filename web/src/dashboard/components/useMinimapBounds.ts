import { useEffect, useState } from "react";
import { alphaBounds } from "../../data/insights";
import type { NormalizedBounds } from "../../data/insights";

const boundsBySource = new Map<string, NormalizedBounds | null>();
const maximumCanvasEdge = 512;

export function useMinimapBounds(minimap: string | null): NormalizedBounds | null {
  const [result, setResult] = useState<{ source: string | null; bounds: NormalizedBounds | null }>({ source: null, bounds: null });

  useEffect(() => {
    if (!minimap) {
      setResult({ source: null, bounds: null });
      return;
    }
    if (boundsBySource.has(minimap)) {
      setResult({ source: minimap, bounds: boundsBySource.get(minimap) ?? null });
      return;
    }
    if (typeof Image === "undefined" || typeof document === "undefined") return;

    let active = true;
    const image = new Image();
    image.onload = () => {
      let bounds: NormalizedBounds | null = null;
      try {
        const scale = Math.min(1, maximumCanvasEdge / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (context) {
          context.drawImage(image, 0, 0, width, height);
          bounds = alphaBounds(context.getImageData(0, 0, width, height).data, width, height, 1);
        }
      } catch {
        bounds = null;
      }
      boundsBySource.set(minimap, bounds);
      if (active) setResult({ source: minimap, bounds });
    };
    image.onerror = () => {
      boundsBySource.set(minimap, null);
      if (active) setResult({ source: minimap, bounds: null });
    };
    image.src = `/data/${minimap}`;

    return () => {
      active = false;
      image.onload = null;
      image.onerror = null;
    };
  }, [minimap]);

  return result.source === minimap ? result.bounds : null;
}