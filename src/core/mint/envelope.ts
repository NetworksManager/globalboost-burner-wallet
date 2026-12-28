/**
 * The ord envelope: how an inscription is written into a Taproot script, and
 * how it is read back. No network, no React.
 *
 *   <one-time key> OP_CHECKSIG
 *   OP_FALSE OP_IF
 *     "ord"
 *     1  <content type>
 *     7  <metaprotocol>
 *     3  <parent id>
 *     11 <delegate id>
 *     5  <metadata, CBOR>
 *     0  <content, in pieces of up to 520 bytes>
 *   OP_ENDIF
 *
 * The same tags, in the same order, as ordinals/ord, ord-globalboost and the
 * GlobalBoost desktop wallet (crates/bsty-ordinals/src/envelope.rs), so Ordpool
 * GlobalBoost and every ord index read it like any other. Tags are written as
 * one-byte pushes and never as OP_1 to OP_16, because ord curses those.
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { concat, text } from '../crypto';

/** Largest piece of data one push may carry in a Taproot script. */
export const MAX_PUSH = 520;

const TAG = { type: 1, parent: 3, metadata: 5, metaprotocol: 7, delegate: 11 } as const;
const ORD = text.enc('ord');
const ID = /^([0-9a-f]{64})i(\d{1,10})$/;

/** Everything here becomes public when the inscription does. */
export interface Inscription {
  contentType: string | null;
  body: Uint8Array | null;
  /** CBOR. See metadataOf() in content.ts. */
  metadata?: Uint8Array | null;
  metaprotocol?: string | null;
  parents?: string[];
  /** Show the content of this inscription instead of carrying any. */
  delegate?: string | null;
}

export const isInscriptionId = (id: string): boolean => ID.test(id);

/** An inscription id as a tag carries it: the transaction id back to front, then the index without trailing zeros. */
export function idToField(id: string): Uint8Array {
  const m = ID.exec(id);
  if (!m || Number(m[2]) > 0xffffffff) throw new Error('An inscription id looks like 64 hex characters, the letter i and a number.');
  const index: number[] = [];
  for (let n = Number(m[2]); n > 0; n = Math.floor(n / 256)) index.push(n % 256);
  return concat(hex.decode(m[1]).reverse(), new Uint8Array(index));
}

export function fieldToId(b: Uint8Array): string | null {
  if (b.length < 32 || b.length > 36 || (b.length > 32 && b.length < 36 && b[b.length - 1] === 0)) return null;
  return `${hex.encode(b.slice(0, 32).reverse())}i${b.slice(32).reduceRight((n, x) => n * 256 + x, 0)}`;
}

function pieces(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < b.length; at += MAX_PUSH) out.push(b.subarray(at, at + MAX_PUSH));
  return out;
}

/** The script that carries one inscription and can only be spent by `key` (32 bytes, x-only). */
export function writeEnvelope(key: Uint8Array, i: Inscription): Uint8Array {
  if (!i.body && !i.delegate) throw new Error('An inscription needs content.');
  const tag = (t: number, value: Uint8Array): Uint8Array[] => {
    if (value.length > MAX_PUSH) throw new Error('That field is too long for an inscription.');
    return [new Uint8Array([t]), value];
  };
  return btc.Script.encode([
    key, 'CHECKSIG', 'OP_0', 'IF', ORD,
    ...(i.contentType ? tag(TAG.type, text.enc(i.contentType)) : []),
    ...(i.metaprotocol ? tag(TAG.metaprotocol, text.enc(i.metaprotocol)) : []),
    ...(i.parents ?? []).flatMap((p) => tag(TAG.parent, idToField(p))),
    ...(i.delegate ? tag(TAG.delegate, idToField(i.delegate)) : []),
    ...(i.metadata ? pieces(i.metadata).flatMap((p) => tag(TAG.metadata, p)) : []),
    ...(i.body ? ['OP_0' as const, ...pieces(i.body)] : []),
    'ENDIF',
  ]);
}

/**
 * Every inscription in a script, by ord's rules. Used to read a finished
 * transaction back before it leaves: what counts is what is in it, not what
 * was meant to be.
 */
export function readEnvelopes(script: Uint8Array): Inscription[] {
  type Step = { data: Uint8Array } | { op: number };
  const steps: Step[] = [];
  for (let at = 0; at < script.length; ) {
    const op = script[at++];
    let n = op;
    if (op === 0) {
      steps.push({ data: new Uint8Array() });
      continue;
    }
    if (op > 0x4e) {
      steps.push({ op });
      continue;
    }
    if (op >= 0x4c) {
      const width = op === 0x4c ? 1 : op === 0x4d ? 2 : 4;
      n = script.subarray(at, at + width).reduceRight((v, x) => v * 256 + x, 0);
      at += width;
    }
    // A push that runs past the end: ord then sees no inscription in the script at all.
    if (at + n > script.length) return [];
    steps.push({ data: script.subarray(at, (at += n)) });
  }

  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, k) => x === b[k]);
  const out: Inscription[] = [];
  for (let i = 0; i + 2 < steps.length; i++) {
    const [a, b, c] = [steps[i], steps[i + 1], steps[i + 2]];
    if (!('data' in a) || a.data.length || !('op' in b) || b.op !== 0x63 || !('data' in c) || !same(c.data, ORD)) continue;
    const items: Uint8Array[] = [];
    let j = i + 3;
    for (; j < steps.length; j++) {
      const s = steps[j];
      if ('data' in s) items.push(s.data);
      else break;
    }
    const end = steps[j];
    if (!end || !('op' in end) || end.op !== 0x68) continue;
    i = j;
    const bodyAt = items.findIndex((x, k) => k % 2 === 0 && x.length === 0);
    const fields = new Map<number, Uint8Array[]>();
    for (let k = 0; k + 1 < (bodyAt < 0 ? items.length : bodyAt); k += 2) {
      if (items[k].length === 1) fields.set(items[k][0], [...(fields.get(items[k][0]) ?? []), items[k + 1]]);
    }
    const first = (t: number) => fields.get(t)?.[0] ?? null;
    const words = (t: number) => (first(t) ? new TextDecoder().decode(first(t)!) : null);
    out.push({
      contentType: words(TAG.type),
      metaprotocol: words(TAG.metaprotocol),
      parents: (fields.get(TAG.parent) ?? []).map(fieldToId).filter((x): x is string => x !== null),
      delegate: first(TAG.delegate) ? fieldToId(first(TAG.delegate)!) : null,
      metadata: fields.has(TAG.metadata) ? concat(...fields.get(TAG.metadata)!) : null,
      body: bodyAt < 0 ? null : concat(...items.slice(bodyAt + 1)),
    });
  }
  return out;
}

/** The script a Taproot input was opened with: the last but one item of its witness. */
export const scriptOfWitness = (witness: Uint8Array[] | undefined): Uint8Array | null => (witness && witness.length >= 3 ? witness[witness.length - 2] : null);
