/**
 * A mesh node: speaks Bitchat's protocol over whatever links it is given.
 *
 * It announces itself, learns who else is around, opens Noise sessions with
 * them, and passes on what is not for it. It knows nothing about wallets: what
 * travels inside a session is a type byte and some bytes, handed to `onPayload`.
 *
 * With one link (the usual case: one phone running Bitchat) it is a leaf. With
 * two or more it relays between them, so a browser can bridge people paired by
 * QR code to a Bluetooth mesh.
 *
 * Rules taken from Bitchat so that its phones accept us and we stay a good
 * neighbour: TTL 7 marks a packet as coming straight from its sender, clocks
 * may differ by two minutes, unknown packet types are dropped rather than
 * relayed, sync requests never travel, and when two sides start a handshake at
 * once the smaller peer ID keeps the initiator role.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '../core/keys';
import { concat, wipe } from '../core/crypto';
import { FragmentBuffer, framesFor } from './fragments';
import { decodeAnnounce, encodeAnnounce, encodePeerState, newIdentity, peerIdOf, type BurnerHint, type MeshIdentity } from './identity';
import type { LinkKind, MeshLink } from './link';
import { NoiseHandshake, NoiseTransport } from './noise';
import { decodePacket, DEFAULT_TTL, isBroadcast, MAX_SKEW_MS, PacketType, signingBytes, signingBytesToVerify, type Packet } from './packet';

export interface Peer {
  id: string;
  nickname: string;
  /** Null for a plain Bitchat device. */
  burner: BurnerHint | null;
  /** 1: on the other end of one of our links. Higher: through relays. */
  hops: number;
  linkId: string;
  linkKind: LinkKind;
  lastSeen: number;
  firstSeen: number;
  /** An encrypted session is ready. */
  session: boolean;
}

export interface NodeEvents {
  onPeers?: () => void;
  onPayload?: (peerId: string, type: number, body: Uint8Array) => void;
  onSession?: (peerId: string, open: boolean) => void;
  onLinks?: () => void;
}

export interface NodeOptions extends NodeEvents {
  nickname: string;
  /** Marks this node as a burner in its announces. Null: look like a plain Bitchat device (used by tests and the demo). */
  burner: BurnerHint | null;
  identity?: MeshIdentity;
  /** Pass on packets between links. */
  relay?: boolean;
  /**
   * How many nearby burners to open a session with unasked. In a crowd, everyone
   * greeting everyone would flood the air, so the rest wait until they are touched.
   */
  greet?: number;
  now?: () => number;
}

interface PeerState extends Peer {
  noisePub: Uint8Array;
  signPub: Uint8Array;
}

interface SessionState {
  transport: NoiseTransport | null;
  handshake: NoiseHandshake | null;
  startedAt: number;
  attempts: number;
  /** Payloads waiting for the session. */
  queue: { data: Uint8Array; at: number }[];
  /** Ciphertext that overtook the last handshake message. */
  early: Uint8Array[];
  failures: number;
}

/** A peer is gone when nothing genuine was heard from it for this long. Bitchat announces every 15 to 30 s. */
export const PRESENCE_MS = 75_000;
const ANNOUNCE_MS = 20_000;
const HANDSHAKE_MS = 8_000;
const MAX_ATTEMPTS = 3;
const QUEUE_MS = 60_000;
const SEEN_MS = 5 * 60_000;
const MAX_PEERS = 250;
/** Packets one link may bring in per second before the rest are ignored. */
const LINK_RATE = 80;

export class MeshNode {
  readonly me: MeshIdentity;
  private links = new Map<string, { link: MeshLink; bound: string | null; bucket: number; at: number }>();
  private peers = new Map<string, PeerState>();
  private sessions = new Map<string, SessionState>();
  private seen = new Map<string, number>();
  private fragments = new FragmentBuffer();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastAnnounce = 0;
  private lastStamp = 0;
  private stopped = false;

