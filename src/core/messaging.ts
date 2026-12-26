/**
 * Burner-to-burner encrypted notes, made with the wallet keys themselves.
 *
 * Both sides use the Taproot output key that is already inside their address
 * (bc1p... / gb1p...), so an address is all you need to write to someone:
 *
 *   secret = x-coordinate of ECDH(my tweaked private key, their output key)
 *   key    = HKDF-SHA256(secret, salt = "GlobalBoost Burner note v1",
 *                        info = the two output keys, sorted)
 *   cipher = ChaCha20-Poly1305
 *
 * Only the two key holders can derive the key, so a note that decrypts also
 * proves which burner wrote it.
 *
 * Two envelopes share this key:
 *  - a link note:    version | sender key (32) | nonce (12) | ciphertext
 *    shared as a link or QR, any length
 *  - a payment note: "GBN" 0x01 | nonce (12) | ciphertext
 *    rides in a data output of a payment (up to 48 bytes of text). The sender
 *    key is not repeated: the recipient reads it from the payment's first input.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { taprootTweakPrivKey } from '@scure/btc-signer/utils.js';
import { b64url, concat, randomBytes, text } from './crypto';
import { taprootOutputKey } from './keys';

const SALT = text.enc('GlobalBoost Burner note v1');
const LINK_VERSION = 1;
const ENVELOPE_VERSION = 2;
const MEMO_MAGIC = new Uint8Array([0x47, 0x42, 0x4e, 0x01]); // "GBN" 1
/** Longest text that fits in a payment note: 80 bytes less magic, nonce and tag. */
export const MAX_PAYMENT_NOTE_BYTES = 80 - 4 - 12 - 16;

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** The key two burners share. Either side gets the same 32 bytes. */
export function sharedKey(myPriv: Uint8Array, myPub: Uint8Array, theirOutputKey: Uint8Array): Uint8Array {
  if (theirOutputKey.length !== 32) throw new Error('Notes can only be sent to Taproot addresses (gb1p... or bc1p...).');
  const mine = taprootOutputKey(myPub);
  const tweaked = taprootTweakPrivKey(myPriv);
  // An x-only key stands for the point with even y. The x-coordinate of the
  // shared point is the same whichever sign either side holds.
  const point = secp256k1.getSharedSecret(tweaked, concat(new Uint8Array([2]), theirOutputKey), true);
  tweaked.fill(0);
  const [lo, hi] = compare(mine, theirOutputKey) <= 0 ? [mine, theirOutputKey] : [theirOutputKey, mine];
  return hkdf(sha256, point.slice(1), SALT, concat(lo, hi), 32);
}

/* ---------------- link notes ---------------- */

export function sealLinkNote(myPriv: Uint8Array, myPub: Uint8Array, theirOutputKey: Uint8Array, message: string): string {
  const key = sharedKey(myPriv, myPub, theirOutputKey);
  const nonce = randomBytes(12);
  const ct = chacha20poly1305(key, nonce).encrypt(text.enc(message));
  return b64url.enc(concat(new Uint8Array([LINK_VERSION]), taprootOutputKey(myPub), nonce, ct));
}

export interface OpenedNote {
  /** Taproot output key of the burner that wrote the note. */
  senderKey: Uint8Array;
  message: string;
}

/** Opens a link note addressed to this burner. Returns null when it is for someone else or damaged. */
export function openLinkNote(myPriv: Uint8Array, myPub: Uint8Array, payload: string): OpenedNote | null {
  try {
    const raw = b64url.dec(payload.trim());
    if (raw[0] !== LINK_VERSION || raw.length < 1 + 32 + 12 + 16) return null;
    const senderKey = raw.slice(1, 33);
    const key = sharedKey(myPriv, myPub, senderKey);
    const plain = chacha20poly1305(key, raw.slice(33, 45)).decrypt(raw.slice(45));
    return { senderKey, message: text.dec(plain) };
  } catch {
    return null;
  }
}

/**
 * Re-reads a link note from either side of the conversation, given the other
 * burner's key. Used to show a thread, including the notes this burner wrote.
 */
