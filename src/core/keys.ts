/**
 * Keys and addresses. Everything here runs in the browser: a burner is one
 * random 32-byte private key, with no seed phrase and no derivation path.
 */
import * as btc from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check, hex } from '@scure/base';
import { CHAINS, CHAIN_IDS, type AddrType, type ChainId, type UtxoChainId } from './networks';

const base58check = createBase58check(sha256);

export interface KeyAddresses {
  tr: string;
  wpkh: string;
  pkh: string;
}

export interface WatchAddress {
  address: string;
  type: AddrType;
}

/** A fresh private key from the browser's cryptographic random source. */
export function generatePrivateKey(): Uint8Array {
  return btc.utils.randomPrivateKeyBytes();
}

/** Compressed public key (33 bytes). */
export function publicKey(priv: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(priv, true);
}

/** The three addresses one key has on a chain. Taproot is the default everywhere in the app. */
export function addressesFor(pub: Uint8Array, chain: UtxoChainId): KeyAddresses {
  const net = CHAINS[chain].net;
  return {
    tr: btc.p2tr(pub.slice(1), undefined, net).address!,
    wpkh: btc.p2wpkh(pub, net).address!,
    pkh: btc.p2pkh(pub, net).address!,
  };
}

/** The addresses to watch on a chain: only the types that chain has (Dogecoin has one). */
export function watchList(pub: Uint8Array, chain: UtxoChainId): WatchAddress[] {
  const a = addressesFor(pub, chain);
  const all: WatchAddress[] = [
    { address: a.tr, type: 'tr' },
    { address: a.wpkh, type: 'wpkh' },
    { address: a.pkh, type: 'pkh' },
  ];
  return all.filter((w) => CHAINS[chain].types.includes(w.type));
}

/** The address a chain shows first and sends its change to: Taproot at home, SegWit on Litecoin, D... on Dogecoin. */
export function defaultAddress(pub: Uint8Array, chain: UtxoChainId): WatchAddress {
  const type = CHAINS[chain].types[0];
  return { address: addressesFor(pub, chain)[type], type };
}

/** The x-only Taproot output key (the 32 bytes inside a bc1p / gb1p address). */
export function taprootOutputKey(pub: Uint8Array): Uint8Array {
  return btc.p2tr(pub.slice(1)).tweakedPubkey;
}

export function toWif(priv: Uint8Array, chain: UtxoChainId = 'bsty'): string {
  return btc.WIF(CHAINS[chain].net).encode(priv);
}

/**
 * Reads a private key from WIF (current or old GlobalBoost-Y version bytes) or
 * 64 hex characters. Throws a message that can be shown as is.
 */
export function parsePrivateKey(input: string): Uint8Array {
  const text = input.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return checked(hex.decode(text.toLowerCase()));
  let raw: Uint8Array;
  try {
    raw = base58check.decode(text);
  } catch {
    throw new Error('That is not a private key. Paste a WIF key (starts with K or L) or 64 hex characters.');
  }
  const versions = new Set<number>([0x80, ...CHAIN_IDS.flatMap((c) => CHAINS[c].legacyWif)]);
  if (!versions.has(raw[0])) throw new Error('This key belongs to another network.');
  if (raw.length === 33) {
    throw new Error('This is an uncompressed key from a very old wallet. Sweep it with the GlobalBoost paper wallet tools first.');
  }
  if (raw.length !== 34 || raw[33] !== 0x01) throw new Error('That private key is damaged.');
  return checked(raw.slice(1, 33));
}

function checked(priv: Uint8Array): Uint8Array {
  try {
    secp256k1.getPublicKey(priv, true);
  } catch {
    throw new Error('That private key is not valid.');
  }
  return priv;
}

export interface ParsedAddress<C extends UtxoChainId = ChainId> {
  chain: C;
  type: AddrType | 'sh' | 'wsh' | 'unknown';
  script: Uint8Array;
}

/** Decodes an address on one chain. Returns null when it is not valid there. */
export function parseAddress<C extends UtxoChainId>(address: string, chain: C): ParsedAddress<C> | null {
  try {
    const decoded = btc.Address(CHAINS[chain].net).decode(address.trim());
    const script = btc.OutScript.encode(decoded);
    const type = (['tr', 'wpkh', 'pkh', 'sh', 'wsh'] as const).find((t) => t === decoded.type) ?? 'unknown';
    // A chain without SegWit has no bech32 addresses, whatever prefix a string carries.
    if (!CHAINS[chain].types.includes('wpkh') && (type === 'tr' || type === 'wpkh' || type === 'wsh')) return null;
    return { chain, type, script };
  } catch {
    return null;
  }
}

/** Works out which chain an address is for. BSTY first: this is a GlobalBoost wallet. */
export function detectAddress(address: string): ParsedAddress | null {
  return parseAddress(address, 'bsty') ?? parseAddress(address, 'btc');
}

/** The x-only key inside a Taproot address, or null for any other address. */
export function taprootKeyOfAddress(address: string): Uint8Array | null {
  const p = detectAddress(address);
  if (!p || p.type !== 'tr') return null;
  return p.script.slice(2); // OP_1 PUSH32 <key>
}

export function bytesToHex(b: Uint8Array): string {
  return hex.encode(b);
}
export function hexToBytes(h: string): Uint8Array {
  return hex.decode(h);
}
