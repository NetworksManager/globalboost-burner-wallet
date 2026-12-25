/**
 * A small CBOR reader, enough for Ordinals metadata (maps, lists, text, bytes,
 * numbers, true/false/null). ord servers return metadata as hex-encoded CBOR;
 * Ordpool GlobalBoost already decodes it to JSON on the server.
 */
export function decodeCbor(bytes: Uint8Array): unknown {
  let at = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const need = (n: number) => {
    if (at + n > bytes.length) throw new Error('CBOR: unexpected end');
  };
  const arg = (info: number): number | bigint => {
    if (info < 24) return info;
    if (info === 24) { need(1); return bytes[at++]; }
    if (info === 25) { need(2); const v = view.getUint16(at); at += 2; return v; }
    if (info === 26) { need(4); const v = view.getUint32(at); at += 4; return v; }
    if (info === 27) { need(8); const v = view.getBigUint64(at); at += 8; return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v; }
    throw new Error('CBOR: unsupported length');
  };
  const read = (depth: number): unknown => {
    if (depth > 32) throw new Error('CBOR: too deep');
    need(1);
    const head = bytes[at++];
    const major = head >> 5;
    const info = head & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22 || info === 23) return null;
      if (info === 25) { need(2); const v = half(view.getUint16(at)); at += 2; return v; }
      if (info === 26) { need(4); const v = view.getFloat32(at); at += 4; return v; }
      if (info === 27) { need(8); const v = view.getFloat64(at); at += 8; return v; }
      throw new Error('CBOR: unsupported value');
    }
    if (info === 31) {
      // Indefinite length: chunks until the break byte.
      if (major === 2 || major === 3) {
        const parts: Uint8Array[] = [];
        while (bytes[at] !== 0xff) { need(1); const h = bytes[at++]; const n = Number(arg(h & 31)); need(n); parts.push(bytes.slice(at, at + n)); at += n; }
        at++;
        const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0;
        for (const p of parts) { all.set(p, o); o += p.length; }
        return major === 3 ? new TextDecoder().decode(all) : toHex(all);
      }
      if (major === 4) { const out: unknown[] = []; while (bytes[at] !== 0xff) out.push(read(depth + 1)); at++; return out; }
      if (major === 5) { const out: Record<string, unknown> = {}; while (bytes[at] !== 0xff) { const k = read(depth + 1); out[String(k)] = read(depth + 1); } at++; return out; }
      throw new Error('CBOR: bad indefinite item');
    }
    const n = arg(info);
    switch (major) {
      case 0: return n;
      case 1: return typeof n === 'bigint' ? -1n - n : -1 - n;
      case 2: { const len = Number(n); need(len); const v = bytes.slice(at, at + len); at += len; return toHex(v); }
      case 3: { const len = Number(n); need(len); const v = new TextDecoder().decode(bytes.slice(at, at + len)); at += len; return v; }
      case 4: { const out: unknown[] = []; for (let i = 0; i < Number(n); i++) out.push(read(depth + 1)); return out; }
      case 5: { const out: Record<string, unknown> = {}; for (let i = 0; i < Number(n); i++) { const k = read(depth + 1); out[String(k)] = read(depth + 1); } return out; }
      case 6: return read(depth + 1); // tag: keep the tagged value
      default: throw new Error('CBOR: unknown type');
    }
  };
  return read(0);
}

function half(h: number): number {
  const e = (h >> 10) & 31;
  const f = h & 1023;
  const s = h >> 15 ? -1 : 1;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (f + 1024) * 2 ** (e - 25);
}

function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
