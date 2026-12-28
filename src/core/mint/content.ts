/**
 * What can be put into an inscription, and what is worth knowing about it
 * before it is there for good. No network, no React.
 */
import { encodeCbor } from '../cbor';
import { text } from '../crypto';
import { bytesLabel } from '../format';

/** Largest content: a transaction may weigh 400,000 units, and Ordpool's own tool stops here too. */
export const MAX_CONTENT = 380_000;
/** From here on the review says that this is a lot. */
export const LARGE_CONTENT = 100_000;
/**
 * Title and description must fit one push. Longer metadata is split over
 * repeated tags, which ord-globalboost counts as a mistake: the inscription
 * would get a negative number there.
 */
export const MAX_METADATA = 520;
export const MAX_TITLE = 80;
export const TEXT_TYPE = 'text/plain;charset=utf-8';

export interface Content {
  bytes: Uint8Array;
  type: string;
}

export const textContent = (words: string): Content => ({ bytes: text.enc(words), type: TEXT_TYPE });

const BY_NAME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml',
  txt: TEXT_TYPE, md: 'text/markdown;charset=utf-8', html: 'text/html;charset=utf-8', htm: 'text/html;charset=utf-8', json: 'application/json',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf', glb: 'model/gltf-binary',
};

/** The type viewers will go by: what the browser says, or what the name says. Text always says which alphabet it is in. */
export function typeOf(name: string, type: string): string {
  const t = type.toLowerCase().trim() || BY_NAME[name.split('.').pop()?.toLowerCase() ?? ''] || 'application/octet-stream';
  return /^text\/[\w.+-]+$/.test(t) ? `${t};charset=utf-8` : t;
}

const TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(\s*;\s*[\w-]+=[\w.+-]+)*$/i;
/** Why content cannot be inscribed, or null when it can. */
export function whyNotMintable(c: Content | null): string | null {
  if (!c || c.bytes.length === 0) return 'Add a picture, a few words or a file first.';
  if (c.bytes.length > MAX_CONTENT) return `This is ${bytesLabel(c.bytes.length)}. An inscription can hold up to ${bytesLabel(MAX_CONTENT)}.`;
  if (c.type.length > 100 || !TYPE.test(c.type)) return 'That content type does not look right.';
  return null;
}

/** Title and description as Ordpool, ord and this wallet's gallery read them. Null when there is nothing to say. */
export function metadataOf(o: { title?: string; description?: string }): Uint8Array | null {
  const m = Object.fromEntries(Object.entries({ title: o.title?.trim(), description: o.description?.trim() }).filter(([, v]) => v));
  return Object.keys(m).length ? encodeCbor(m) : null;
}

export function whyNotMetadata(m: Uint8Array | null): string | null {
  return m && m.length > MAX_METADATA ? `Title and description are ${m.length - MAX_METADATA} characters too long together.` : null;
}

/* ---------------- looking into files ---------------- */

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG';
const isWebp = (b: Uint8Array) => b.length > 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP';

/** The named parts of a PNG or WebP file. */
function parts(b: Uint8Array): string[] {
  const out: string[] = [];
  if (isPng(b)) {
    for (let at = 8; at + 8 <= b.length; at += 12 + u32(b, at)) out.push(ascii(b, at + 4, 4));
  } else if (isWebp(b)) {
    for (let at = 12; at + 8 <= b.length; ) {
      const size = (b[at + 4] | (b[at + 5] << 8) | (b[at + 6] << 16) | (b[at + 7] << 24)) >>> 0;
      out.push(ascii(b, at, 4));
      at += 8 + size + (size & 1);
    }
  }
  return out;
}

/** Whether a picture moves. Drawing it again would leave only its first frame, so those are kept as they are. */
export function isAnimated(b: Uint8Array): boolean {
  if (ascii(b, 0, 3) === 'GIF') {
    let frames = 0;
    // Every frame of a moving GIF starts with a graphic control block: 21 F9 04 .. .. .. .. 00
    for (let i = 13; i + 7 < b.length && frames < 2; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0) frames++;
    return frames > 1;
  }
  const p = parts(b);
  return p.includes('acTL') || p.includes('ANIM');
}

/**
 * Whether a picture carries what cameras and editors write next to it: where
 * and when it was taken, with which phone, by whom. On a chain that would stay
 * public for good, so the wallet leaves it out unless told otherwise.
 */
export function carriesHidden(b: Uint8Array): boolean {
  if (b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: a row of marked segments before the picture itself. E1 holds EXIF and XMP, ED holds IPTC.
    for (let at = 2; at + 4 <= b.length && b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + ((b[at + 2] << 8) | b[at + 3])) if (b[at + 1] === 0xe1 || b[at + 1] === 0xed) return true;
    return false;
  }
  return parts(b).some((p) => ['eXIf', 'tEXt', 'iTXt', 'zTXt', 'EXIF', 'XMP '].includes(p));
}

export type Start = 'keep' | 'redraw';
/**
 * What to do with a picture before anybody has touched a setting. Drawings and
 * animations stay as they are when they fit. Photos, large files and anything
 * with hidden details in it are drawn again.
 */
export function startWith(c: Content, limit: number): Start {
  if (c.type === 'image/svg+xml' || isAnimated(c.bytes)) return 'keep';
  if (/^image\/(jpeg|heic|heif)/.test(c.type) || carriesHidden(c.bytes)) return 'redraw';
  return c.bytes.length <= limit ? 'keep' : 'redraw';
}

/**
 * A web page as it will look, without letting it do anything yet: no scripts,
 * and nothing loaded from anywhere. A draft must not tell a server about itself.
 */
export function quietPage(c: Content): string {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; media-src data:; style-src 'unsafe-inline' data:">${new TextDecoder().decode(c.bytes)}`;
}

/**
 * An address for content that is on this device. Words travel inside the
 * address, so they can be read without asking anybody. Everything else gets a
 * blob, which no server is asked for either.
 */
export function localUrl({ bytes, type }: Content): string {
  if (/^text\/(?!html)|^application\/json/.test(type)) return `data:${type.replace(/\s/g, '')},${encodeURIComponent(new TextDecoder().decode(bytes))}`;
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
}
