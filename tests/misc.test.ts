import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { decodeCbor } from '../src/core/cbor';
import { formatCoin, parseCoin } from '../src/core/format';
import { computeHeat } from '../src/core/heat';
import { kindOf, traitsOf } from '../src/core/inscriptions';
import { addressesFor, publicKey, taprootKeyOfAddress } from '../src/core/keys';
import { dataOfScript, MAX_PAYMENT_NOTE_BYTES, openLinkNote, openPaymentNote, outputKeyOfScript, sealLinkNote, sealPaymentNote, sharedKey } from '../src/core/messaging';
import { checkSession, recordSessionSpend, type Session } from '../src/core/sessions';
import { noteScript } from '../src/core/tx';
import { buildBip21, buildPayLink, parseScanned } from '../src/core/uri';

const k = (s: string) => {
  const priv = sha256(new TextEncoder().encode(s));
  return { priv, pub: publicKey(priv) };
};
const alice = k('alice');
const bob = k('bob');
const eve = k('eve');
const aliceAddr = addressesFor(alice.pub, 'bsty').tr;
const bobAddr = addressesFor(bob.pub, 'bsty').tr;

describe('amounts', () => {
  it('formats and parses without rounding errors', () => {
    expect(formatCoin(150_000_000)).toBe('1.5');
    expect(formatCoin(128_450_000_000)).toBe('1,284.5');
    expect(formatCoin(1)).toBe('0.00000001');
    expect(formatCoin(0, { min: 2 })).toBe('0.00');
    expect(parseCoin('0.1')).toBe(10_000_000);
    expect(parseCoin('1,284.50000001')).toBe(128_450_000_001);
    expect(parseCoin('0.123456789')).toBeNull();
    expect(parseCoin('abc')).toBeNull();
    expect(parseCoin('')).toBeNull();
  });
});

describe('links', () => {
  it('builds and reads payment URIs and request links', () => {
    const uri = buildBip21({ chain: 'bsty', address: bobAddr, amount: 250_000_000, memo: 'Coffee at the booth' });
    expect(uri).toBe(`globalboost:${bobAddr}?amount=2.5&message=Coffee%20at%20the%20booth`);
    expect(parseScanned(uri)).toEqual({ kind: 'pay', request: { chain: 'bsty', address: bobAddr, amount: 250_000_000, memo: 'Coffee at the booth' } });
    const link = buildPayLink({ chain: 'bsty', address: bobAddr, amount: 100_000_000, memo: 'tip' }, 'https://burner.globalboost.ai/');
    expect(link.startsWith('https://burner.globalboost.ai/#/pay?')).toBe(true);
    expect(parseScanned(link)).toMatchObject({ kind: 'pay', request: { chain: 'bsty', address: bobAddr, amount: 100_000_000, memo: 'tip' } });
  });

  it('recognises bare addresses on either chain, keys and junk', () => {
    expect(parseScanned(bobAddr)).toEqual({ kind: 'pay', request: { chain: 'bsty', address: bobAddr } });
    const btcAddr = addressesFor(bob.pub, 'btc').wpkh;
    expect(parseScanned(`bitcoin:${btcAddr}?amount=0.001`)).toEqual({ kind: 'pay', request: { chain: 'btc', address: btcAddr, amount: 100_000 } });
    expect(parseScanned(`bitcoin:${bobAddr}`)).toEqual({ kind: 'unknown' }); // GlobalBoost address in a bitcoin: link
    expect(parseScanned('KyRv5iFPHG7iB5E4CqvMzH3WFJVhbfYK4VY7XAedd9Ys69mEsPLQ').kind).toBe('key');
    expect(parseScanned('hello').kind).toBe('unknown');
    expect(parseScanned('https://x.test/#/claim/abc')).toEqual({ kind: 'claim', payload: 'abc' });
  });
});

describe('encrypted notes', () => {
  it('both burners derive the same key from each other\'s address', () => {
    const a = sharedKey(alice.priv, alice.pub, taprootKeyOfAddress(bobAddr)!);
    const b = sharedKey(bob.priv, bob.pub, taprootKeyOfAddress(aliceAddr)!);
    expect(hex.encode(a)).toBe(hex.encode(b));
    expect(hex.encode(sharedKey(eve.priv, eve.pub, taprootKeyOfAddress(aliceAddr)!))).not.toBe(hex.encode(a));
  });

  it('a link note opens for the recipient only and names its sender', () => {
    const payload = sealLinkNote(alice.priv, alice.pub, taprootKeyOfAddress(bobAddr)!, 'Meet at the red booth at 4. 🔥');
    const opened = openLinkNote(bob.priv, bob.pub, payload)!;
    expect(opened.message).toBe('Meet at the red booth at 4. 🔥');
    expect(hex.encode(opened.senderKey)).toBe(hex.encode(taprootKeyOfAddress(aliceAddr)!));
    expect(openLinkNote(eve.priv, eve.pub, payload)).toBeNull();
    expect(openLinkNote(bob.priv, bob.pub, payload.slice(0, -2) + 'AA')).toBeNull(); // tampered
    expect(payload).not.toContain('booth');
  });

  it('a payment note fits a standard data output and opens on both sides', () => {
    const msg = 'x'.repeat(MAX_PAYMENT_NOTE_BYTES);
    const data = sealPaymentNote(alice.priv, alice.pub, taprootKeyOfAddress(bobAddr)!, msg);
    expect(data.length).toBe(80);
    const script = hex.encode(noteScript(data));
    expect(script.length / 2).toBeLessThanOrEqual(83);
    const back = dataOfScript(script)!;
    expect(openPaymentNote(bob.priv, bob.pub, taprootKeyOfAddress(aliceAddr)!, back)).toBe(msg);
    expect(openPaymentNote(alice.priv, alice.pub, taprootKeyOfAddress(bobAddr)!, back)).toBe(msg); // sender re-reads its own note
    expect(openPaymentNote(eve.priv, eve.pub, taprootKeyOfAddress(aliceAddr)!, back)).toBeNull();
    expect(() => sealPaymentNote(alice.priv, alice.pub, taprootKeyOfAddress(bobAddr)!, msg + 'y')).toThrow();
    expect(hex.encode(outputKeyOfScript('5120' + hex.encode(taprootKeyOfAddress(bobAddr)!))!)).toBe(hex.encode(taprootKeyOfAddress(bobAddr)!));
  });
});

