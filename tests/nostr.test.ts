/** Far delivery: NIP-44 against its official vector, mailboxes, wraps and the relay client. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { text } from '../src/core/crypto';
import { bytesToHex as hex, hexToBytes as raw, publicKey, taprootOutputKey } from '../src/core/keys';
import type { KeyPair } from '../src/core/tx';
import { conversationKey, dayOf, mailboxesToWatch, mailboxKey, mailboxOf, nip44Decrypt, nip44Encrypt, paddedLength, RelayClient, unwrap, wrapFor, type NostrEvent } from '../src/energy/nostr';

const person = (name: string): KeyPair => {
  const priv = sha256(text.enc('nostr test ' + name));
  return { priv, pub: publicKey(priv) };
};
const people = ['a', 'b', 'c', 'd', 'e', 'f'].map(person);
const [alice, bob, eve] = people;
const key = (k: KeyPair) => taprootOutputKey(k.pub);

describe('NIP-44 v2', () => {
  const sec = (n: number) => raw(n.toString(16).padStart(64, '0'));
  const pub = (n: number) => secp256k1.getPublicKey(sec(n), true).slice(1);
  it('matches the official vector', () => {
    const c = conversationKey(sec(1), pub(2));
    expect(hex(c)).toBe('c41c775356fd92eadc63ff5a0dc1da211b268cbea22316767095b2871ea1412d');
    expect(hex(conversationKey(sec(2), pub(1)))).toBe(hex(c));
    const payload = 'AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABee0G5VSK0/9YypIObAtDKfYEAjD35uVkHyB0F4DwrcNaCXlCWZKaArsGrY6M9wnuTMxWfp1RTN9Xga8no+kF5Vsb';
    expect(nip44Encrypt(text.enc('a'), c, sec(1))).toBe(payload);
    expect(text.dec(nip44Decrypt(payload, c))).toBe('a');
    expect(() => nip44Decrypt(payload.slice(0, -4) + 'AAAA', c)).toThrow();
  });
  it('pads as specified', () => {
    for (const [n, want] of [[1, 32], [32, 32], [33, 64], [65, 96], [97, 128], [224, 224], [225, 256], [257, 320], [321, 384], [513, 640], [1024, 1024], [65535, 65536]]) expect(paddedLength(n)).toBe(want);
  });
});

describe('mailboxes', () => {
  const now = 1_800_000_000;
  it('sender and owner agree on the mailbox, whatever the parity of the keys', () => {
    for (const k of people) for (const day of [0, 1, 20_833]) expect(hex(schnorr.getPublicKey(mailboxKey(k, day)))).toBe(hex(mailboxOf(key(k), day)));
  });
  it('never shows the address and changes every day', () => {
    const e = wrapFor(alice, key(bob), text.enc('hello'), now);
    const seen = JSON.stringify(e);
    expect(seen).not.toContain(hex(key(bob)));
    expect(seen).not.toContain(hex(key(alice)));
    expect(hex(mailboxOf(key(bob), dayOf(now)))).not.toBe(hex(mailboxOf(key(bob), dayOf(now) + 1)));
    expect(mailboxesToWatch(key(bob), now)).toContain(e.tags[0][1]);
    expect(e.created_at).toBeLessThanOrEqual(now);
    expect(e.created_at).toBeGreaterThan(now - 2 * 86400 - 1);
    expect(wrapFor(alice, key(bob), text.enc('hello'), now).pubkey).not.toBe(e.pubkey);
  });
  it('opens for its owner, names the sender, and for nobody else', () => {
    const e = wrapFor(alice, key(bob), text.enc('hello'), now);
    const o = unwrap(bob, e, now + 2 * 86400)!;
    expect([text.dec(o.body), hex(o.senderKey)]).toEqual(['hello', hex(key(alice))]);
    expect(unwrap(eve, e, now)).toBeNull();
    expect(unwrap(bob, { ...e, content: e.content.replace(/.$/, 'A') }, now)).toBeNull();
    expect(unwrap(bob, { ...e, created_at: e.created_at + 1 }, now)).toBeNull();
  });
});

describe('relay client', () => {
  /** A relay in memory: stores events, answers subscriptions, sends OK. */
  const store: NostrEvent[] = [];
  const subs = new Set<{ ws: FakeSocket; boxes: string[] }>();
  class FakeSocket {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((m: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
      setTimeout(() => (url.includes('down') ? this.close() : ((this.readyState = 1), this.onopen?.())), 5);
    }
    send(s: string) {
      const m = JSON.parse(s) as [string, ...unknown[]];
      if (m[0] === 'REQ') {
        const boxes = (m[2] as { '#p': string[] })['#p'];
        subs.add({ ws: this, boxes });
        store.filter((e) => boxes.includes(e.tags[0][1])).forEach((e) => this.push(['EVENT', 'mail', e]));
      } else {
        const e = m[1] as NostrEvent;
        store.push(e);
        this.push(['OK', e.id, true, '']);
        subs.forEach((x) => x.boxes.includes(e.tags[0][1]) && x.ws.push(['EVENT', 'mail', e]));
      }
    }
    push(m: unknown) {
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(m) }), 1);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    store.length = 0;
    subs.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('delivers once, now or later, and copes with a dead relay', async () => {
    const got: string[] = [];
    const client = (k: KeyPair, on: (e: NostrEvent) => void) => new RelayClient(['wss://one.test', 'wss://two.test', 'wss://down.test'], () => mailboxesToWatch(key(k)), on);
    const a = client(alice, () => undefined);
    await vi.advanceTimersByTimeAsync(50);
    expect(a.connected).toBe(2);
    const sent = a.publish(wrapFor(alice, key(bob), text.enc('while you were away')));
    await vi.advanceTimersByTimeAsync(50);
    expect(await sent).toBe(true);
    // Bob comes online later and finds it, once, although two relays have it.
    const b = client(bob, (e) => got.push(text.dec(unwrap(bob, e)!.body)));
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toEqual(['while you were away']);
    a.close();
    b.close();
  });
  it('says so when no relay is reachable', async () => {
    const a = new RelayClient(['wss://down.test'], () => [], () => undefined);
    await vi.advanceTimersByTimeAsync(20);
    expect(await a.publish(wrapFor(alice, key(bob), text.enc('x')))).toBe(false);
    a.close();
  });
});
