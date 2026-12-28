/**
 * Addresses on every chain the burner can hold something on, from public keys
 * alone. No network, no React: each function is the chain's own published
 * encoding, checked in tests against that chain's reference library.
 *
 * The Bitcoin family (GlobalBoost, Bitcoin, Litecoin, Dogecoin) lives in
 * keys.ts, as before. This file adds the rest.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { base32, base58, base58xmr, base58xrp, hex, utf8 } from '@scure/base';

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const sha256d = (b: Uint8Array) => sha256(sha256(b));
const hash160 = (b: Uint8Array) => ripemd160(sha256(b));
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/* ---------------- EVM: Ethereum, BNB Smart Chain, Avalanche C-Chain, HyperEVM, Hedera ---------------- */

/** EIP-55: the capital letters are a checksum. */
export function evmChecksum(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(lower)) throw new Error('That is not an EVM address.');
  const h = hex.encode(keccak_256(utf8.decode(lower)));
  return '0x' + [...lower].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}

/** The address of a secp256k1 public key (33 or 65 bytes): the last 20 bytes of Keccak-256 of the point. */
export function evmAddress(pub: Uint8Array): string {
  const point = pub.length === 65 ? pub : secp256k1.Point.fromBytes(pub).toBytes(false);
  return evmChecksum(hex.encode(keccak_256(point.slice(1)).slice(12)));
}

/**
 * Reads an EVM address. All lower case or all upper case carries no checksum and
 * is accepted; mixed case must match EIP-55, which catches a mistyped letter.
 * Returns the checksummed form, or null.
 */
export function parseEvmAddress(input: string): string | null {
  const t = input.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return null;
  const body = t.slice(2);
  const sum = evmChecksum(t);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return sum;
  return sum === t ? sum : null;
}

export const evmBytes = (address: string): Uint8Array => hex.decode(address.toLowerCase().replace(/^0x/, ''));

/* ---------------- Tron ---------------- */

/** Tron uses the EVM's 20 bytes behind the byte 0x41, in Base58Check: T... */
export function tronAddress(pub: Uint8Array): string {
  return tronFromEvm(evmAddress(pub));
}
export function tronFromEvm(evm: string): string {
  const body = concat(new Uint8Array([0x41]), evmBytes(evm));
  return base58.encode(concat(body, sha256d(body).slice(0, 4)));
}
/** The 20 EVM-style bytes inside a Tron address, checksummed, or null when it is not one. */
export function parseTronAddress(input: string): string | null {
  try {
    const raw = base58.decode(input.trim());
    if (raw.length !== 25 || raw[0] !== 0x41) return null;
    const body = raw.slice(0, 21);
    return same(sha256d(body).slice(0, 4), raw.slice(21)) ? evmChecksum(hex.encode(body.slice(1))) : null;
  } catch {
    return null;
  }
}

/* ---------------- ed25519 chains ---------------- */

/** Solana: the public key itself, in Base58. */
export const solanaAddress = (pub: Uint8Array): string => base58.encode(pub);
export function parseSolanaAddress(input: string): Uint8Array | null {
  try {
    const raw = base58.decode(input.trim());
    return raw.length === 32 ? raw : null;
  } catch {
    return null;
  }
}

const TOKEN_PROGRAM = base58.decode('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const TOKEN_ACCOUNT_PROGRAM = base58.decode('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');

/**
 * Where an owner holds a token on Solana: the associated token account, whose
 * address is a hash of the owner and the token. It must not be a point on the
 * curve, so that no key can ever sign for it: a byte counts down from 255 until
 * the hash is not one.
 */
export function solanaTokenAccount(owner: Uint8Array, mint: Uint8Array): string {
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concat(owner, TOKEN_PROGRAM, mint, new Uint8Array([bump]), TOKEN_ACCOUNT_PROGRAM, utf8.decode('ProgramDerivedAddress')));
    try {
      ed25519.Point.fromBytes(h, true);
    } catch {
      return base58.encode(h);
    }
  }
  throw new Error('No token account address exists for that owner.');
}

/** NEAR: an implicit account is the public key in hex, 64 characters. */
export const nearAddress = (pub: Uint8Array): string => hex.encode(pub);

/** Sui: BLAKE2b-256 of a scheme byte (0x00 for ed25519) and the public key. */
export const suiAddress = (pub: Uint8Array): string => '0x' + hex.encode(blake2b(concat(new Uint8Array([0x00]), pub), { dkLen: 32 }));

/** CRC16-XMODEM, as Stellar's StrKey uses it. */
function crc16(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
function strKey(version: number, payload: Uint8Array): string {
  const body = concat(new Uint8Array([version]), payload);
  const crc = crc16(body);
  return base32.encode(concat(body, new Uint8Array([crc & 0xff, crc >> 8])));
}
/** Stellar account: G... */
export const stellarAddress = (pub: Uint8Array): string => strKey(6 << 3, pub);
/** Stellar secret seed: S... This is what Stellar wallets import. */
export const stellarSecret = (seed: Uint8Array): string => strKey(18 << 3, seed);
export function parseStellarAddress(input: string): Uint8Array | null {
  try {
    const raw = base32.decode(input.trim());
    if (raw.length !== 35 || raw[0] !== 6 << 3) return null;
    const crc = crc16(raw.slice(0, 33));
    return raw[33] === (crc & 0xff) && raw[34] === crc >> 8 ? raw.slice(1, 33) : null;
  } catch {
    return null;
  }
}

/* ---------------- XRP Ledger ---------------- */

const xrpCheck = (payload: Uint8Array): string => base58xrp.encode(concat(payload, sha256d(payload).slice(0, 4)));
/** Classic address r...: the account ID is RIPEMD-160 of SHA-256 of the 33-byte public key. */
export const xrpAddress = (pub: Uint8Array): string => xrpCheck(concat(new Uint8Array([0x00]), hash160(pub)));
/** An ed25519 family seed as wallets import it: sEd... */
export const xrpSeedString = (seed: Uint8Array): string => xrpCheck(concat(new Uint8Array([0x01, 0xe1, 0x4b]), seed));
export function parseXrpAddress(input: string): Uint8Array | null {
  try {
    const raw = base58xrp.decode(input.trim());
    if (raw.length !== 25 || raw[0] !== 0x00) return null;
    return same(sha256d(raw.slice(0, 21)).slice(0, 4), raw.slice(21)) ? raw.slice(1, 21) : null;
  } catch {
    return null;
  }
}

/* ---------------- Monero ---------------- */

/** A standard mainnet address (starts with 4): network byte 18, both public keys, four bytes of Keccak-256. */
export function moneroAddress(pubSpend: Uint8Array, pubView: Uint8Array): string {
  const body = concat(new Uint8Array([18]), pubSpend, pubView);
  return base58xmr.encode(concat(body, keccak_256(body).slice(0, 4)));
}

/* ---------------- Zcash, transparent only ---------------- */

/** A transparent address t1...: a two-byte version, then the same hash Bitcoin uses. */
export function zcashAddress(pub: Uint8Array): string {
  const body = concat(new Uint8Array([0x1c, 0xb8]), hash160(pub));
  return base58.encode(concat(body, sha256d(body).slice(0, 4)));
}
