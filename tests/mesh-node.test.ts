/** Whole nodes talking over in-memory links, including through a model of a stock Bitchat phone. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { text } from '../src/core/crypto';
import { bytesToHex as hex } from '../src/core/keys';
import { encodeAnnounce, newIdentity } from '../src/mesh/identity';
import { memoryPair } from '../src/mesh/link';
import { MeshNode, PRESENCE_MS } from '../src/mesh/node';
import { encodePacket, signingBytes, type Packet } from '../src/mesh/packet';
import { BitchatPhone } from './helpers/bitchat-phone';

interface Rig {
  node: MeshNode;
  got: { from: string; type: number; text: string }[];
}
const nodes: MeshNode[] = [];
function burner(nickname: string, extra: Partial<ConstructorParameters<typeof MeshNode>[0]> = {}): Rig {
  const got: Rig['got'] = [];
  const node = new MeshNode({ nickname, burner: { open: true }, onPayload: (from, type, body) => type !== 0x21 && got.push({ from, type, text: text.dec(body) }), ...extra });
  nodes.push(node);
  return { node, got };
}
const settle = (ms = 6000) => vi.advanceTimersByTimeAsync(ms);
const peer = (r: Rig, nickname: string) => r.node.list().find((p) => p.nickname === nickname);

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  nodes.splice(0).forEach((n) => n.stop());
  vi.useRealTimers();
});

describe('two burners through one stock Bitchat phone', () => {
  async function room() {
    const phone = new BitchatPhone('anna');
    const [a, b] = [burner('Neon Fox'), burner('Iron Kite')];
    for (const r of [a, b]) {
      const [ours, theirs] = memoryPair('bluetooth');
      phone.addLink(theirs);
      r.node.addLink(ours);
    }
    await settle();
    return { phone, a, b };
  }

  it('find each other, open a session and exchange payloads the phone cannot read', async () => {
    const { phone, a, b } = await room();
    expect(phone.peers.size).toBe(2);
    expect(peer(a, 'anna')).toMatchObject({ hops: 1, burner: null });
    expect(peer(a, 'Iron Kite')).toMatchObject({ hops: 2, burner: { open: true }, session: true });
    const secret = 'five for the coffee';
    expect(a.node.send(peer(a, 'Iron Kite')!.id, 0x47, text.enc(secret))).toBe(true);
    await settle(500);
    expect(b.got).toEqual([{ from: a.node.me.peerId, type: 0x47, text: secret }]);
    expect(phone.refused).toEqual([]);
    expect(phone.relayed.some((p) => p.type === 0x11)).toBe(true);
    expect(phone.relayed.every((p) => !new TextDecoder().decode(p.payload).includes('coffee'))).toBe(true);
    // Both sides hold the same session hash, which cards are signed over.
    expect(hex(a.node.sessionHash(b.node.me.peerId)!)).toBe(hex(b.node.sessionHash(a.node.me.peerId)!));
  });

  it('carry payloads larger than one Bluetooth write', async () => {
    const { phone, a, b } = await room();
    const long = 'x'.repeat(3000);
    a.node.send(b.node.me.peerId, 0x47, text.enc(long));
    await settle(500);
    expect(b.got[0].text).toBe(long);
    expect(phone.refused).toEqual([]);
  });

  it('notice someone leaving, and someone who just goes silent', async () => {
    const { a, b, phone } = await room();
    b.node.stop();
    await settle(1000);
    expect(peer(a, 'Iron Kite')).toBeUndefined();
    phone.links.splice(0); // the phone walks off without a word
    await settle(PRESENCE_MS + 5000);
    expect(a.node.list()).toEqual([]);
  });

  it('recover when one side lost its keys', async () => {
    const { a, b, phone } = await room();
    const id = a.node.me;
    // The same identity comes back without its sessions, as after a crash.
    const [ours, theirs] = memoryPair('bluetooth');
    const again = burner('Neon Fox', { identity: { ...id, noisePriv: id.noisePriv.slice(), signPriv: id.signPriv.slice() } });
    a.node.linkList().forEach((l) => a.node.removeLink(l.id));
    phone.addLink(theirs);
    again.node.addLink(ours);
    await settle(8000);
    b.node.send(id.peerId, 0x47, text.enc('still there?'));
    await settle(20_000);
    b.node.send(id.peerId, 0x47, text.enc('and now?'));
    await settle(2000);
    expect(again.got.map((g) => g.text)).toContain('and now?');
  });
});

describe('a burner as a bridge', () => {
  it('relays between a QR-paired friend and the Bluetooth mesh, within the hop limit', async () => {
    const phone = new BitchatPhone('anna');
    const [far, bridge, friend] = [burner('Far'), burner('Bridge'), burner('Friend')];
    const wire = (x: { addLink(l: never): void }, y: { addLink(l: never): void }) => memoryPair('pair', 512).forEach((l, i) => (i ? y : x).addLink(l as never));
    wire(phone, far.node);
    wire(phone, bridge.node);
    wire(bridge.node, friend.node);
    await settle(9000);
    expect(peer(friend, 'Far')?.hops).toBe(3);
    friend.node.send(far.node.me.peerId, 0x47, text.enc('hello over three hops'));
    await settle(3000);
    expect(far.got.map((g) => g.text)).toEqual(['hello over three hops']);
    expect(bridge.got).toEqual([]);
    expect(phone.refused).toEqual([]);
  });

  it('does not loop in a ring', async () => {
    const ring = ['A', 'B', 'C'].map((n) => burner(n));
    ring.forEach((r, i) => {
      const [x, y] = memoryPair('pair');
      r.node.addLink(x);
      ring[(i + 1) % 3].node.addLink(y);
    });
    await settle();
    ring[0].node.send(ring[1].node.me.peerId, 0x47, text.enc('once'));
    await settle(1000);
    expect(ring[1].got.map((g) => g.text)).toEqual(['once']);
  });
});

describe('strangers with bad intentions', () => {
  const announce = (id: ReturnType<typeof newIdentity>, over: Partial<Packet> = {}, signWith = id.signPriv, signPub = id.signPub): Uint8Array => {
    const p: Packet = { version: 1, type: 1, ttl: 7, timestamp: Date.now(), sender: id.id, payload: encodeAnnounce({ nickname: 'Mallory', noisePub: id.noisePub, signPub, neighbors: [], burner: { open: true } }), ...over };
    p.signature = ed25519.sign(signingBytes(p), signWith);
    return encodePacket(p);
  };
  async function target() {
    const r = burner('Neon Fox');
    const [ours, theirs] = memoryPair();
    r.node.addLink(ours);
    await settle(100);
    return { r, inject: async (f: Uint8Array) => (await Promise.all([theirs.send(f), settle(50)]), undefined) };
  }

  it('cannot announce with a wrong ID, a bad signature or a stale clock', async () => {
    const { r, inject } = await target();
    const m = newIdentity();
    await inject(announce(m, { sender: new Uint8Array(8).fill(1) }));
    await inject(announce(m, {}, newIdentity().signPriv));
    await inject(announce(m, { timestamp: Date.now() - 10 * 60_000 }));
    expect(r.node.list()).toEqual([]);
    await inject(announce(m));
    expect(r.node.list()).toHaveLength(1);
  });

  it('cannot take over a known ID with another signing key', async () => {
    const { r, inject } = await target();
    const victim = newIdentity();
    await inject(announce(victim));
    const thief = newIdentity();
    await inject(announce(victim, { timestamp: Date.now() + 5, payload: encodeAnnounce({ nickname: 'Thief', noisePub: victim.noisePub, signPub: thief.signPub, neighbors: [], burner: null }) }, thief.signPriv));
    expect(r.node.list().map((p) => p.nickname)).toEqual(['Mallory']);
  });

  it('cannot make someone else leave', async () => {
    const { r, inject } = await target();
    const victim = newIdentity();
    await inject(announce(victim));
    const leave: Packet = { version: 1, type: 3, ttl: 6, timestamp: Date.now(), sender: victim.id, payload: new Uint8Array() };
    await inject(encodePacket(leave));
    leave.signature = ed25519.sign(signingBytes(leave), newIdentity().signPriv);
    await inject(encodePacket(leave));
    expect(r.node.list()).toHaveLength(1);
  });

  it('cannot drown the node: one link is capped', async () => {
    const { r, inject } = await target();
    for (let i = 0; i < 300; i++) void inject(announce(newIdentity()));
    await settle(200);
    expect(r.node.list().length).toBeLessThan(120);
  });

  it('a crowd is not greeted all at once', async () => {
    const hub = new BitchatPhone('hub');
    const me = burner('Me', { greet: 3 });
    const crowd = Array.from({ length: 10 }, (_, i) => burner(`B${i}`, { greet: 0 }));
    for (const r of [me, ...crowd]) {
      const [a, b] = memoryPair('bluetooth');
      hub.addLink(b);
      r.node.addLink(a);
    }
    await settle(10_000);
    expect(me.node.list().filter((p) => p.burner)).toHaveLength(10);
    expect(me.node.list().filter((p) => p.session)).toHaveLength(3);
    // Touching someone else opens a session with them on demand.
    const other = me.node.list().find((p) => p.burner && !p.session)!;
    me.node.greet(other.id);
    await settle(500);
    expect(me.node.list().find((p) => p.id === other.id)!.session).toBe(true);
  });
});

it('a node that stops wipes its keys and is someone new next time', () => {
  const a = burner('Neon Fox').node;
  const id = a.me.peerId;
  a.stop();
  expect(a.me.noisePriv.every((b) => b === 0)).toBe(true);
  expect(burner('Neon Fox').node.me.peerId).not.toBe(id);
});
