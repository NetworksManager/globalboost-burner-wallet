/**
 * A stand-in for a phone running stock Bitchat, written from its reception and
 * relay rules rather than from our node (BLEIngressLinkRegistry.swift,
 * BLEAnnounceHandlingPolicy.swift, RelayController.swift). It is strict on
 * purpose: anything it would drop, it records in `refused`.
 *
 * It is a model, not the app. It shows that our frames obey the rules we read
 * in the source; only a real phone shows that we read them right.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex as hex } from '../../src/core/keys';
import { decodeAnnounce, encodeAnnounce, newIdentity, peerIdOf } from '../../src/mesh/identity';
import type { MeshLink } from '../../src/mesh/link';
import { decodePacket, encodePacket, signingBytes, signingBytesToVerify, type Packet } from '../../src/mesh/packet';

const KNOWN = new Set([0x01, 0x02, 0x03, 0x04, 0x10, 0x11, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29]);

export class BitchatPhone {
  readonly me = newIdentity();
  readonly links: { link: MeshLink; bound: string | null }[] = [];
  readonly peers = new Map<string, { nickname: string; signPub: Uint8Array }>();
  readonly refused: string[] = [];
  /** Every packet passed on for others: its type and the bytes a curious relay could read. */
  readonly relayed: Packet[] = [];
  private seen = new Set<string>();
  private ts = 0;

  constructor(readonly nickname: string) {}

  addLink(link: MeshLink): void {
    const l = { link, bound: null as string | null };
    this.links.push(l);
    link.onFrame = (f) => this.receive(f, l);
    link.onClose = () => void this.links.splice(this.links.indexOf(l), 1);
    this.announce();
  }

  announce(): void {
    this.ts = Math.max(Date.now(), this.ts + 1);
    const p: Packet = { version: 1, type: 1, ttl: 7, timestamp: this.ts, sender: this.me.id, payload: encodeAnnounce({ nickname: this.nickname, noisePub: this.me.noisePub, signPub: this.me.signPub, neighbors: this.links.map((l) => l.bound).filter((b): b is string => !!b), burner: null }) };
    p.signature = ed25519.sign(signingBytes(p), this.me.signPriv);
    for (const l of this.links) void l.link.send(encodePacket(p)).catch(() => undefined);
  }

  private receive(frame: Uint8Array, from: { link: MeshLink; bound: string | null }): void {
    if (frame.length > 512) return void this.refused.push(`frame of ${frame.length} bytes`);
    const p = decodePacket(frame);
    if (!p) return void this.refused.push('not a packet');
    const sender = hex(p.sender);
    if (Math.abs(p.timestamp - Date.now()) > 120_000) return void this.refused.push('clock');
    if (p.ttl === 7 && from.bound && from.bound !== sender && p.type !== 1) return void this.refused.push('sender spoofing');
    const key = `${sender}-${p.timestamp}-${p.type}-${hex(p.payload)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (!KNOWN.has(p.type)) return void this.refused.push(`unknown type ${p.type}`);
    if (p.type === 0x21) return;
    if (p.type === 0x01) {
      const a = decodeAnnounce(p.payload);
      const ok = a && hex(peerIdOf(a.noisePub)) === sender && p.signature && signingBytesToVerify(p).some((m) => ed25519.verify(p.signature!, m, a.signPub));
      if (!ok) return void this.refused.push('announce');
      const known = this.peers.get(sender);
      if (known && hex(known.signPub) !== hex(a.signPub)) return void this.refused.push('signing key changed');
      if (p.ttl === 7 && !from.bound) from.bound = sender;
      this.peers.set(sender, a);
      if (!known) this.announce();
    }
    if (p.type === 0x03) {
      const known = this.peers.get(sender);
      if (!known || !p.signature || !signingBytesToVerify(p).some((m) => ed25519.verify(p.signature!, m, known.signPub))) return void this.refused.push('leave');
      this.peers.delete(sender);
    }
    if ((p.type === 0x10 || p.type === 0x11) && !p.recipient) return void this.refused.push('private packet without recipient');
    if (p.ttl <= 1 || (p.recipient && hex(p.recipient) === this.me.peerId)) return;
    this.relayed.push(p);
    const out = encodePacket({ ...p, ttl: p.ttl - 1 }, { pad: p.type === 0x10 || p.type === 0x11 });
    for (const l of this.links) if (l !== from) void l.link.send(out).catch(() => undefined);
  }
}
