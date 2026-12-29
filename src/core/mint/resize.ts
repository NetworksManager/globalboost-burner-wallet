/**
 * Working a picture down to a size that is cheap to keep on a chain. The rules
 * and the search are those of Ordpool GlobalBoost's resizer
 * (frontend/src/lib/imageResize.ts), which come from the BSTY Paper Wallet's
 * art loader: never enlarge, cap the longest side, then lower the quality, and
 * only then the size, until the file fits. The drawing is in ui/picture.ts.
 */

export type PictureFormat = 'image/webp' | 'image/jpeg' | 'image/png';
export interface Size {
  width: number;
  height: number;
}

export interface PictureOptions {
  /** Longest side of the result in pixels. */
  maxEdge: number;
  /** 0.05 to 1. PNG ignores it. */
  quality: number;
  /** The file must not get larger than this. */
  maxBytes: number;
}

export type SizeId = 'small' | 'standard' | 'large';
/** What most people need, without a number in sight. */
export const SIZES: Record<SizeId, PictureOptions & { label: string }> = {
  small: { label: 'Small', maxEdge: 640, quality: 0.74, maxBytes: 60_000 },
  standard: { label: 'Standard', maxEdge: 1200, quality: 0.82, maxBytes: 160_000 },
  large: { label: 'Large', maxEdge: 1800, quality: 0.88, maxBytes: 380_000 },
};

const px = (n: number) => Math.max(1, Math.round(n));

/** Size of the result. `scale` (at most 1) shrinks it further to meet a byte limit. */
export function fitEdge(source: Size, maxEdge: number, scale = 1): Size {
  const s = Math.min(1, Math.max(1, maxEdge) / Math.max(source.width, source.height)) * scale;
  return { width: px(source.width * s), height: px(source.height * s) };
}

export interface Fitted<T> {
  result: T;
  scale: number;
  quality: number;
  /** False when even the smallest attempt is over the limit. */
  fits: boolean;
}

/** The best version within a byte limit: the asked quality, then the highest lower one that fits, then a smaller picture. */
export async function fitBytes<T extends { size: number }>(encode: (scale: number, quality: number) => Promise<T>, o: { quality: number; lossy: boolean; maxBytes: number }): Promise<Fitted<T>> {
  const floor = Math.min(o.quality, 0.4);
  let smallest: Omit<Fitted<T>, 'fits'> | null = null;
  let scale = 1;
  for (let round = 0; round < 12; round++) {
    const first = await encode(scale, o.quality);
    if (first.size <= o.maxBytes) return { result: first, scale, quality: o.quality, fits: true };
    let low = { result: first, scale, quality: o.quality };
    if (o.lossy && floor < o.quality) {
      low = { result: await encode(scale, floor), scale, quality: floor };
      if (low.result.size <= o.maxBytes) {
        // The lowest quality fits. Look for the highest that still does.
        let best = low;
        let [lo, hi] = [floor, o.quality];
        for (let i = 0; i < 5 && hi - lo > 0.03; i++) {
          const quality = (lo + hi) / 2;
          const result = await encode(scale, quality);
          if (result.size <= o.maxBytes) [best, lo] = [{ result, scale, quality }, quality];
          else hi = quality;
        }
        return { ...best, fits: true };
      }
    }
    if (!smallest || low.result.size < smallest.result.size) smallest = low;
    // Bytes follow the pixel count, so aim the next size at the limit with a margin.
    const next = scale * Math.min(0.9, Math.sqrt(o.maxBytes / low.result.size) * 0.95);
    if (next < 0.05) break;
    scale = next;
  }
  return { ...smallest!, fits: false };
}
