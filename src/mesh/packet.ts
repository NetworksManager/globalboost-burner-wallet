/**
 * The Bitchat binary packet, byte for byte.
 *
 *   version(1) type(1) ttl(1) timestamp(8, ms) flags(1) length(2, or 4 in v2)
 *   sender(8) [recipient(8)] [route: count(1) + 8 each, v2 only]
 *   [original size, when compressed] payload [Ed25519 signature(64)] [padding]
 *
 * All integers are big-endian. The signature covers the packet with TTL 0 and
 * without the signature, padded with an older bucket rule, so relays can lower
 * the TTL without breaking it.
 *
 * Adapted from BinaryProtocol.swift and MessagePadding.swift in
 * github.com/permissionlesstech/bitchat (public domain, Unlicense). Checked
 * against that project's own wire-format vectors in tests/mesh-packet.test.ts.
 */
import { inflateSync } from 'fflate';
import { concat } from '../core/crypto';

/** Packet types this node understands. A type that is not listed is dropped, never relayed, as Bitchat does. */
export const PacketType = {
  announce: 0x01,
  message: 0x02,
  leave: 0x03,
  courier: 0x04,
  noiseHandshake: 0x10,
  noiseEncrypted: 0x11,
  fragment: 0x20,
  requestSync: 0x21,
  file: 0x22,
  board: 0x23,
  prekeys: 0x24,
  group: 0x25,
  ping: 0x26,
  pong: 0x27,
  nostrCarrier: 0x28,
  voice: 0x29,
} as const;

export const DEFAULT_TTL = 7;
/** Bitchat refuses packets whose clock is further off than this. */
export const MAX_SKEW_MS = 120_000;
/** Largest payload taken from the air. Far above anything a wallet sends, far below what would hurt a phone. */
export const MAX_PAYLOAD = 72 * 1024;

const FLAG = { recipient: 0x01, signature: 0x02, compressed: 0x04, route: 0x08, rsr: 0x10 };
const ID = 8;
const SIG = 64;

export interface Packet {
  version: 1 | 2;
  type: number;
  ttl: number;
  /** Milliseconds since 1970. */
  timestamp: number;
  sender: Uint8Array;
  recipient?: Uint8Array;
  route?: Uint8Array[];
  payload: Uint8Array;
  signature?: Uint8Array;
  /** Marks a reply to a sync request. Not signed. */
  rsr?: boolean;
  /**
   * The payload as it came over the air, when it was compressed. Deflate output
   * differs between platforms, so signatures only verify over the original bytes.
   */
  compressed?: Uint8Array;
}

/* ---------------- padding ---------------- */

/** On the air: the next multiple of 256 up to 2048. Larger frames go out as they are. */
export function wireSize(n: number): number {
  return n <= 2048 ? Math.ceil(n / 256) * 256 : n;
}

/** Inside a signature: the older buckets every Bitchat version agrees on. */
export function signingSize(n: number): number {
  return [256, 512, 1024, 2048].find((b) => n + 16 <= b) ?? n;
}

/** PKCS#7 style: every pad byte holds the pad length, so at most 255 can be added. */
export function pad(data: Uint8Array, size: number): Uint8Array {
  const need = size - data.length;
  if (need <= 0 || need > 255) return data;
  const out = new Uint8Array(size).fill(need);
  out.set(data);
  return out;
}

function unpaddedLength(data: Uint8Array): number | null {
  const n = data[data.length - 1];
  if (!n || n > data.length) return null;
  for (let i = data.length - n; i < data.length; i++) if (data[i] !== n) return null;
  return data.length - n;
}

/* ---------------- encode ---------------- */

export function encodePacket(p: Packet, opts: { pad?: boolean } = {}): Uint8Array {
  const v2 = p.version === 2;
  const sizeField = v2 ? 4 : 2;
  const route = v2 && p.route?.length ? p.route : null;
  const body = p.compressed ?? p.payload;
  const length = body.length + (p.compressed ? sizeField : 0);
  if (!v2 && length > 0xffff) throw new Error('This packet is too large for the mesh.');
  const flags =
    (p.recipient ? FLAG.recipient : 0) | (p.signature ? FLAG.signature : 0) | (p.compressed ? FLAG.compressed : 0) | (route ? FLAG.route : 0) | (p.rsr ? FLAG.rsr : 0);
  const head = new Uint8Array(12 + sizeField);
  const view = new DataView(head.buffer);
  head[0] = p.version;
  head[1] = p.type;
  head[2] = p.ttl;
  view.setBigUint64(3, BigInt(p.timestamp));
  head[11] = flags;
  if (v2) view.setUint32(12, length);
  else view.setUint16(12, length);
  const parts: Uint8Array[] = [head, p.sender.slice(0, ID)];
  if (p.recipient) parts.push(p.recipient.slice(0, ID));
  if (route) parts.push(new Uint8Array([route.length]), ...route);
  if (p.compressed) {
    const original = new Uint8Array(sizeField);
    if (v2) new DataView(original.buffer).setUint32(0, p.payload.length);
    else new DataView(original.buffer).setUint16(0, p.payload.length);
    parts.push(original);
  }
  parts.push(body);
  if (p.signature) parts.push(p.signature.slice(0, SIG));
  const out = concat(...parts);
  return opts.pad ? pad(out, wireSize(out.length)) : out;
}

