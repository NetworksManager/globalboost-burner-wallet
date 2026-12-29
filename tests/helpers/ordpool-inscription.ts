/**
 * Ordpool GlobalBoost's own reading of an inscription, copied unchanged from
 * NetworksManager/ordpool-globalboost (backend/src/lib/script.ts, inscription.ts
 * and cbor.ts, and ordCurse from derived.ts), so the tests ask the explorer
 * itself what a transaction made here contains. MIT, same authors.
 */

export const OP = {
  OP_0: 0x00,
  OP_PUSHDATA1: 0x4c,
  OP_PUSHDATA2: 0x4d,
  OP_PUSHDATA4: 0x4e,
  OP_1NEGATE: 0x4f,
  OP_RESERVED: 0x50,
  OP_1: 0x51,
  OP_16: 0x60,
  OP_IF: 0x63,
  OP_ENDIF: 0x68,
  OP_RETURN: 0x6a,
  OP_13: 0x5d,
  OP_CHECKSIG: 0xac,
} as const;

export type Instruction =
  | { kind: 'push'; data: Buffer; opcode: number }
  | { kind: 'op'; opcode: number };

/**
 * Splits a script into instructions. Returns null if a push runs past the end
 * of the script (the script is malformed from that point on).
 */
export function parseScript(script: Buffer): Instruction[] | null {
  const out: Instruction[] = [];
  let i = 0;
  while (i < script.length) {
    const op = script[i++];
    if (op > OP.OP_0 && op < OP.OP_PUSHDATA1) {
      if (i + op > script.length) return null;
      out.push({ kind: 'push', data: script.subarray(i, i + op), opcode: op });
      i += op;
    } else if (op === OP.OP_PUSHDATA1 || op === OP.OP_PUSHDATA2 || op === OP.OP_PUSHDATA4) {
      const width = op === OP.OP_PUSHDATA1 ? 1 : op === OP.OP_PUSHDATA2 ? 2 : 4;
      if (i + width > script.length) return null;
      const len = width === 1 ? script[i] : width === 2 ? script.readUInt16LE(i) : script.readUInt32LE(i);
      i += width;
      if (i + len > script.length) return null;
      out.push({ kind: 'push', data: script.subarray(i, i + len), opcode: op });
      i += len;
    } else if (op === OP.OP_0) {
      out.push({ kind: 'push', data: Buffer.alloc(0), opcode: op });
    } else {
      out.push({ kind: 'op', opcode: op });
    }
  }
  return out;
}

