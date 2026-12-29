/**
 * One secret, many chains.
 *
 * A burner is still one random 32-byte secret from the browser, with no seed
 * phrase. The Bitcoin family (GlobalBoost, Bitcoin, Litecoin, Dogecoin and
 * transparent Zcash) uses that secret directly as its private key, exactly as
 * GlobalBoost and Bitcoin always did here, so no existing address changes and
 * one WIF still restores all of them. Every other family gets a key of its own,
 * derived from the same secret:
 *
 *   okm = HKDF-SHA256(ikm = secret, salt = "GlobalBoost Burner/derive v1", info = label)
 *
 *   secp256k1 chains   48 bytes of okm, read as a big-endian number k,
 *                      private key = (k mod (n - 1)) + 1
 *   ed25519 chains     32 bytes of okm, used as the ed25519 seed (RFC 8032)
 *   XRP Ledger         16 bytes of okm, used as an ed25519 family seed ("sEd...")
 *   Monero             32 bytes of okm, read little-endian and reduced mod l: the
 *                      spend key. View key = Keccak-256(spend key) mod l.
 *
 * The labels are fixed strings, one per key ('evm', 'sol', ...). One 'evm' key
 * serves every EVM chain, so the address is the same on all of them. Creating
 * an inscription takes two secp256k1 keys that are used once, with a label that
 * names the coin that pays for it ('mint/<txid>:<vout>/open' and '.../back').
 *
 * Why not one key everywhere: derived keys cannot be linked to each other or to
 * the root by anyone who sees them, and a signing bug or a leak on one family
 * says nothing about the others. HKDF is one-way, so a derived key that leaks
 * does not expose the burner's root or its Bitcoin-family coins. Inside the
 * Bitcoin family the key is shared, as before: the same public key hash shows
 * on each of those chains, so addresses there can be matched to each other.
 *
 * Backups do not change: whoever holds the root (the WIF in a backup file) can
 * derive every chain key again with this file. Each chain key can also be
 * exported in the form that chain's own wallets import (see exportChainKey).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { utf8 } from '@scure/base';

/** Keys derived from the root. The Bitcoin family is not here: it uses the root itself. */
export type KeyLabel = 'evm' | 'tron' | 'sol' | 'near' | 'sui' | 'xlm' | 'xrp' | 'xmr' | MintLabel;
/** One-time keys for creating one inscription, named after the coin that pays for it. See mint/mint.ts. */
export type MintLabel = `mint/${string}`;

const SALT = utf8.decode('GlobalBoost Burner/derive v1');
const N = secp256k1.Point.Fn.ORDER;
const L = ed25519.Point.Fn.ORDER;

const beToBig = (b: Uint8Array): bigint => b.reduce((n, x) => (n << 8n) | BigInt(x), 0n);
const leToBig = (b: Uint8Array): bigint => beToBig(Uint8Array.from(b).reverse());
const bigToBe = (n: bigint, len: number): Uint8Array => {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
};
const bigToLe = (n: bigint, len: number): Uint8Array => bigToBe(n, len).reverse();

/** Raw key material for a label. The caller wipes it. */
export function deriveBytes(root: Uint8Array, label: KeyLabel, length: number): Uint8Array {
  if (root.length !== 32) throw new Error('The burner secret must be 32 bytes.');
  return hkdf(sha256, root, SALT, utf8.decode(label), length);
}

/** A secp256k1 private key (32 bytes) for a label. Never zero, always below the group order. */
export function deriveSecp(root: Uint8Array, label: KeyLabel): Uint8Array {
  const okm = deriveBytes(root, label, 48);
  const key = bigToBe((beToBig(okm) % (N - 1n)) + 1n, 32);
  okm.fill(0);
  return key;
}

/** An ed25519 seed (32 bytes) for a label. */
export function deriveEd(root: Uint8Array, label: KeyLabel): Uint8Array {
  return deriveBytes(root, label, 32);
}

export interface MoneroKeys {
  /** Private spend key, 32 bytes little-endian, already reduced. */
  spend: Uint8Array;
  /** Private view key: Keccak-256 of the spend key, reduced. Enough to see incoming funds, not to spend. */
  view: Uint8Array;
  pubSpend: Uint8Array;
  pubView: Uint8Array;
}

/** Monero keys the way Monero wallets derive them from a seed, so "restore from keys" works anywhere. */
export function deriveMonero(root: Uint8Array): MoneroKeys {
  const okm = deriveBytes(root, 'xmr', 32);
  const s = leToBig(okm) % L;
  okm.fill(0);
  // A zero scalar has no public key. HKDF output hits it with probability 2^-252.
  if (s === 0n) throw new Error('This burner cannot make a Monero key. Create another burner.');
  const spend = bigToLe(s, 32);
  const v = leToBig(keccak_256(spend)) % L;
  const view = bigToLe(v, 32);
  return { spend, view, pubSpend: ed25519.Point.BASE.multiply(s).toBytes(), pubView: ed25519.Point.BASE.multiply(v).toBytes() };
}

export interface XrpKeys {
  /** The 16-byte family seed. Encoded as "sEd..." it imports into any XRP Ledger wallet. */
  seed: Uint8Array;
  /** ed25519 private key: the first half of SHA-512(seed). */
  priv: Uint8Array;
  /** 0xED followed by the ed25519 public key, as the ledger writes it. */
  pub: Uint8Array;
}

/** XRP Ledger keys from an ed25519 family seed, following the ledger's own derivation. */
export function deriveXrp(root: Uint8Array): XrpKeys {
  const seed = deriveBytes(root, 'xrp', 16);
  const priv = sha512(seed).slice(0, 32);
  const pub = new Uint8Array(33);
  pub[0] = 0xed;
  pub.set(ed25519.getPublicKey(priv), 1);
  return { seed, priv, pub };
}

/**
 * The secret of a swap this burner starts. It is derived, not stored: from the
 * root and a random 16-byte nonce that is kept with the swap in the clear. The
 * nonce alone says nothing, and the wallet can collect or refund after a
 * reload without a secret ever having been written down.
 */
export function deriveSwapSecret(root: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (root.length !== 32 || nonce.length !== 16) throw new Error('A swap secret needs the burner secret and a 16-byte nonce.');
  const info = new Uint8Array(12 + nonce.length);
  info.set(utf8.decode('swap secret/'));
  info.set(nonce, 12);
  return hkdf(sha256, root, SALT, info, 32);
}
