/**
 * Far delivery: the same messages, dropped in a mailbox on public Nostr relays
 * when the other burner is not around. Off until the owner turns it on, because
 * it talks to servers of other people.
 *
 * What a relay gets to see
 *  - The mailbox, not the address. A Taproot output key is a valid Nostr key,
 *    so the simple way would be to write to it directly, and every relay would
 *    learn which on-chain address gets mail. Instead the key is shifted by a
 *    hash that changes every day:
 *        mailbox = key + H(key, day) * G
 *    Whoever knows the address can work the mailbox out. A relay that does not
 *    cannot turn it back. (One that hashes every address on the chain could
 *    still match them: this hides the owner from a curious relay, not from a
 *    determined one.)
 *  - A fresh sender key for every message, a time blurred by up to two days,
 *    and a padded length, as NIP-59 gift wraps do.
 *  - Nothing else. The message itself is sealed from burner to burner first
 *    (core/messaging.ts), so it also proves who wrote it.
 *
 * Unlike a Noise session this has no forward secrecy: someone who later gets
 * the burner's key can open mail that relays kept. The interface says "sealed",
 * and burning a burner is the remedy.
 */
import { gatedSocket } from '../chain/gate';
import { chacha20 } from '@noble/ciphers/chacha.js';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { taprootTweakPrivKey } from '@scure/btc-signer/utils.js';
import { b64, concat, randomBytes, text, wipe } from '../core/crypto';
import { bytesToHex, hexToBytes, taprootOutputKey } from '../core/keys';
import { openEnvelope, sealEnvelope } from '../core/messaging';
import type { KeyPair } from '../core/tx';

export const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];
const GIFT_WRAP = 1059;
const DAY = 86_400;
/** Relays may forget a message after this. */
const KEEP_DAYS = 3;

/* ---------------- NIP-44 v2 ---------------- */

const N = secp256k1.Point.Fn.ORDER;
const even = (x: Uint8Array) => concat(new Uint8Array([2]), x);

export function conversationKey(priv: Uint8Array, theirX: Uint8Array): Uint8Array {
  return extract(sha256, secp256k1.getSharedSecret(priv, even(theirX), true).slice(1), text.enc('nip44-v2'));
}

/** Padded lengths of NIP-44: rough steps, so a length says little. */
export function paddedLength(n: number): number {
  if (n <= 32) return 32;
  const power = 1 << (32 - Math.clz32(n - 1));
  const step = power <= 256 ? 32 : power / 8;
  return step * (Math.floor((n - 1) / step) + 1);
}

function messageKeys(conversation: Uint8Array, nonce: Uint8Array) {
  const k = expand(sha256, conversation, nonce, 76);
  return { key: k.slice(0, 32), iv: k.slice(32, 44), mac: k.slice(44) };
}

export function nip44Encrypt(plain: Uint8Array, conversation: Uint8Array, nonce = randomBytes(32)): string {
  if (plain.length < 1 || plain.length > 0xffff) throw new Error('This message is too long.');
  const { key, iv, mac } = messageKeys(conversation, nonce);
  const padded = new Uint8Array(2 + paddedLength(plain.length));
  padded.set([plain.length >> 8, plain.length & 0xff]);
  padded.set(plain, 2);
  const ct = chacha20(key, iv, padded);
  return b64.enc(concat(new Uint8Array([2]), nonce, ct, hmac(sha256, mac, concat(nonce, ct))));
}

export function nip44Decrypt(payload: string, conversation: Uint8Array): Uint8Array {
  const d = b64.dec(payload);
  if (d[0] !== 2 || d.length < 99) throw new Error('Unknown format.');
  const nonce = d.slice(1, 33);
  const ct = d.slice(33, -32);
  const { key, iv, mac } = messageKeys(conversation, nonce);
  const want = hmac(sha256, mac, concat(nonce, ct));
  const have = d.slice(-32);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= want[i] ^ have[i];
  if (diff) throw new Error('Changed on the way.');
  const padded = chacha20(key, iv, ct);
  const n = (padded[0] << 8) | padded[1];
  if (n < 1 || padded.length !== 2 + paddedLength(n)) throw new Error('Bad padding.');
  return padded.slice(2, 2 + n);
}