const OPCODE_NAMES: Record<number, string> = {
  0x00: 'OP_0', 0x4c: 'OP_PUSHDATA1', 0x4d: 'OP_PUSHDATA2', 0x4e: 'OP_PUSHDATA4', 0x4f: 'OP_1NEGATE',
  0x50: 'OP_RESERVED', 0x61: 'OP_NOP', 0x62: 'OP_VER', 0x63: 'OP_IF', 0x64: 'OP_NOTIF', 0x65: 'OP_VERIF',
  0x66: 'OP_VERNOTIF', 0x67: 'OP_ELSE', 0x68: 'OP_ENDIF', 0x69: 'OP_VERIFY', 0x6a: 'OP_RETURN',
  0x6b: 'OP_TOALTSTACK', 0x6c: 'OP_FROMALTSTACK', 0x6d: 'OP_2DROP', 0x6e: 'OP_2DUP', 0x6f: 'OP_3DUP',
  0x70: 'OP_2OVER', 0x71: 'OP_2ROT', 0x72: 'OP_2SWAP', 0x73: 'OP_IFDUP', 0x74: 'OP_DEPTH', 0x75: 'OP_DROP',
  0x76: 'OP_DUP', 0x77: 'OP_NIP', 0x78: 'OP_OVER', 0x79: 'OP_PICK', 0x7a: 'OP_ROLL', 0x7b: 'OP_ROT',
  0x7c: 'OP_SWAP', 0x7d: 'OP_TUCK', 0x7e: 'OP_CAT', 0x7f: 'OP_SUBSTR', 0x80: 'OP_LEFT', 0x81: 'OP_RIGHT',
  0x82: 'OP_SIZE', 0x83: 'OP_INVERT', 0x84: 'OP_AND', 0x85: 'OP_OR', 0x86: 'OP_XOR', 0x87: 'OP_EQUAL',
  0x88: 'OP_EQUALVERIFY', 0x89: 'OP_RESERVED1', 0x8a: 'OP_RESERVED2', 0x8b: 'OP_1ADD', 0x8c: 'OP_1SUB',
  0x8d: 'OP_2MUL', 0x8e: 'OP_2DIV', 0x8f: 'OP_NEGATE', 0x90: 'OP_ABS', 0x91: 'OP_NOT', 0x92: 'OP_0NOTEQUAL',
  0x93: 'OP_ADD', 0x94: 'OP_SUB', 0x95: 'OP_MUL', 0x96: 'OP_DIV', 0x97: 'OP_MOD', 0x98: 'OP_LSHIFT',
  0x99: 'OP_RSHIFT', 0x9a: 'OP_BOOLAND', 0x9b: 'OP_BOOLOR', 0x9c: 'OP_NUMEQUAL', 0x9d: 'OP_NUMEQUALVERIFY',
  0x9e: 'OP_NUMNOTEQUAL', 0x9f: 'OP_LESSTHAN', 0xa0: 'OP_GREATERTHAN', 0xa1: 'OP_LESSTHANOREQUAL',
  0xa2: 'OP_GREATERTHANOREQUAL', 0xa3: 'OP_MIN', 0xa4: 'OP_MAX', 0xa5: 'OP_WITHIN', 0xa6: 'OP_RIPEMD160',
  0xa7: 'OP_SHA1', 0xa8: 'OP_SHA256', 0xa9: 'OP_HASH160', 0xaa: 'OP_HASH256', 0xab: 'OP_CODESEPARATOR',
  0xac: 'OP_CHECKSIG', 0xad: 'OP_CHECKSIGVERIFY', 0xae: 'OP_CHECKMULTISIG', 0xaf: 'OP_CHECKMULTISIGVERIFY',
  0xb0: 'OP_NOP1', 0xb1: 'OP_CHECKLOCKTIMEVERIFY', 0xb2: 'OP_CHECKSEQUENCEVERIFY', 0xb3: 'OP_NOP4',
  0xb4: 'OP_NOP5', 0xb5: 'OP_NOP6', 0xb6: 'OP_NOP7', 0xb7: 'OP_NOP8', 0xb8: 'OP_NOP9', 0xb9: 'OP_NOP10',
  0xba: 'OP_CHECKSIGADD',
};

export function opcodeName(op: number): string {
  if (op >= OP.OP_1 && op <= OP.OP_16) return `OP_${op - 0x50}`;
  return OPCODE_NAMES[op] ?? `OP_UNKNOWN_${op.toString(16)}`;
}

/** Human-readable script, in the style of the node's "asm" field. Long pushes are shortened. */
export function scriptToAsm(script: Buffer, maxPushHex = 160): string {
  const ins = parseScript(script);
  if (!ins) return `[error] ${script.toString('hex').slice(0, maxPushHex)}`;
  return ins
    .map((x) => {
      if (x.kind === 'op') return opcodeName(x.opcode);
      if (x.data.length === 0) return 'OP_0';
      const hex = x.data.toString('hex');
      const name = x.opcode >= OP.OP_PUSHDATA1 ? `${opcodeName(x.opcode)} ` : `OP_PUSHBYTES_${x.data.length} `;
      return name + (hex.length > maxPushHex ? `${hex.slice(0, maxPushHex)}…(${x.data.length} bytes)` : hex);
    })
    .join(' ');
}

/**
 * Returns the script that a taproot script-path spend would execute: the
 * second-to-last witness element, or the third-to-last when the last one is
 * an annex (starts with 0x50). Like ord, this does not check that the input
 * really spends a taproot output, so inscriptions are found exactly where ord
 * finds them.
 */
export function tapscriptFromWitness(witnessHex: string[] | undefined): Buffer | null {
  if (!witnessHex || witnessHex.length < 2) return null;
  const last = witnessHex[witnessHex.length - 1];
  const hasAnnex = last.startsWith('50');
  const idx = witnessHex.length - (hasAnnex ? 3 : 2);
  if (idx < 0) return null;
  return Buffer.from(witnessHex[idx], 'hex');
}

/** True when a witness looks like a taproot script-path spend (valid control block). */
export function isScriptPathSpend(witnessHex: string[] | undefined): boolean {
  if (!witnessHex || witnessHex.length < 2) return false;
  let stack = witnessHex;
  if (stack[stack.length - 1].startsWith('50')) stack = stack.slice(0, -1);
  if (stack.length < 2) return false;
  const control = Buffer.from(stack[stack.length - 1], 'hex');
  return control.length >= 33 && (control.length - 33) % 32 === 0 && (control[0] & 0xfe) === 0xc0;
}

