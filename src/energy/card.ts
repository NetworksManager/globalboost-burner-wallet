/**
 * The card: how one burner proves to another which wallet it is.
 *
 * A Noise session proves who holds a radio key made minutes ago. It says
 * nothing about money. The card closes that gap: the burner signs, with the
 * Taproot key inside its address, the hash of this very session together with
 * its radio key. So the address that will be paid provably belongs to the
 * device on the other end, and a card copied from one session is worthless in
 * any other.
 *
 * The signature uses its own domain tag, so it can never double as a signature
 * over a transaction.
 */
import { schnorr } from '@noble/curves/secp256k1.js';
import { taprootTweakPrivKey } from '@scure/btc-signer/utils.js';
import { concat, wipe } from '../core/crypto';
import { hexToBytes, taprootOutputKey } from '../core/keys';
import type { KeyPair } from '../core/tx';

const TAG = 'GlobalBoost Burner/card v1';

const digest = (sessionHash: Uint8Array, radioKey: Uint8Array, outputKey: Uint8Array): Uint8Array => schnorr.utils.taggedHash(TAG, concat(sessionHash, radioKey, outputKey));

/** Signs a card for one session. `radioKey` is our own Noise key in that session. */
export function signCard(key: KeyPair, sessionHash: Uint8Array, radioKey: Uint8Array): Uint8Array {
  const tweaked = taprootTweakPrivKey(key.priv);
  try {
    return schnorr.sign(digest(sessionHash, radioKey, taprootOutputKey(key.pub)), tweaked);
  } finally {
    wipe(tweaked);
  }
}

/** `radioKey` is the Noise key the other side proved in this session. */
export function checkCard(outputKeyHex: string, sig: Uint8Array, sessionHash: Uint8Array, radioKey: Uint8Array): boolean {
  try {
    const outputKey = hexToBytes(outputKeyHex);
    return schnorr.verify(sig, digest(sessionHash, radioKey, outputKey), outputKey);
  } catch {
    return false;
  }
}

/**
 * How busy a burner has been, in four steps and nothing finer: no amounts, no
 * counts, no counterparties. Shared only inside encrypted sessions, and only
 * when the owner allows it.
 */
export function warmthOf(exchangeTimes: number[], now = Date.now() / 1000): number {
  const n = exchangeTimes.filter((t) => now - t < 3600).length;
  return n === 0 ? 0 : n < 3 ? 1 : n < 7 ? 2 : 3;
}
