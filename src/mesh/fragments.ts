/**
 * Splitting a frame that does not fit one Bluetooth write, and joining what
 * others split. Fragment payload: id(8) index(2) total(2) original type(1) data.
 * Same layout and limits as Bitchat.
 */
import { concat, randomBytes } from '../core/crypto';
import { bytesToHex } from '../core/keys';
import { DEFAULT_TTL, encodePacket, PacketType, type Packet } from './packet';

/** Header of a directed v1 fragment packet: 14 + sender 8 + recipient 8 + fragment header 13. */
const OVERHEAD = 14 + 8 + 8 + 13;
const MAX_PARTS = 256;
const MAX_OPEN = 32;
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 30_000;

/** Cuts an encoded frame into fragment packets that each fit `maxFrame` bytes. */
export function splitFrame(frame: Uint8Array, original: Packet, maxFrame: number): Packet[] {
  const chunk = maxFrame - OVERHEAD;
  const total = Math.ceil(frame.length / chunk);
  if (chunk < 32 || total > MAX_PARTS) throw new Error('This is too large to send over this link.');
  const id = randomBytes(8);
  return Array.from({ length: total }, (_, i) => ({
    version: 1 as const,
    type: PacketType.fragment,
    ttl: original.ttl || DEFAULT_TTL,
    timestamp: original.timestamp,
    sender: original.sender,
    recipient: original.recipient,
    payload: concat(id, new Uint8Array([i >> 8, i & 0xff, total >> 8, total & 0xff, original.type]), frame.slice(i * chunk, (i + 1) * chunk)),
  }));
}

/** Frames for one link: the packet itself, or its fragments when it is too long. */
export function framesFor(p: Packet, padded: boolean, maxFrame: number): Uint8Array[] {
  const whole = encodePacket(p, { pad: padded });
  if (whole.length <= maxFrame) return [whole];
  const bare = encodePacket(p);
  if (bare.length <= maxFrame) return [bare];
  return splitFrame(whole, p, maxFrame).map((f) => encodePacket(f));
}

interface Assembly {
  parts: (Uint8Array | undefined)[];
  have: number;
  bytes: number;
  type: number;
  started: number;
}

/** Collects fragments until a frame is whole. Bounded in count, bytes and time. */
export class FragmentBuffer {
  private open = new Map<string, Assembly>();
  private bytes = 0;

  /** Returns the joined frame once the last piece is in. */
  add(p: Packet, now: number): Uint8Array | null {
    const d = p.payload;
    if (d.length <= 13) return null;
    const index = (d[8] << 8) | d[9];
    const total = (d[10] << 8) | d[11];
    const type = d[12];
    if (total === 0 || total > MAX_PARTS || index >= total || type === PacketType.fragment) return null;
    this.expire(now);
    const key = bytesToHex(p.sender) + bytesToHex(d.slice(0, 8));
    let a = this.open.get(key);
    if (!a) {
      if (this.open.size >= MAX_OPEN) this.drop(this.open.keys().next().value!);
      a = { parts: new Array(total), have: 0, bytes: 0, type, started: now };
      this.open.set(key, a);
    }
    if (a.parts.length !== total || a.type !== type || a.parts[index]) return null;
    const data = d.slice(13);
    if (this.bytes + data.length > MAX_BYTES) return this.drop(key), null;
    a.parts[index] = data;
    a.have++;
    a.bytes += data.length;
    this.bytes += data.length;
    if (a.have < total) return null;
    this.drop(key);
    return concat(...(a.parts as Uint8Array[]));
  }

  private drop(key: string): void {
    this.bytes -= this.open.get(key)?.bytes ?? 0;
    this.open.delete(key);
  }
  private expire(now: number): void {
    for (const [k, a] of this.open) if (now - a.started > TIMEOUT_MS) this.drop(k);
  }
}
