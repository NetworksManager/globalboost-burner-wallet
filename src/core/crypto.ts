/**
 * Small helpers over the browser's WebCrypto: AES-256-GCM for data at rest and
 * PBKDF2-SHA256 for turning a PIN or passphrase into a key.
 */
import { base64, base64urlnopad, utf8 } from '@scure/base';

export const PBKDF2_ITERATIONS = 600_000;

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export const b64 = {
  enc: (b: Uint8Array): string => base64.encode(b),
  dec: (s: string): Uint8Array => base64.decode(s),
};
export const b64url = {
  enc: (b: Uint8Array): string => base64urlnopad.encode(b),
  dec: (s: string): Uint8Array => base64urlnopad.decode(s),
};
export const text = {
  enc: (s: string): Uint8Array => utf8.decode(s),
  dec: (b: Uint8Array): string => utf8.encode(b),
};

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** WebCrypto wants plain ArrayBuffer-backed views. */
const buf = (b: Uint8Array): BufferSource => b as unknown as BufferSource;

export async function newAesKey(extractable = false): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);
}

export async function importAesKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', buf(raw), { name: 'AES-GCM' }, extractable, ['encrypt', 'decrypt']);
}

/** Derives an AES key from a PIN or passphrase. Slow on purpose. */
export async function keyFromPassphrase(passphrase: string, salt: Uint8Array, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', buf(text.enc(passphrase.normalize('NFKC'))), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: buf(salt), iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypts to iv (12 bytes) followed by ciphertext and tag. */
export async function seal(key: CryptoKey, plaintext: Uint8Array): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv) }, key, buf(plaintext)));
  return concat(iv, ct);
}

/** Reverses {@link seal}. Throws when the key is wrong or the data was changed. */
export async function unseal(key: CryptoKey, sealed: Uint8Array): Promise<Uint8Array> {
  const iv = sealed.slice(0, 12);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(iv) }, key, buf(sealed.slice(12))));
}

/** Overwrites a secret in memory once it is no longer needed. */
export function wipe(b: Uint8Array | null | undefined): void {
  if (b) b.fill(0);
}