export function readLinkNote(myPriv: Uint8Array, myPub: Uint8Array, peerKey: Uint8Array, payload: string): string | null {
  try {
    const raw = b64url.dec(payload.trim());
    if (raw[0] !== LINK_VERSION || raw.length < 1 + 32 + 12 + 16) return null;
    const key = sharedKey(myPriv, myPub, peerKey);
    return text.dec(chacha20poly1305(key, raw.slice(33, 45)).decrypt(raw.slice(45)));
  } catch {
    return null;
  }
}

/* ---------------- envelopes ---------------- */

/**
 * Same construction as a link note, for bytes instead of text. Used when a
 * message has to travel outside a live session (see energy/nostr.ts): whoever
 * opens it knows which burner sealed it.
 */
export function sealEnvelope(myPriv: Uint8Array, myPub: Uint8Array, theirOutputKey: Uint8Array, body: Uint8Array): Uint8Array {
  const key = sharedKey(myPriv, myPub, theirOutputKey);
  const nonce = randomBytes(12);
  return concat(new Uint8Array([ENVELOPE_VERSION]), taprootOutputKey(myPub), nonce, chacha20poly1305(key, nonce).encrypt(body));
}

export function openEnvelope(myPriv: Uint8Array, myPub: Uint8Array, raw: Uint8Array): { senderKey: Uint8Array; body: Uint8Array } | null {
  if (raw[0] !== ENVELOPE_VERSION || raw.length < 1 + 32 + 12 + 16) return null;
  try {
    const senderKey = raw.slice(1, 33);
    const key = sharedKey(myPriv, myPub, senderKey);
    return { senderKey, body: chacha20poly1305(key, raw.slice(33, 45)).decrypt(raw.slice(45)) };
  } catch {
    return null;
  }
}

/* ---------------- payment notes ---------------- */

export function sealPaymentNote(myPriv: Uint8Array, myPub: Uint8Array, theirOutputKey: Uint8Array, message: string): Uint8Array {
  const body = text.enc(message);
  if (body.length > MAX_PAYMENT_NOTE_BYTES) throw new Error(`A note sent with a payment can be up to ${MAX_PAYMENT_NOTE_BYTES} bytes.`);
  const key = sharedKey(myPriv, myPub, theirOutputKey);
  const nonce = randomBytes(12);
  return concat(MEMO_MAGIC, nonce, chacha20poly1305(key, nonce).encrypt(body));
}

export function isPaymentNote(data: Uint8Array): boolean {
  return data.length >= 4 + 12 + 16 && MEMO_MAGIC.every((b, i) => data[i] === b);
}

/** Opens a payment note given the other side's output key. Null when it is not for this pair of keys. */
export function openPaymentNote(myPriv: Uint8Array, myPub: Uint8Array, otherOutputKey: Uint8Array, data: Uint8Array): string | null {
  if (!isPaymentNote(data)) return null;
  try {
    const key = sharedKey(myPriv, myPub, otherOutputKey);
    return text.dec(chacha20poly1305(key, data.slice(4, 16)).decrypt(data.slice(16)));
  } catch {
    return null;
  }
}

/** Pulls the pushed bytes out of a data output script (OP_RETURN <push>). */
export function dataOfScript(scriptHex: string): Uint8Array | null {
  const h = scriptHex.toLowerCase();
  if (!h.startsWith('6a')) return null;
  const b = new Uint8Array(h.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  if (b.length < 2) return null;
  if (b[1] >= 1 && b[1] <= 75) return b.slice(2, 2 + b[1]);
  if (b[1] === 0x4c && b.length >= 3) return b.slice(3, 3 + b[2]);
  return null;
}

/** The Taproot output key inside a script (OP_1 <32 bytes>), or null. */
export function outputKeyOfScript(scriptHex: string): Uint8Array | null {
  const h = scriptHex.toLowerCase();
  if (h.length !== 68 || !h.startsWith('5120')) return null;
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = parseInt(h.slice(4 + i * 2, 6 + i * 2), 16);
  return b;
}