/** Little-endian unsigned integer of up to 8 bytes (as used by ord's pointer field). */
export function leUint(buf: Buffer): bigint {
  let v = 0n;
  for (let i = buf.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[i]);
  return v;
}
/**
 * Ordinals inscription envelope parser, following ord's rules:
 *
 *   OP_FALSE OP_IF "ord" <tag> <value> <tag> <value> ... OP_0 <body chunk> <body chunk> ... OP_ENDIF
 *
 * The envelope lives in the tapscript of a taproot script-path spend. Tags may
 * be written as data pushes or as OP_1..OP_16. Envelopes are numbered across all
 * inputs of a transaction; the inscription id is `<txid>i<index>`.
 */

export const PROTOCOL_ID = Buffer.from('ord');

export const TAG = {
  BODY: 0,
  CONTENT_TYPE: 1,
  POINTER: 2,
  PARENT: 3,
  METADATA: 5,
  METAPROTOCOL: 7,
  CONTENT_ENCODING: 9,
  DELEGATE: 11,
  RUNE: 13,
  NOTE: 15,
  PROPERTIES: 17,
  PROPERTY_ENCODING: 19,
} as const;

/** Tags whose values are concatenated when repeated (long values split across pushes). */
const CHUNKED_TAGS = new Set<number>([TAG.METADATA, TAG.PROPERTIES]);
/** Tags that may legitimately appear more than once. */
const MULTI_TAGS = new Set<number>([TAG.PARENT]);
const KNOWN_TAGS = new Set<number>(Object.values(TAG));

export interface ParsedInscription {
  /** Index of the input whose witness holds the envelope. */
  input: number;
  /** Position of the envelope within that input's tapscript. */
  offset: number;
  contentType: string | null;
  contentEncoding: string | null;
  body: Buffer | null;
  pointer: bigint | null;
  parents: string[];
  delegate: string | null;
  metadata: Buffer | null;
  metaprotocol: string | null;
  rune: Buffer | null;
  /** Reasons ord would have "cursed" this inscription before the jubilee. Informational only. */
  flags: string[];
}

interface RawEnvelope {
  payload: Buffer[];
  pushnum: boolean;
}

function asPayloadItem(ins: Instruction): { data: Buffer; pushnum: boolean } | null {
  if (ins.kind === 'push') return { data: ins.data, pushnum: false };
  if (ins.opcode === OP.OP_1NEGATE) return { data: Buffer.from([0x81]), pushnum: true };
  if (ins.opcode >= OP.OP_1 && ins.opcode <= OP.OP_16) return { data: Buffer.from([ins.opcode - 0x50]), pushnum: true };
  return null;
}

/**
 * Finds every envelope in a script. Like ord, a malformed push anywhere in the
 * script means the input carries no envelopes at all.
 */
function rawEnvelopes(script: Buffer): RawEnvelope[] {
  const ins = parseScript(script);
  return ins ? scan(ins) : [];
}

function scan(ins: Instruction[]): RawEnvelope[] {
  const out: RawEnvelope[] = [];
  for (let i = 0; i + 2 < ins.length; i++) {
    const a = ins[i];
    const b = ins[i + 1];
    const c = ins[i + 2];
    if (!(a.kind === 'push' && a.data.length === 0)) continue;
    if (!(b.kind === 'op' && b.opcode === OP.OP_IF)) continue;
    if (!(c.kind === 'push' && c.data.equals(PROTOCOL_ID))) continue;
    const payload: Buffer[] = [];
    let pushnum = false;
    let closed = false;
    let j = i + 3;
    for (; j < ins.length; j++) {
      const x = ins[j];
      if (x.kind === 'op' && x.opcode === OP.OP_ENDIF) {
        closed = true;
        break;
      }
      const item = asPayloadItem(x);
      if (!item) break; // any other opcode invalidates the envelope
      if (item.pushnum) pushnum = true;
      payload.push(item.data);
    }
    if (closed) {
      out.push({ payload, pushnum });
      i = j;
    }
  }
  return out;
}