  constructor(private o: NodeOptions) {
    this.me = o.identity ?? newIdentity();
    this.timer = setInterval(() => this.tick(), 2000);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
  /** Bitchat tells packets apart by sender, type, time and content, so two identical ones must not share a millisecond. */
  private stamp(): number {
    this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
    return this.lastStamp;
  }

  /* ---------------- what the app sees ---------------- */

  list(): Peer[] {
    return [...this.peers.values()].map(({ noisePub: _n, signPub: _s, ...p }) => ({ ...p, session: !!this.sessions.get(p.id)?.transport }));
  }
  linkList(): { id: string; kind: LinkKind; peer: string | null }[] {
    return [...this.links.values()].map((l) => ({ id: l.link.id, kind: l.link.kind, peer: l.bound }));
  }
  /** The hash both ends of a session share, for binding something else to it. */
  sessionHash(peerId: string): Uint8Array | null {
    return this.sessions.get(peerId)?.transport?.hash ?? null;
  }
  noiseKeyOf(peerId: string): Uint8Array | null {
    return this.sessions.get(peerId)?.transport?.remoteStatic ?? null;
  }
  isPresent(peerId: string): boolean {
    const p = this.peers.get(peerId);
    return !!p && this.now() - p.lastSeen < PRESENCE_MS;
  }

  setBurner(hint: BurnerHint): void {
    this.o.burner = hint;
    this.announce();
  }

  addLink(link: MeshLink): void {
    if (this.stopped) return link.close();
    this.links.set(link.id, { link, bound: null, bucket: LINK_RATE, at: this.now() });
    link.onFrame = (f) => this.receive(f, link.id);
    link.onClose = () => this.dropLink(link.id);
    link.onReopen = () => this.announce();
    this.o.onLinks?.();
    this.announce();
    // The other side may still be settling in: say hello once more shortly after.
    setTimeout(() => this.links.has(link.id) && this.announce(), 2500);
  }

  private dropLink(id: string): void {
    if (!this.links.delete(id)) return;
    // Whoever we only knew through this link is out of reach now.
    for (const p of [...this.peers.values()]) if (p.linkId === id) this.forget(p.id);
    this.o.onLinks?.();
    this.o.onPeers?.();
  }

  removeLink(id: string): void {
    const l = this.links.get(id);
    if (!l) return;
    l.link.close();
    this.dropLink(id);
  }

  /** Says goodbye, closes every link and forgets every key. */
  stop(): void {
    if (this.stopped) return;
    this.broadcast(PacketType.leave, new Uint8Array(), true);
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    const links = [...this.links.values()];
    this.links.clear();
    // Give the goodbye a moment to leave before the pipes close.
    setTimeout(() => links.forEach((l) => l.link.close()), 250);
    for (const s of this.sessions.values()) s.transport?.destroy();
    this.sessions.clear();
    this.peers.clear();
    wipe(this.me.noisePriv);
    wipe(this.me.signPriv);
  }

  /**
   * Sends a typed payload inside the encrypted session with a peer, opening one
   * first when needed. False when the peer is not around.
   */
  send(peerId: string, type: number, body: Uint8Array): boolean {
    if (this.stopped || !this.peers.has(peerId)) return false;
    const data = concat(new Uint8Array([type]), body);
    const s = this.session(peerId);
    if (s.transport) this.sendSealed(peerId, s.transport, data);
    else {
      if (s.queue.length >= 32) return false;
      s.queue.push({ data, at: this.now() });
      if (!s.handshake) this.startHandshake(peerId);
    }
    return true;
  }

  /** Opens a session without sending anything yet. */
  greet(peerId: string): void {
    const s = this.peers.has(peerId) ? this.session(peerId) : null;
    if (s && !s.transport && !s.handshake) this.startHandshake(peerId);
  }

  /* ---------------- sending ---------------- */

  private transmit(p: Packet, opts: { except?: string; only?: string } = {}): void {
    const noise = p.type === PacketType.noiseHandshake || p.type === PacketType.noiseEncrypted;
    for (const { link } of this.links.values()) {
      if (link.id === opts.except || (opts.only && link.id !== opts.only)) continue;
      const push = async () => {
        for (const f of framesFor(p, noise, link.maxFrame)) await link.send(f);
      };
      const size = link.maxFrame;
      // A link that finds out it can carry less gets one more try with smaller frames.
      // Any other failure shows up as a closed link.
      void push().catch(() => (link.maxFrame < size ? push() : undefined)).catch(() => undefined);
    }
  }

  private broadcast(type: number, payload: Uint8Array, signed: boolean): void {
    const p: Packet = { version: 1, type, ttl: DEFAULT_TTL, timestamp: this.stamp(), sender: this.me.id, payload };
    if (signed) p.signature = ed25519.sign(signingBytes(p), this.me.signPriv);
    this.markSeen(p);
    this.transmit(p);
  }

  private direct(peerId: string, type: number, payload: Uint8Array): void {
    const p: Packet = { version: 1, type, ttl: DEFAULT_TTL, timestamp: this.stamp(), sender: this.me.id, recipient: hexToBytes(peerId), payload };
    this.markSeen(p);
    const via = this.peers.get(peerId)?.linkId;
    this.transmit(p, via && this.links.has(via) ? { only: via } : {});
  }

  announce(): void {
    if (this.stopped || this.links.size === 0) return;
    this.lastAnnounce = this.now();
    const neighbors = [...this.links.values()].map((l) => l.bound).filter((x): x is string => !!x);
    // A leaf keeps its neighbour list to itself: it would only tell listeners who sits next to whom.
    this.broadcast(PacketType.announce, encodeAnnounce({ nickname: this.o.nickname, noisePub: this.me.noisePub, signPub: this.me.signPub, neighbors: this.links.size > 1 ? neighbors : [], burner: this.o.burner }), true);
  }

  /* ---------------- receiving ---------------- */

  private dedupeKey(p: Packet): string {
    return `${bytesToHex(p.sender)}:${p.type}:${p.timestamp}:${bytesToHex(sha256(p.payload).slice(0, 8))}`;
  }
  private markSeen(p: Packet): boolean {
    const k = this.dedupeKey(p);
    if (this.seen.has(k)) return false;
    this.seen.set(k, this.now());
    if (this.seen.size > 2000) for (const old of [...this.seen.keys()].slice(0, 500)) this.seen.delete(old);
    return true;
  }

  private receive(frame: Uint8Array, linkId: string): void {
    const l = this.links.get(linkId);
    if (!l || this.stopped) return;
    const t = this.now();
    l.bucket = Math.min(LINK_RATE, l.bucket + ((t - l.at) / 1000) * LINK_RATE);
    l.at = t;
    if (l.bucket < 1) return;
    l.bucket--;
    const p = decodePacket(frame);
    if (p) this.handle(p, linkId, false);
  }

  private handle(p: Packet, linkId: string, joined: boolean): void {
    const from = bytesToHex(p.sender);
    const l = this.links.get(linkId);
    if (!l || from === this.me.peerId) return;
    if (Math.abs(p.timestamp - this.now()) > MAX_SKEW_MS && !p.rsr) return;
    // Straight from the neighbour means from the neighbour we know on this link.
    if (!joined && p.ttl >= DEFAULT_TTL && l.bound && l.bound !== from && p.type !== PacketType.announce) return;
    if (!this.markSeen(p)) return;
    const mine = !isBroadcast(p) && bytesToHex(p.recipient!) === this.me.peerId;

    switch (p.type) {
      case PacketType.announce:
        if (!this.onAnnounce(p, from, linkId)) return;
        break;
      case PacketType.leave:
        if (!this.verified(p, from)) return;
        this.forget(from);
        this.o.onPeers?.();
        break;
      case PacketType.noiseHandshake:
        if (mine) return this.onHandshake(from, p.payload);
        break;
      case PacketType.noiseEncrypted:
        if (mine) return this.onCiphertext(from, p.payload);
        break;
      case PacketType.fragment:
        if (mine || isBroadcast(p)) {
          const whole = this.fragments.add(p, this.now());
          const inner = whole && decodePacket(whole);
          // Fragments were already passed on one by one, so the joined packet stays here.
          if (inner && bytesToHex(inner.sender) === from) this.handle({ ...inner, ttl: p.ttl }, linkId, true);
          if (mine) return;
        }
        break;
      case PacketType.requestSync:
        return; // link-local, and we keep no public history to serve
      case PacketType.message:
      case PacketType.courier:
      case PacketType.file:
      case PacketType.board:
      case PacketType.prekeys:
      case PacketType.group:
      case PacketType.ping:
      case PacketType.pong:
      case PacketType.nostrCarrier:
      case PacketType.voice:
        break; // nothing for a wallet here, but others may want it
      default:
        return;
    }
    if (mine || joined || this.o.relay === false || this.links.size < 2 || p.ttl <= 1) return;
    // Flood with a little jitter, never back where it came from. Dense meshes cap the depth, as Bitchat does.
    const ttl = Math.min(p.ttl, isBroadcast(p) && this.links.size >= 6 ? 5 : DEFAULT_TTL) - 1;
    setTimeout(() => !this.stopped && this.transmit({ ...p, ttl }, { except: linkId }), 10 + Math.random() * 30);
  }

  private verified(p: Packet, from: string, key = this.peers.get(from)?.signPub): boolean {
    if (!p.signature || !key) return false;
    try {
      return signingBytesToVerify(p).some((m) => ed25519.verify(p.signature!, m, key));
    } catch {
      return false;
    }
  }

  private onAnnounce(p: Packet, from: string, linkId: string): boolean {
    const a = decodeAnnounce(p.payload);
    // The ID must be the hash of the key, and the packet must be signed with the announced signing key.
    if (!a || bytesToHex(peerIdOf(a.noisePub)) !== from || !this.verified(p, from, a.signPub)) return false;
    const known = this.peers.get(from);
    // First key wins: a copied Noise key with somebody else's signing key is refused.
    if (known && bytesToHex(known.signPub) !== bytesToHex(a.signPub)) return false;
    if (!known && this.peers.size >= MAX_PEERS) return true;
    const l = this.links.get(linkId)!;
    const hops = Math.max(1, DEFAULT_TTL - p.ttl + 1);
    if (hops === 1 && !l.bound) {
      l.bound = from;
      this.o.onLinks?.();
    }
    const t = this.now();
    // Keep the shortest way there, but follow the peer when that way goes quiet.
    const keep = known && known.hops < hops && t - known.lastSeen < ANNOUNCE_MS * 2 && this.links.has(known.linkId);
    this.peers.set(from, {
      id: from, nickname: a.nickname, burner: a.burner, noisePub: a.noisePub, signPub: a.signPub,
      hops: keep ? known.hops : hops, linkId: keep ? known.linkId : linkId, linkKind: keep ? known.linkKind : l.link.kind,
      lastSeen: t, firstSeen: known?.firstSeen ?? t, session: false,
    });
    if (!known) {
      // Answer a new face so it learns about us without waiting for the next round.
      if (t - this.lastAnnounce > 1500) this.announce();
      if (a.burner && this.o.burner) this.greetSoon(from);
    }
    this.o.onPeers?.();
    return true;
  }

  private roomToGreet(): boolean {
    return [...this.sessions.values()].filter((s) => s.transport || s.handshake).length < (this.o.greet ?? 8);
  }

  /** Opens sessions with the first few burners around. The smaller ID starts, the other waits a moment. */
  private greetSoon(peerId: string): void {
    const wait = this.me.peerId < peerId ? 150 + Math.random() * 400 : 3000 + Math.random() * 1000;
    setTimeout(() => !this.stopped && this.peers.has(peerId) && this.roomToGreet() && this.greet(peerId), wait);
  }

  private forget(peerId: string): void {
    this.peers.delete(peerId);
    const s = this.sessions.get(peerId);
    this.sessions.delete(peerId);
    if (s?.transport) {
      s.transport.destroy();
      this.o.onSession?.(peerId, false);
    }
    for (const l of this.links.values()) if (l.bound === peerId) l.bound = null;
  }

  /* ---------------- sessions ---------------- */

  private session(peerId: string): SessionState {
    let s = this.sessions.get(peerId);
    if (!s) this.sessions.set(peerId, (s = { transport: null, handshake: null, startedAt: 0, attempts: 0, queue: [], early: [], failures: 0 }));
    return s;
  }
  private statics() {
    return { priv: this.me.noisePriv, pub: this.me.noisePub };
  }

  private startHandshake(peerId: string): void {
    const s = this.session(peerId);
    s.handshake = new NoiseHandshake(true, this.statics());
    s.startedAt = this.now();
    s.attempts++;
    this.direct(peerId, PacketType.noiseHandshake, s.handshake.write());
  }

  private onHandshake(from: string, d: Uint8Array): void {
    if (!this.peers.has(from)) return; // unknown until it has announced itself
    const s = this.session(from);
    try {
      if (d.length === 32) {
        // Both started at once: the smaller ID stays initiator and the other side answers it.
        if (s.handshake?.initiator && this.me.peerId < from && this.now() - s.startedAt < HANDSHAKE_MS) return;
        // A session that works is kept until the new one has proven itself.
        s.handshake = new NoiseHandshake(false, this.statics());
        s.startedAt = this.now();
        s.handshake.read(d);
        return this.direct(from, PacketType.noiseHandshake, s.handshake.write());
      }
      const h = s.handshake;
      if (!h) return;
      h.read(d);
      if (h.initiator) this.direct(from, PacketType.noiseHandshake, h.write());
      // The key that was just proven must be the one this ID is made from.
      if (bytesToHex(peerIdOf(h.remoteStatic!)) !== from) throw new Error('Wrong key.');
      this.establish(from, s, h.finish());
    } catch {
      s.handshake = null; // the timer tries again if something is waiting
    }
  }

  private establish(peerId: string, s: SessionState, transport: NoiseTransport): void {
    s.transport?.destroy();
    s.transport = transport;
    s.handshake = null;
    s.attempts = 0;
    s.failures = 0;
    const p = this.peers.get(peerId);
    if (p) p.lastSeen = this.now();
    this.sendSealed(peerId, transport, concat(new Uint8Array([0x21]), encodePeerState(this.me.signPub)));
    this.o.onSession?.(peerId, true);
    const queue = s.queue;
    s.queue = [];
    for (const q of queue) if (this.now() - q.at < QUEUE_MS) this.sendSealed(peerId, transport, q.data);
    const early = s.early;
    s.early = [];
    for (const c of early) this.onCiphertext(peerId, c);
    this.o.onPeers?.();
  }

  private sendSealed(peerId: string, t: NoiseTransport, data: Uint8Array): void {
    this.direct(peerId, PacketType.noiseEncrypted, t.encrypt(data));
  }

  private onCiphertext(from: string, d: Uint8Array): void {
    if (!this.peers.has(from)) return;
    const s = this.session(from);
    if (s.handshake && s.early.length < 4) {
      // May belong to the session that is just being made. Try the old keys first.
      try {
        if (s.transport) return this.deliver(from, s, s.transport.decrypt(d));
      } catch {
        /* keep it for the new session */
      }
      s.early.push(d);
      return;
    }
    if (!s.transport) {
      // They think we have a session and we do not (this page was reloaded): make a new one.
      if (this.now() - s.startedAt > HANDSHAKE_MS) this.startHandshake(from);
      return;
    }
    let plain: Uint8Array;
    try {
      plain = s.transport.decrypt(d);
    } catch {
      // One bad packet proves nothing: anyone can forge garbage. A run of them means the keys no longer match.
      if (++s.failures >= 4 && this.now() - s.startedAt > 15_000) this.startHandshake(from);
      return;
    }
    this.deliver(from, s, plain);
  }

  private deliver(from: string, s: SessionState, plain: Uint8Array): void {
    s.failures = 0;
    const p = this.peers.get(from);
    if (p) p.lastSeen = this.now();
    if (plain.length) this.o.onPayload?.(from, plain[0], plain.slice(1));
  }

  /* ---------------- housekeeping ---------------- */

  private tick(): void {
    const t = this.now();
    // Quiet when settled, eager while alone.
    const every = this.peers.size ? ANNOUNCE_MS : 6000;
    if (this.links.size && t - this.lastAnnounce > every + Math.random() * 3000) this.announce();
    let changed = false;
    for (const p of [...this.peers.values()]) {
      if (t - p.lastSeen > PRESENCE_MS) {
        this.forget(p.id);
        changed = true;
      }
    }
    for (const [id, s] of this.sessions) {
      if (s.handshake && t - s.startedAt > HANDSHAKE_MS) {
        s.handshake = null;
        if (!s.transport && s.attempts < MAX_ATTEMPTS && this.peers.has(id)) this.startHandshake(id);
        else s.attempts = 0;
      }
      s.queue = s.queue.filter((q) => t - q.at < QUEUE_MS);
    }
    // Someone left, or a greeting was lost: turn to the nearest burner we have not met yet.
    if (this.o.burner && this.roomToGreet()) {
      const next = [...this.peers.values()].filter((p) => p.burner && t - p.firstSeen > 6000 && t - (this.sessions.get(p.id)?.startedAt ?? 0) > 45_000).sort((a, b) => a.hops - b.hops)[0];
      if (next) this.greet(next.id);
    }
    for (const [k, at] of this.seen) {
      if (t - at < SEEN_MS) break;
      this.seen.delete(k);
    }
    if (changed) this.o.onPeers?.();
  }
}
