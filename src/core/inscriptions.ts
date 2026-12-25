/** Shared inscription helpers: what kind of content it is and how to read its metadata. */

export type InscriptionKind = 'image' | 'svg' | 'html' | 'text' | 'json' | 'audio' | 'video' | 'model' | 'pdf' | 'other';

/** Same buckets as Ordpool GlobalBoost uses, so both chains filter the same way. */
export function kindOf(contentType: string | null | undefined): InscriptionKind {
  const t = (contentType ?? '').toLowerCase().split(';')[0].trim();
  if (!t) return 'other';
  if (t === 'image/svg+xml') return 'svg';
  if (t.startsWith('image/')) return 'image';
  if (t === 'text/html') return 'html';
  if (t === 'application/json' || t.endsWith('+json')) return 'json';
  if (t.startsWith('text/')) return 'text';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('model/')) return 'model';
  if (t === 'application/pdf') return 'pdf';
  return 'other';
}

export interface Trait {
  trait: string;
  value: string;
}

const str = (v: unknown): string | null => {
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
};

/**
 * Collection-style traits from inscription metadata. Accepts the common shapes:
 * attributes: [{trait_type, value}], traits: [{type|key|name, value}] or a plain map.
 */
export function traitsOf(metadata: unknown): Trait[] {
  if (!metadata || typeof metadata !== 'object') return [];
  const m = metadata as Record<string, unknown>;
  const src = m.attributes ?? m.traits;
  const out: Trait[] = [];
  if (Array.isArray(src)) {
    for (const a of src) {
      if (!a || typeof a !== 'object') continue;
      const o = a as Record<string, unknown>;
      const k = str(o.trait_type ?? o.type ?? o.key ?? o.name);
      const v = str(o.value);
      if (k && v) out.push({ trait: k.slice(0, 60), value: v.slice(0, 120) });
    }
  } else if (src && typeof src === 'object') {
    for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
      const s = str(v);
      if (s) out.push({ trait: k.slice(0, 60), value: s.slice(0, 120) });
    }
  }
  return out.slice(0, 40);
}

export function titleOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const m = metadata as Record<string, unknown>;
  return str(m.title ?? m.name)?.slice(0, 120) ?? null;
}

export function descriptionOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const m = metadata as Record<string, unknown>;
  return str(m.description ?? m.summary)?.slice(0, 600) ?? null;
}

export function collectionOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const m = metadata as Record<string, unknown>;
  const c = m.collection;
  if (c && typeof c === 'object') return str((c as Record<string, unknown>).name)?.slice(0, 80) ?? null;
  return str(c)?.slice(0, 80) ?? null;
}
