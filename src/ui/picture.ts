/**
 * Pictures, on this device only: opened, turned the right way up, made smaller
 * and written again. Drawing a photo again also leaves behind what the camera
 * wrote next to it, like the place and the time.
 *
 * The drawing follows Ordpool GlobalBoost's resizer. The search for the best
 * file under a limit is in core/mint/resize.ts, where it can be tested.
 */
import type { Content } from '../core/mint/content';
import { fitBytes, fitEdge, type PictureFormat, type PictureOptions, type Size } from '../core/mint/resize';

export interface Picture extends Size {
  image: HTMLImageElement;
  /** Something shows through. */
  clear: boolean;
}

/** Phones give up on canvases larger than this. */
const MAX_PIXELS = 16_000_000;

export function openPicture(c: Content): Promise<Picture> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([c.bytes as BlobPart], { type: c.type }));
    const image = new Image();
    image.onload = () => {
      // Once decoded the picture no longer needs its address, but some browsers decode late.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      const size = { width: image.naturalWidth || 1200, height: image.naturalHeight || 1200 };
      resolve({ image, ...size, clear: /png|webp|gif|avif|svg/.test(c.type) && isClear(image, size) });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This browser cannot open that picture. Save it as a JPG or PNG and try again.'));
    };
    image.src = url;
  });
}

function canvas(s: Size): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = s.width;
  c.height = s.height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('This browser has no room to work on that picture. Close a few tabs and try again.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return [c, ctx];
}

function isClear(image: HTMLImageElement, size: Size): boolean {
  const s = fitEdge(size, 64);
  const [, ctx] = canvas(s);
  ctx.drawImage(image, 0, 0, s.width, s.height);
  const { data } = ctx.getImageData(0, 0, s.width, s.height);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

/** Large reductions go down in halves, which keeps fine lines cleaner. */
function draw(p: Picture, to: Size): HTMLCanvasElement {
  let src: CanvasImageSource = p.image;
  let [w, h] = [p.width, p.height];
  while (to.width < w / 2 && to.height < h / 2) {
    // Straight to a size this device can hold, then halve.
    const s = Math.min(0.5, Math.sqrt(MAX_PIXELS / (w * h)));
    const half = { width: Math.max(to.width, Math.round(w * s)), height: Math.max(to.height, Math.round(h * s)) };
    const [c, ctx] = canvas(half);
    ctx.drawImage(src, 0, 0, half.width, half.height);
    [src, w, h] = [c, half.width, half.height];
  }
  const [c, ctx] = canvas(to);
  ctx.drawImage(src, 0, 0, to.width, to.height);
  return c;
}

const write = (c: HTMLCanvasElement, type: PictureFormat, quality: number): Promise<Blob | null> =>
  // A browser that cannot write a format quietly writes PNG instead.
  new Promise((resolve) => c.toBlob((b) => resolve(b && b.type === type ? b : null), type, quality));

let webp: Promise<boolean> | null = null;
/** Safari reads WebP but does not write it. */
const writesWebp = () => (webp ??= write(canvas({ width: 2, height: 2 })[0], 'image/webp', 0.8).then((b) => !!b));

export interface Redrawn extends Size {
  content: Content;
  /** False: even the smallest attempt is over the limit. */
  fits: boolean;
}

/** Draws a picture again within the given limits, in the smallest format this browser can write. */
export async function redraw(p: Picture, o: PictureOptions): Promise<Redrawn> {
  const type: PictureFormat = (await writesWebp()) ? 'image/webp' : p.clear ? 'image/png' : 'image/jpeg';
  const found = await fitBytes(
    async (scale, quality) => {
      const to = fitEdge(p, o.maxEdge, scale);
      const blob = await write(draw(p, to), type, quality);
      if (!blob) throw new Error('This browser could not save the picture. Try a smaller one.');
      return { size: blob.size, blob, to };
    },
    { quality: o.quality, lossy: type !== 'image/png', maxBytes: o.maxBytes },
  );
  return { content: { bytes: new Uint8Array(await found.result.blob.arrayBuffer()), type }, ...found.result.to, fits: found.fits };
}