/** Decodes an inscription id encoded as a parent/delegate field value. */
export function decodeInscriptionIdField(value: Buffer): string | null {
  if (value.length < 32 || value.length > 36) return null;
  const txid = Buffer.from(value.subarray(0, 32)).reverse().toString('hex');
  const idxBytes = value.subarray(32);
  if (idxBytes.length > 0 && idxBytes[idxBytes.length - 1] === 0) return null; // trailing zeros must be stripped
  let index = 0;
  for (let k = idxBytes.length - 1; k >= 0; k--) index = index * 256 + idxBytes[k];
  return `${txid}i${index}`;
}

function tagNumber(tag: Buffer): number | null {
  if (tag.length === 0) return 0;
  if (tag.length > 4) return null;
  const n = Number(leUint(tag));
  // Non-minimal encodings like [1, 0] are different tags in ord; treat them as unknown.
  if (tag.length > 1 && tag[tag.length - 1] === 0) return null;
  return n;
}

function parseEnvelope(raw: RawEnvelope, input: number, offset: number): ParsedInscription {
  const flags: string[] = [];
  if (raw.pushnum) flags.push('pushnum');

  // The body starts after the first empty push found in a tag position.
  let bodyAt = -1;
  for (let k = 0; k < raw.payload.length; k += 2) {
    if (raw.payload[k].length === 0) {
      bodyAt = k;
      break;
    }
  }
  const fieldItems = bodyAt >= 0 ? raw.payload.slice(0, bodyAt) : raw.payload;
  const body = bodyAt >= 0 ? Buffer.concat(raw.payload.slice(bodyAt + 1)) : null;
  if (fieldItems.length % 2 === 1) flags.push('incomplete_field');

  const fields = new Map<number, Buffer[]>();
  for (let k = 0; k + 1 < fieldItems.length; k += 2) {
    const n = tagNumber(fieldItems[k]);
    if (n === null) {
      if (fieldItems[k][0] % 2 === 0) flags.push('unrecognized_even_field');
      continue;
    }
    const list = fields.get(n) ?? [];
    list.push(fieldItems[k + 1]);
    fields.set(n, list);
  }

  for (const [tag, values] of fields) {
    if (!KNOWN_TAGS.has(tag) && tag % 2 === 0) flags.push('unrecognized_even_field');
    if (values.length > 1 && !CHUNKED_TAGS.has(tag) && !MULTI_TAGS.has(tag)) flags.push('duplicate_field');
  }

  const first = (tag: number): Buffer | null => fields.get(tag)?.[0] ?? null;
  const text = (tag: number): string | null => {
    const v = first(tag);
    return v ? v.toString('utf8') : null;
  };
  const chunked = (tag: number): Buffer | null => {
    const v = fields.get(tag);
    return v ? Buffer.concat(v) : null;
  };

  const pointerBuf = first(TAG.POINTER);
  let pointer: bigint | null = null;
  if (pointerBuf && pointerBuf.length <= 8 && !(pointerBuf.length > 0 && pointerBuf[pointerBuf.length - 1] === 0)) {
    pointer = leUint(pointerBuf);
  }

  const parents = (fields.get(TAG.PARENT) ?? [])
    .map(decodeInscriptionIdField)
    .filter((x): x is string => x !== null);
  const delegateBuf = first(TAG.DELEGATE);

  return {
    input,
    offset,
    contentType: text(TAG.CONTENT_TYPE),
    contentEncoding: text(TAG.CONTENT_ENCODING),
    body,
    pointer,
    parents,
    delegate: delegateBuf ? decodeInscriptionIdField(delegateBuf) : null,
    metadata: chunked(TAG.METADATA),
    metaprotocol: text(TAG.METAPROTOCOL),
    rune: first(TAG.RUNE),
    flags: [...new Set(flags)],
  };
}

/** Parses all inscription envelopes in a transaction (given the hex witness stacks of its inputs). */
export function parseInscriptions(witnesses: (string[] | undefined)[]): ParsedInscription[] {
  const out: ParsedInscription[] = [];
  witnesses.forEach((w, input) => {
    const script = tapscriptFromWitness(w);
    if (!script || script.length < 6) return;
    // Fast reject: the script must contain the "ord" push.
    if (script.indexOf(PROTOCOL_ID) < 0) return;
    rawEnvelopes(script).forEach((raw, offset) => out.push(parseEnvelope(raw, input, offset)));
  });
  return out;
}

/** Cheap check used while indexing: could this witness contain an envelope? */
export function witnessMayHaveEnvelope(w: string[] | undefined): boolean {
  if (!w || w.length < 2) return false;
  // "0063036f7264": OP_FALSE OP_IF OP_PUSHBYTES_3 "ord"
  for (const item of w) if (item.includes('0063036f7264')) return true;
  return false;
}