describe('sessions', () => {
  const base: Session = { id: 's', accountId: 'a', label: 'Arcade', origin: 'https://game.test', chain: 'bsty', createdAt: 0, expiresAt: 10_000, budget: 1_000, spent: 0, perPayment: 400, allow: [], revoked: false, payments: 0 };
  const req = { chain: 'bsty' as const, to: bobAddr, amount: 300, origin: 'https://game.test' };

  it('allows payments inside the scope', () => {
    expect(checkSession(base, req, 50, 5_000)).toEqual({ ok: true });
  });
  it('enforces time, amount, budget, address, network and origin', () => {
    expect(checkSession(base, req, 50, 10_000).ok).toBe(false);
    expect(checkSession(base, { ...req, amount: 401 }, 0, 1).ok).toBe(false);
    expect(checkSession({ ...base, spent: 700 }, req, 50, 1).ok).toBe(false); // 700 + 300 + 50 > 1000
    expect(checkSession({ ...base, allow: [aliceAddr] }, req, 0, 1).ok).toBe(false);
    expect(checkSession({ ...base, allow: [bobAddr] }, req, 0, 1).ok).toBe(true);
    expect(checkSession(base, { ...req, chain: 'btc' }, 0, 1).ok).toBe(false);
    expect(checkSession(base, { ...req, origin: 'https://evil.test' }, 0, 1).ok).toBe(false);
    expect(checkSession({ ...base, revoked: true }, req, 0, 1).ok).toBe(false);
    expect(checkSession(base, { ...req, amount: -5 }, 0, 1).ok).toBe(false);
  });
  it('counts fees against the budget', () => {
    const after = recordSessionSpend(base, 300, 50);
    expect(after.spent).toBe(350);
    expect(after.payments).toBe(1);
  });
});

describe('heat', () => {
  const now = 1_800_000_000_000;
  const t = now / 1000;
  it('is cold when idle and blazing when busy and over the line', () => {
    expect(computeHeat({ eventTimes: [], exposure: 0, now }).level).toBe('cold');
    expect(computeHeat({ eventTimes: [t - 20 * 86400], exposure: 0.2, now }).level).toBe('cold');
    const busy = computeHeat({ eventTimes: Array.from({ length: 14 }, (_, i) => t - i * 600), exposure: 3, now });
    expect(busy.level).toBe('blazing');
    expect(busy.score).toBeLessThanOrEqual(100);
    const warm = computeHeat({ eventTimes: [t - 3600], exposure: 0.3, now });
    expect(['warm', 'hot']).toContain(warm.level);
  });
});

describe('inscription helpers', () => {
  it('sorts content types into kinds', () => {
    expect(kindOf('image/png')).toBe('image');
    expect(kindOf('image/svg+xml')).toBe('svg');
    expect(kindOf('text/html;charset=utf-8')).toBe('html');
    expect(kindOf('text/plain')).toBe('text');
    expect(kindOf('application/json')).toBe('json');
    expect(kindOf(null)).toBe('other');
  });
  it('reads traits in the common shapes', () => {
    expect(traitsOf({ attributes: [{ trait_type: 'Ring', value: 'Navy' }, { trait_type: 'Level', value: 3 }] })).toEqual([{ trait: 'Ring', value: 'Navy' }, { trait: 'Level', value: '3' }]);
    expect(traitsOf({ traits: { Core: 'Ember' } })).toEqual([{ trait: 'Core', value: 'Ember' }]);
    expect(traitsOf(null)).toEqual([]);
  });
  it('decodes CBOR metadata', () => {
    // {"name": "Runner", "attributes": [{"trait_type": "Ring", "value": "Navy"}], "n": 7, "ok": true}
    const bytes = hex.decode('a4646e616d656652756e6e65726a6174747269627574657381a26a74726169745f747970656452696e676576616c7565644e617679616e07626f6bf5');
    expect(decodeCbor(bytes)).toEqual({ name: 'Runner', attributes: [{ trait_type: 'Ring', value: 'Navy' }], n: 7, ok: true });
  });
});