/* ---------------- mailboxes ---------------- */

const shift = (outputKey: Uint8Array, day: number): bigint => {
  const d = new Uint8Array(4);
  new DataView(d.buffer).setUint32(0, day);
  return BigInt('0x' + bytesToHex(schnorr.utils.taggedHash('GlobalBoost Burner/mailbox v1', concat(outputKey, d)))) % N;
};
export const dayOf = (seconds: number) => Math.floor(seconds / DAY);

/** Public side: where to drop mail for an address on a given day. */
export function mailboxOf(outputKey: Uint8Array, day: number): Uint8Array {
  const P = secp256k1.Point.fromBytes(even(outputKey));
  return P.add(secp256k1.Point.BASE.multiply(shift(outputKey, day))).toBytes(true).slice(1);
}

/** Private side: the key that opens that mailbox. The caller wipes it. */
export function mailboxKey(key: KeyPair, day: number): Uint8Array {
  const outputKey = taprootOutputKey(key.pub);
  const tweaked = taprootTweakPrivKey(key.priv);
  // The output key stands for the point with even y, so its private key may need flipping first.
  const flip = secp256k1.getPublicKey(tweaked, true)[0] === 3;
  const d = BigInt('0x' + bytesToHex(tweaked));
  wipe(tweaked);
  const m = ((flip ? N - d : d) + shift(outputKey, day)) % N;
  return hexToBytes(m.toString(16).padStart(64, '0'));
}

/* ---------------- events ---------------- */

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}
const eventId = (e: Omit<NostrEvent, 'id' | 'sig'>): Uint8Array => sha256(text.enc(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content])));

/** Seals a message for one burner and wraps it for the relays. */
export function wrapFor(key: KeyPair, theirOutputKey: Uint8Array, body: Uint8Array, now = Math.floor(Date.now() / 1000)): NostrEvent {
  const once = schnorr.utils.randomSecretKey();
  const mailbox = mailboxOf(theirOutputKey, dayOf(now));
  const blur = new DataView(randomBytes(4).buffer).getUint32(0) % (2 * DAY);
  const e = {
    pubkey: bytesToHex(schnorr.getPublicKey(once)),
    created_at: now - blur,
    kind: GIFT_WRAP,
    tags: [['p', bytesToHex(mailbox)], ['expiration', String(now + KEEP_DAYS * DAY)]],
    content: nip44Encrypt(sealEnvelope(key.priv, key.pub, theirOutputKey, body), conversationKey(once, mailbox)),
  };
  const id = eventId(e);
  const sig = schnorr.sign(id, once);
  wipe(once);
  return { ...e, id: bytesToHex(id), sig: bytesToHex(sig) };
}

/** Mailboxes to watch: the last days, today, and tomorrow for clocks that run ahead. */
export function mailboxesToWatch(outputKey: Uint8Array, now = Math.floor(Date.now() / 1000)): string[] {
  return Array.from({ length: KEEP_DAYS + 2 }, (_, i) => bytesToHex(mailboxOf(outputKey, dayOf(now) - KEEP_DAYS + i)));
}

/** Opens a wrap addressed to this burner. Null when it is not for us or not genuine. */
export function unwrap(key: KeyPair, e: NostrEvent, now = Math.floor(Date.now() / 1000)): { senderKey: Uint8Array; body: Uint8Array } | null {
  try {
    if (e.kind !== GIFT_WRAP || e.content.length > 60_000) return null;
    const id = eventId(e);
    if (bytesToHex(id) !== e.id || !schnorr.verify(hexToBytes(e.sig), id, hexToBytes(e.pubkey))) return null;
    const box = e.tags.find((t) => t[0] === 'p')?.[1];
    const mine = taprootOutputKey(key.pub);
    for (let day = dayOf(now) - KEEP_DAYS; day <= dayOf(now) + 1; day++) {
      if (bytesToHex(mailboxOf(mine, day)) !== box) continue;
      const priv = mailboxKey(key, day);
      try {
        return openEnvelope(key.priv, key.pub, nip44Decrypt(e.content, conversationKey(priv, hexToBytes(e.pubkey))));
      } finally {
        wipe(priv);
      }
    }
    return null;
  } catch {
    return null;
  }
}