export type ContentKind = 'image' | 'text' | 'html' | 'svg' | 'json' | 'audio' | 'video' | 'model' | 'pdf' | 'other';

export function contentKind(contentType: string | null): ContentKind {
  const ct = (contentType ?? '').toLowerCase().split(';')[0].trim();
  if (ct === 'image/svg+xml') return 'svg';
  if (ct.startsWith('image/')) return 'image';
  if (ct === 'text/html') return 'html';
  if (ct === 'application/json' || ct.endsWith('+json')) return 'json';
  if (ct.startsWith('text/') || ct === 'application/javascript' || ct === 'application/x-javascript' || ct === 'application/yaml') return 'text';
  if (ct.startsWith('audio/')) return 'audio';
  if (ct.startsWith('video/')) return 'video';
  if (ct.startsWith('model/')) return 'model';
  if (ct === 'application/pdf') return 'pdf';
  return 'other';
}
/**
 * Small CBOR (RFC 8949) decoder for inscription metadata (ord tag 5).
 *
 * The result is plain JSON so it can be stored in PostgreSQL (jsonb) and sent
 * to browsers as it is:
 * - byte strings become { "@bytes": "<hex>" }
 * - integers outside JavaScript's safe range become decimal strings
 * - map keys that are not text become their JSON text ("1", "[1,2]")
 * - tags keep their value (tag 0/1 dates and bignums included) without the tag number
 * - undefined and other simple values become null; NaN and infinities become strings
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export class CborError extends Error {}

const MAX_DEPTH = 64;
const MAX_ITEMS = 100_000;

export function decodeCbor(input: Uint8Array): Json {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let pos = 0;
  let items = 0;

  const need = (n: number) => {
    if (pos + n > buf.length) throw new CborError('unexpected end of data');
  };

  // Returns the argument of a head as a bigint (lengths and integers can be up to 64 bits).
  const argument = (info: number): bigint | null => {
    if (info < 24) return BigInt(info);
    if (info === 24) { need(1); return BigInt(buf[pos++]); }
    if (info === 25) { need(2); const v = buf.readUInt16BE(pos); pos += 2; return BigInt(v); }
    if (info === 26) { need(4); const v = buf.readUInt32BE(pos); pos += 4; return BigInt(v); }
    if (info === 27) { need(8); const v = buf.readBigUInt64BE(pos); pos += 8; return v; }
    if (info === 31) return null; // indefinite length
    throw new CborError(`reserved additional information ${info}`);
  };

  const length = (arg: bigint | null): number | null => {
    if (arg === null) return null;
    if (arg > BigInt(buf.length - pos) * 9n + 64n) throw new CborError('length exceeds the data');
    return Number(arg);
  };

  const intJson = (v: bigint): Json => (v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString());

  const BREAK = Symbol('break');

  const item = (depth: number): Json | typeof BREAK => {
    if (depth > MAX_DEPTH) throw new CborError('nested too deeply');
    if (++items > MAX_ITEMS) throw new CborError('too many items');
    need(1);
    const head = buf[pos++];
    const major = head >> 5;
    const info = head & 0x1f;

    switch (major) {
      case 0: {
        const v = argument(info);
        if (v === null) throw new CborError('indefinite integer');
        return intJson(v);
      }
      case 1: {
        const v = argument(info);
        if (v === null) throw new CborError('indefinite integer');
        return intJson(-1n - v);
      }
      case 2:
      case 3: {
        const len = length(argument(info));
        let bytes: Buffer;
        if (len === null) {
          const parts: Buffer[] = [];
          for (;;) {
            need(1);
            if (buf[pos] === 0xff) { pos++; break; }
            const chunkHead = buf[pos++];
            if (chunkHead >> 5 !== major) throw new CborError('bad chunk in indefinite string');
            const n = length(argument(chunkHead & 0x1f));
            if (n === null) throw new CborError('nested indefinite string');
            need(n);
            parts.push(buf.subarray(pos, pos + n));
            pos += n;
          }
          bytes = Buffer.concat(parts);
        } else {
          need(len);
          bytes = buf.subarray(pos, pos + len);
          pos += len;
        }
        return major === 2 ? { '@bytes': bytes.toString('hex') } : bytes.toString('utf8');
      }
      case 4: {
        const len = length(argument(info));
        const out: Json[] = [];
        if (len === null) {
          for (;;) {
            const v = item(depth + 1);
            if (v === BREAK) break;
            out.push(v);
          }
        } else {
          for (let i = 0; i < len; i++) {
            const v = item(depth + 1);
            if (v === BREAK) throw new CborError('unexpected break');
            out.push(v);
          }
        }
        return out;
      }
      case 5: {
        const len = length(argument(info));
        const out: { [key: string]: Json } = {};
        const read = (): boolean => {
          const k = item(depth + 1);
          if (k === BREAK) return false;
          const v = item(depth + 1);
          if (v === BREAK) throw new CborError('map key without a value');
          const key = typeof k === 'string' ? k : JSON.stringify(k);
          // A plain object would turn "__proto__" into a prototype change.
          Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
          return true;
        };
        if (len === null) {
          while (read());
        } else {
          for (let i = 0; i < len; i++) if (!read()) throw new CborError('unexpected break');
        }
        return out;
      }
      case 6: {
        const tag = argument(info);
        if (tag === null) throw new CborError('indefinite tag');
        const v = item(depth + 1);
        if (v === BREAK) throw new CborError('unexpected break');
        // Bignums: show the number itself.
        if ((tag === 2n || tag === 3n) && v && typeof v === 'object' && '@bytes' in v) {
          const hex = (v as { '@bytes': string })['@bytes'];
          const n = hex ? BigInt('0x' + hex) : 0n;
          return intJson(tag === 2n ? n : -1n - n);
        }
        return v;
      }
      default: {
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22 || info === 23) return null;
        if (info === 31) return BREAK;
        if (info === 24) { need(1); pos++; return null; }
        let f: number;
        if (info === 25) { need(2); f = halfToFloat(buf.readUInt16BE(pos)); pos += 2; }
        else if (info === 26) { need(4); f = buf.readFloatBE(pos); pos += 4; }
        else if (info === 27) { need(8); f = buf.readDoubleBE(pos); pos += 8; }
        else if (info < 20) return null;
        else throw new CborError(`reserved simple value ${info}`);
        return Number.isFinite(f) ? f : String(f);
      }
    }
  };

  const value = item(0);
  if (value === BREAK) throw new CborError('unexpected break');
  if (pos !== buf.length) throw new CborError(`${buf.length - pos} bytes left after the first item`);
  return value;
}

function halfToFloat(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

/** Decodes CBOR, returning null instead of throwing (metadata from the chain can be anything). */
export function tryDecodeCbor(input: Uint8Array | null | undefined): { value: Json; error: null } | { value: null; error: string } {
  if (!input || input.length === 0) return { value: null, error: 'empty' };
  try {
    return { value: decodeCbor(input), error: null };
  } catch (err) {
    return { value: null, error: (err as Error).message };
  }
}
export interface CurseInput {
  /** Envelope flags from the parser (pushnum, incomplete_field, unrecognized_even_field, duplicate_field). */
  flags: string[];
  /** Size of the metadata field: over 520 bytes means it was split over repeated tags. */
  metadataBytes: number;
  parentCount: number;
  inputIndex: number;
  /** The `i` part of the inscription id: more than 0 means it is not the first envelope at offset zero. */
  envelopeIndex: number;
  hasPointer: boolean;
  /**
   * Inscriptions already on the boost this one lands on (found in the transaction's inputs).
   * `initialCursed` says whether the first of them was cursed.
   */
  existingOnBoost: number;
  initialCursed: boolean;
}

/**
 * The curse ord (and ord-globalboost) gives an inscription, in ord's order of
 * precedence, or null. ord counts any repeated tag as a duplicate field, which
 * includes metadata split into 520-byte pushes and more than one parent.
 */
export function ordCurse(c: CurseInput): string | null {
  if (c.flags.includes('unrecognized_even_field')) return 'unrecognized_even_field';
  if (c.flags.includes('duplicate_field') || c.metadataBytes > 520 || c.parentCount > 1) return 'duplicate_field';
  if (c.flags.includes('incomplete_field')) return 'incomplete_field';
  if (c.inputIndex !== 0) return 'not_in_first_input';
  if (c.envelopeIndex !== 0) return 'not_at_offset_zero';
  if (c.hasPointer) return 'pointer';
  if (c.flags.includes('pushnum')) return 'pushnum';
  if (c.existingOnBoost > 1) return 'reinscription';
  if (c.existingOnBoost === 1 && !c.initialCursed) return 'reinscription';
  return null;
}