/** The bytes a packet's Ed25519 signature covers. */
export function signingBytes(p: Packet): Uint8Array {
  const bare = encodePacket({ ...p, ttl: 0, signature: undefined, rsr: false });
  return pad(bare, signingSize(bare.length));
}

/**
 * Every preimage a verifier should try. The second is what iOS 2.0 and 2.1
 * signed; it only differs for some sizes.
 */
export function signingBytesToVerify(p: Packet): Uint8Array[] {
  const bare = encodePacket({ ...p, ttl: 0, signature: undefined, rsr: false });
  const a = pad(bare, signingSize(bare.length));
  const b = pad(bare, wireSize(bare.length));
  return a.length === b.length ? [a] : [a, b];
}

/* ---------------- decode ---------------- */

/** Total frame length a prefix promises, 'more' when it is too short to tell, null when it is not a packet. */
export function frameLength(d: Uint8Array): number | 'more' | null {
  if (d.length < 14 + ID) return d.length > 0 && d[0] !== 1 && d[0] !== 2 ? null : 'more';
  if (d[0] !== 1 && d[0] !== 2) return null;
  const v2 = d[0] === 2;
  const head = v2 ? 16 : 14;
  if (d.length < head + ID) return 'more';
  const flags = d[11];
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let need = head + ID + (flags & FLAG.recipient ? ID : 0);
  if (v2 && flags & FLAG.route) {
    if (d.length <= need) return 'more';
    need += 1 + d[need] * ID;
  }
  return need + (v2 ? view.getUint32(12) : view.getUint16(12)) + (flags & FLAG.signature ? SIG : 0);
}

/** Reads a packet, with or without padding. Null for anything malformed or too large. */
export function decodePacket(d: Uint8Array): Packet | null {
  const whole = decodeExact(d);
  if (whole) return whole;
  const n = d.length ? unpaddedLength(d) : null;
  return n === null ? null : decodeExact(d.subarray(0, n));
}

function decodeExact(d: Uint8Array): Packet | null {
  if (frameLength(d) !== d.length) return null;
  const v2 = d[0] === 2;
  const sizeField = v2 ? 4 : 2;
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const flags = d[11];
  let length = v2 ? view.getUint32(12) : view.getUint16(12);
  if (length > MAX_PAYLOAD) return null;
  const timestamp = Number(view.getBigUint64(3));
  if (!Number.isSafeInteger(timestamp)) return null;
  let at = 12 + sizeField;
  const take = (n: number) => d.slice(at, (at += n));
  const p: Packet = { version: v2 ? 2 : 1, type: d[1], ttl: d[2], timestamp, sender: take(ID), payload: new Uint8Array() };
  if (flags & FLAG.recipient) p.recipient = take(ID);
  if (v2 && flags & FLAG.route) {
    const hops = d[at++];
    if (hops) p.route = Array.from({ length: hops }, () => take(ID));
  }
  if (flags & FLAG.compressed) {
    const original = v2 ? view.getUint32(at) : view.getUint16(at);
    at += sizeField;
    length -= sizeField;
    // The declared size bounds the output buffer, so a small frame cannot unpack into a large one.
    if (length <= 0 || original > MAX_PAYLOAD || original > length * 1032) return null;
    p.compressed = take(length);
    try {
      p.payload = inflateSync(p.compressed, { out: new Uint8Array(original) });
    } catch {
      return null;
    }
    if (p.payload.length !== original) return null;
  } else p.payload = take(length);
  if (flags & FLAG.signature) p.signature = take(SIG);
  if (flags & FLAG.rsr) p.rsr = true;
  return p;
}

const BROADCAST = new Uint8Array(ID).fill(0xff);
export function isBroadcast(p: Packet): boolean {
  return !p.recipient || p.recipient.every((b, i) => b === BROADCAST[i]);
}
