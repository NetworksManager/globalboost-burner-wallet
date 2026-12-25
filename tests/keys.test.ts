import { describe, expect, it } from 'vitest';
import { hex } from '@scure/base';
import { addressesFor, detectAddress, generatePrivateKey, parseAddress, parsePrivateKey, publicKey, taprootKeyOfAddress, taprootOutputKey, toWif } from '../src/core/keys';

// BIP86 test vector, account 0, first receiving address (m/86'/0'/0'/0/0).
const PRIV = hex.decode('41f41d69260df4cf277826a9b65a3717e4eeddbeedf637f212ca096576479361');

describe('keys and addresses', () => {
  it('derives the published BIP86 Taproot address on Bitcoin', () => {
    const a = addressesFor(publicKey(PRIV), 'btc');
    expect(a.tr).toBe('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr');
    expect(hex.encode(taprootOutputKey(publicKey(PRIV)))).toBe('a60869f0dbcf1dc659c9cecbaf8050135ea9e8cdc487053f1dc6880949dc684c');
  });

  it('derives GlobalBoost addresses with the chain prefixes (gb1p, gb1q, X or Y)', () => {
    const a = addressesFor(publicKey(PRIV), 'bsty');
    expect(a.tr.startsWith('gb1p')).toBe(true);
    expect(a.wpkh.startsWith('gb1q')).toBe(true);
    expect(/^[XY]/.test(a.pkh)).toBe(true);
    // Same key, same Taproot output key on both chains.
    expect(hex.encode(taprootKeyOfAddress(a.tr)!)).toBe('a60869f0dbcf1dc659c9cecbaf8050135ea9e8cdc487053f1dc6880949dc684c');
  });

  it('round-trips WIF and hex, and reads old GlobalBoost-Y keys', () => {
    const wif = toWif(PRIV);
    expect(wif).toBe('KyRv5iFPHG7iB5E4CqvMzH3WFJVhbfYK4VY7XAedd9Ys69mEsPLQ');
    expect(hex.encode(parsePrivateKey(wif))).toBe(hex.encode(PRIV));
    expect(hex.encode(parsePrivateKey(hex.encode(PRIV)))).toBe(hex.encode(PRIV));
    expect(() => parsePrivateKey('not a key')).toThrow();
    expect(() => parsePrivateKey('00'.repeat(32))).toThrow(); // zero is not a valid key
  });

  it('tells the two chains apart and rejects foreign addresses', () => {
    const b = addressesFor(publicKey(PRIV), 'bsty');
    const c = addressesFor(publicKey(PRIV), 'btc');
    expect(detectAddress(b.tr)?.chain).toBe('bsty');
    expect(detectAddress(c.tr)?.chain).toBe('btc');
    expect(detectAddress(b.pkh)?.type).toBe('pkh');
    expect(parseAddress(c.tr, 'bsty')).toBeNull();
    expect(parseAddress(b.wpkh, 'btc')).toBeNull();
    expect(detectAddress('gb1pnotanaddress')).toBeNull();
  });

  it('generates distinct valid keys', () => {
    const a = generatePrivateKey();
    const b = generatePrivateKey();
    expect(a.length).toBe(32);
    expect(hex.encode(a)).not.toBe(hex.encode(b));
    expect(publicKey(a).length).toBe(33);
  });
});
