/** Our packets against Bitchat's own wire-format vectors (docs/wire-format-test-vectors.json, public domain). */
import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex as hex, hexToBytes as raw } from '../src/core/keys';
import { concat } from '../src/core/crypto';
import { FragmentBuffer, framesFor, splitFrame } from '../src/mesh/fragments';
import { cleanName, decodeAnnounce, encodeAnnounce, encodePeerState, peerIdOf } from '../src/mesh/identity';
import { FrameReader } from '../src/mesh/link';
import { NoiseHandshake } from '../src/mesh/noise';
import { decodePacket, encodePacket, frameLength, pad, signingBytes, signingBytesToVerify, signingSize, wireSize, type Packet } from '../src/mesh/packet';
import v from './vectors/bitchat-wire-format.json';
import noise from './vectors/noise-xx.json';

describe('Bitchat packets', () => {
  for (const f of v.binaryProtocol.frames) {
    it(`encodes and reads ${f.name}`, () => {
      const p: Packet = {
        version: f.version as 1 | 2, type: f.type, ttl: f.ttl, timestamp: f.timestampMillis, sender: raw(f.senderID), payload: raw(f.payloadHex), rsr: f.isRSR || undefined,
        recipient: f.recipientID ? raw(f.recipientID) : undefined, signature: f.signatureHex ? raw(f.signatureHex) : undefined, route: f.route?.map(raw),
      };
      expect(hex(encodePacket(p))).toBe(f.unpaddedHex);
      expect(hex(encodePacket(p, { pad: true }))).toBe(f.paddedHex);
      for (const h of [f.unpaddedHex, f.paddedHex]) {
        const d = decodePacket(raw(h))!;
        expect(hex(d.payload)).toBe(f.payloadHex);
        expect(hex(d.sender)).toBe(f.senderID);
        expect(d.ttl).toBe(f.ttl);
        expect(d.route?.map(hex)).toEqual(f.route);
        expect(hex(encodePacket(d))).toBe(f.unpaddedHex);
      }
      expect(frameLength(raw(f.paddedHex))).toBe(f.unpaddedHex.length / 2);
    });
  }

  it('pads to the same sizes', () => {
    for (const c of v.padding.wireBlockSizes) expect(wireSize(c.inputLength)).toBe(c.targetLength);
    for (const c of v.padding.signingBlockSizes) expect(signingSize(c.inputLength)).toBe(c.targetLength);
    for (const c of v.padding.pkcs7Samples) expect(hex(pad(raw(c.inputHex), c.targetLength))).toBe(c.paddedHex);
  });

  for (const c of v.wirePayloadInterop.cases) {
    it(`verifies a foreign signature and relays the exact bytes: ${c.name}`, () => {
      const p = decodePacket(raw(c.wireFrameHex))!;
      expect(new TextDecoder().decode(p.payload)).toBe(c.payloadUTF8);
      expect(hex(signingBytes(p))).toBe(c.signingPreimageHex);
      expect(signingBytesToVerify(p).some((m) => ed25519.verify(p.signature!, m, raw(v.inputs.signingPublicKey)))).toBe(true);
      expect(hex(encodePacket({ ...p, ttl: c.relayTTL, rsr: c.relayIsRSR }))).toBe(c.relayedWireFrameHex);
      // Apple's Ed25519 is randomised, so our signature differs in bytes and must verify under the same key.
      expect(ed25519.verify(ed25519.sign(signingBytes(p), raw(v.inputs.signingSeed)), raw(c.signingPreimageHex), raw(v.inputs.signingPublicKey))).toBe(true);
    });
  }

  it('reads and writes announces, and skips the burner record Bitchat does not know', () => {
    const [minimal, full] = v.announcementPacket.cases;
    const a = decodeAnnounce(raw(minimal.encodedHex))!;
    expect(a).toMatchObject({ nickname: 'alice', burner: null, neighbors: [] });
    expect(hex(encodeAnnounce(a))).toBe(minimal.encodedHex);
    expect(decodeAnnounce(raw(full.encodedHex))!.neighbors).toEqual(full.directNeighbors);
    const ours = encodeAnnounce({ ...a, burner: { open: true } });
    expect(hex(ours)).toBe(minimal.encodedHex + '47020101');
    expect(decodeAnnounce(ours)!.burner).toEqual({ open: true });
    expect(hex(peerIdOf(raw(v.peerID.publicKeyHex)))).toBe(v.peerID.shortPeerID);
  });

  it('states its signing key inside the session the way Bitchat expects', () => {
    expect(hex(encodePeerState(raw(v.inputs.signingPublicKey)))).toBe('0101010002' + '20' + v.inputs.signingPublicKey);
  });

  it('splits and joins fragments', () => {
    const f = v.fragmentation;
    const inner = decodePacket(raw(f.innerFrameHex))!;
    const buffer = new FragmentBuffer();
    const theirs = f.fragmentPayloadsHex.map((h): Packet => ({ ...inner, type: 0x20, payload: raw(h) }));
    expect(buffer.add(theirs[2], 0)).toBeNull();
    expect(buffer.add(theirs[0], 0)).toBeNull();
    expect(buffer.add(theirs[0], 0)).toBeNull(); // a repeat changes nothing
    expect(hex(buffer.add(theirs[1], 0)!)).toBe(f.innerFrameHex);

    const big: Packet = { version: 1, type: 0x11, ttl: 7, timestamp: 1, sender: raw(v.inputs.senderID), recipient: raw(v.inputs.recipientID), payload: new Uint8Array(1500).map((_, i) => i * 7) };
    const frames = framesFor(big, true, 182); // an iPhone's usual limit
    expect(frames.length).toBeGreaterThan(5);
    let whole: Uint8Array | null = null;
    for (const fr of frames) {
      expect(fr.length).toBeLessThanOrEqual(182);
      whole = buffer.add(decodePacket(fr)!, 0) ?? whole;
    }
    expect(hex(decodePacket(whole!)!.payload)).toBe(hex(big.payload));
    expect(() => splitFrame(new Uint8Array(100), big, 60)).toThrow();
  });

  it('forgets fragments that never complete', () => {
    const buffer = new FragmentBuffer();
    const inner = decodePacket(raw(v.fragmentation.innerFrameHex))!;
    const [a, b, c] = v.fragmentation.fragmentPayloadsHex.map((h): Packet => ({ ...inner, type: 0x20, payload: raw(h) }));
    buffer.add(a, 0);
    buffer.add(b, 1000);
    expect(buffer.add(c, 40_000)).toBeNull();
  });

  it('refuses malformed and oversized input', () => {
    expect(decodePacket(new Uint8Array())).toBeNull();
    expect(decodePacket(new Uint8Array(40).fill(9))).toBeNull();
    const f = raw(v.binaryProtocol.frames[0].unpaddedHex);
    expect(decodePacket(f.slice(0, -1))).toBeNull();
    // A small compressed frame that claims to unpack into something huge.
    const bomb = raw(v.wirePayloadInterop.cases[0].wireFrameHex);
    bomb.set([0xff, 0xff], 22);
    expect(decodePacket(bomb)).toBeNull();
    for (let i = 0; i < 400; i++) {
      const junk = crypto.getRandomValues(new Uint8Array(20 + (i % 300)));
      junk[0] = 1 + (i % 2);
      expect(() => decodePacket(junk)).not.toThrow();
    }
  });

  it('rebuilds frames that a slow link cut into pieces', () => {
    const got: string[] = [];
    const r = new FrameReader((f) => got.push(hex(f)));
    const frame = raw(v.binaryProtocol.frames[1].unpaddedHex);
    r.push(frame);
    for (let i = 0; i < frame.length; i += 20) r.push(frame.slice(i, i + 20));
    expect(got).toEqual([hex(frame), hex(frame)]);
  });

  it('cleans names from strangers', () => {
    expect(cleanName('  Neon\u202e Fox\n\u0000 ')).toBe('Neon Fox');
    expect(cleanName('\u200b')).toBe('Someone');
    expect([...cleanName('x'.repeat(200))].length).toBe(28);
  });
});