/* ---------------- relays ---------------- */

/** Keeps a connection to a few relays, listens on our mailboxes and publishes. */
export class RelayClient {
  private sockets = new Map<string, WebSocket>();
  private retry = new Map<string, number>();
  private waiting = new Map<string, { resolve: (ok: boolean) => void; left: number }>();
  private seen = new Set<string>();
  private closed = false;

  constructor(
    urls: string[],
    private mailboxes: () => string[],
    private onEvent: (e: NostrEvent) => void,
    private onState: (connected: number) => void = () => undefined,
  ) {
    for (const u of urls) this.open(u);
  }

  get connected(): number {
    return [...this.sockets.values()].filter((s) => s.readyState === 1).length;
  }

  private open(url: string): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = gatedSocket(url);
    } catch {
      return;
    }
    this.sockets.set(url, ws);
    ws.onopen = () => {
      this.retry.set(url, 0);
      this.subscribe(ws);
      this.onState(this.connected);
    };
    ws.onmessage = (m) => this.read(String(m.data));
    ws.onclose = () => {
      this.onState(this.connected);
      if (this.closed || this.sockets.get(url) !== ws) return;
      const n = Math.min((this.retry.get(url) ?? 0) + 1, 7);
      this.retry.set(url, n);
      setTimeout(() => this.open(url), 1500 * 2 ** n);
    };
    ws.onerror = () => ws.close();
  }

  private subscribe(ws: WebSocket): void {
    // Wraps are backdated by up to two days, so look back further than we keep mail.
    ws.send(JSON.stringify(['REQ', 'mail', { kinds: [GIFT_WRAP], '#p': this.mailboxes(), since: Math.floor(Date.now() / 1000) - (KEEP_DAYS + 2) * DAY, limit: 200 }]));
  }
  /** Mailboxes change at midnight UTC. */
  renew(): void {
    for (const ws of this.sockets.values()) if (ws.readyState === 1) this.subscribe(ws);
  }

  private read(raw: string): void {
    let m: unknown[];
    try {
      m = JSON.parse(raw) as unknown[];
    } catch {
      return;
    }
    if (m[0] === 'OK' && typeof m[1] === 'string') {
      const w = this.waiting.get(m[1]);
      if (!w) return;
      if (m[2] === true || --w.left <= 0) (this.waiting.delete(m[1]), w.resolve(m[2] === true));
    }
    const e = m[0] === 'EVENT' ? (m[2] as NostrEvent) : null;
    if (e && typeof e.id === 'string' && !this.seen.has(e.id)) {
      this.seen.add(e.id);
      this.onEvent(e);
    }
  }

  /** True once at least one relay has taken it. */
  publish(e: NostrEvent): Promise<boolean> {
    const live = [...this.sockets.values()].filter((s) => s.readyState === 1);
    if (!live.length) return Promise.resolve(false);
    this.seen.add(e.id);
    return new Promise((resolve) => {
      const done = (ok: boolean) => (clearTimeout(timer), resolve(ok));
      const timer = setTimeout(() => (this.waiting.delete(e.id), resolve(false)), 8000);
      this.waiting.set(e.id, { resolve: done, left: live.length });
      for (const s of live) s.send(JSON.stringify(['EVENT', e]));
    });
  }

  close(): void {
    this.closed = true;
    for (const s of this.sockets.values()) s.close();
    this.sockets.clear();
  }
}