describe('Noise XX', () => {
  for (const [i, t] of noise.filter((n) => n.protocol_name === 'Noise_XX_25519_ChaChaPoly_SHA256').entries()) {
    it(`matches published vector ${i + 1}`, async () => {
      const { x25519 } = await import('@noble/curves/ed25519.js');
      const keys = (p: string) => ({ priv: raw(p), pub: x25519.getPublicKey(raw(p)) });
      const a = new NoiseHandshake(true, keys(t.init_static), { prologue: raw(t.init_prologue), ephemeral: raw(t.init_ephemeral) });
      const b = new NoiseHandshake(false, keys(t.resp_static), { prologue: raw(t.resp_prologue), ephemeral: raw(t.resp_ephemeral) });
      const [m1, m2, m3, ...rest] = t.messages;
      for (const [m, from, to] of [[m1, a, b], [m2, b, a], [m3, a, b]] as const) {
        const wire = from.write(raw(m.payload));
        expect(hex(wire)).toBe(m.ciphertext);
        expect(hex(to.read(wire))).toBe(m.payload);
      }
      const ta = a.finish();
      const tb = b.finish();
      expect(hex(ta.hash)).toBe(hex(tb.hash));
      if (t.handshake_hash) expect(hex(ta.hash)).toBe(t.handshake_hash);
      // Transport messages: the vector's ciphertext follows our 4-byte counter.
      rest.forEach((m, n) => {
        const [from, to] = n % 2 === 0 ? [tb, ta] : [ta, tb];
        const wire = from.encrypt(raw(m.payload));
        expect(hex(wire.slice(4))).toBe(m.ciphertext);
        expect(hex(to.decrypt(wire))).toBe(m.payload);
      });
    });
  }

  it('accepts messages out of order, once each, and rejects changes', async () => {
    const { x25519 } = await import('@noble/curves/ed25519.js');
    const make = (n: number) => ({ priv: new Uint8Array(32).fill(n), pub: x25519.getPublicKey(new Uint8Array(32).fill(n)) });
    const a = new NoiseHandshake(true, make(1));
    const b = new NoiseHandshake(false, make(2));
    b.read(a.write());
    a.read(b.write());
    b.read(a.write());
    const [ta, tb] = [a.finish(), b.finish()];
    const m = [1, 2, 3].map((n) => ta.encrypt(new Uint8Array([n])));
    expect(tb.decrypt(m[2])).toEqual(new Uint8Array([3]));
    expect(tb.decrypt(m[0])).toEqual(new Uint8Array([1]));
    expect(() => tb.decrypt(m[0])).toThrow();
    const bad = m[1].slice();
    bad[8] ^= 1;
    expect(() => tb.decrypt(bad)).toThrow();
    expect(tb.decrypt(m[1])).toEqual(new Uint8Array([2]));
    expect(concat(ta.remoteStatic, tb.remoteStatic)).toEqual(concat(make(2).pub, make(1).pub));
  });
});
