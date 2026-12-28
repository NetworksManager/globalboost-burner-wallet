/**
 * EVM transactions, built and signed in the browser: RLP, EIP-1559 and legacy
 * envelopes, and the small part of the ABI this wallet speaks. No network and
 * no React. One private key (derive.ts, label 'evm') signs on every EVM chain;
 * the chain id inside each transaction keeps it from being replayed on another.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hex, utf8 } from '@scure/base';
import { evmAddress, evmBytes, evmChecksum } from './addresses';

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export const hex0x = (b: Uint8Array): string => '0x' + hex.encode(b);
export const unhex = (s: string): Uint8Array => {
  const t = s.replace(/^0x/, '');
  return hex.decode(t.length % 2 ? '0' + t : t);
};

/** A number as the shortest big-endian bytes. Zero is the empty string, as RLP wants it. */
export function bigToBytes(n: bigint): Uint8Array {
  if (n < 0n) throw new Error('Negative numbers cannot be encoded.');
  if (n === 0n) return new Uint8Array();
  const h = n.toString(16);
  return hex.decode(h.length % 2 ? '0' + h : h);
}
export const bytesToBig = (b: Uint8Array): bigint => (b.length ? BigInt('0x' + hex.encode(b)) : 0n);

/* ---------------- RLP ---------------- */

export type Rlp = Uint8Array | Rlp[];

function rlpLength(len: number, offset: number): Uint8Array {
  if (len <= 55) return new Uint8Array([offset + len]);
  const l = bigToBytes(BigInt(len));
  return concat(new Uint8Array([offset + 55 + l.length]), l);
}

export function rlpEncode(item: Rlp): Uint8Array {
  if (item instanceof Uint8Array) {
    if (item.length === 1 && item[0] < 0x80) return item;
    return concat(rlpLength(item.length, 0x80), item);
  }
  const body = concat(...item.map(rlpEncode));
  return concat(rlpLength(body.length, 0xc0), body);
}

/* ---------------- transactions ---------------- */

export interface EvmTx {
  chainId: number;
  nonce: number;
  /** Null creates a contract. */
  to: string | null;
  value: bigint;
  data: Uint8Array;
  gas: bigint;
  /** EIP-1559 fees. When both are set the transaction is type 2. */
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  /** A single gas price, for a chain or relay that does not take type 2. */
  gasPrice?: bigint;
}

export interface SignedEvmTx {
  /** The bytes that are broadcast, as 0x hex. */
  raw: string;
  /** Transaction hash. */
  hash: string;
  /** The most this transaction can cost in fees: gas limit times the highest price it allows. */
  maxFee: bigint;
}

const num = (n: number | bigint) => bigToBytes(BigInt(n));
const toField = (to: string | null) => (to ? evmBytes(to) : new Uint8Array());

function checkTx(tx: EvmTx): void {
  if (!Number.isSafeInteger(tx.chainId) || tx.chainId <= 0) throw new Error('The transaction has no chain id.');
  if (!Number.isSafeInteger(tx.nonce) || tx.nonce < 0) throw new Error('The transaction has no nonce.');
  if (tx.gas <= 0n) throw new Error('The transaction has no gas limit.');
  if (tx.value < 0n) throw new Error('The amount is negative.');
  if (tx.to) evmChecksum(tx.to);
  const typed = tx.maxFeePerGas !== undefined && tx.maxPriorityFeePerGas !== undefined;
  if (!typed && tx.gasPrice === undefined) throw new Error('The transaction has no gas price.');
  if (typed && tx.maxPriorityFeePerGas! > tx.maxFeePerGas!) throw new Error('The tip is higher than the highest fee.');
}

/** Signs a transaction. The result is exactly what gets broadcast: nothing is rebuilt after the preview. */
export function signEvmTx(tx: EvmTx, priv: Uint8Array): SignedEvmTx {
  checkTx(tx);
  const sign = (digest: Uint8Array) => {
    const sig = secp256k1.sign(digest, priv, { prehash: false, format: 'recovered' });
    return { parity: sig[0], r: bytesToBig(sig.slice(1, 33)), s: bytesToBig(sig.slice(33, 65)) };
  };
  if (tx.maxFeePerGas !== undefined && tx.maxPriorityFeePerGas !== undefined) {
    const fields: Rlp[] = [num(tx.chainId), num(tx.nonce), num(tx.maxPriorityFeePerGas), num(tx.maxFeePerGas), num(tx.gas), toField(tx.to), num(tx.value), tx.data, []];
    const { parity, r, s } = sign(keccak_256(concat(new Uint8Array([2]), rlpEncode(fields))));
    const raw = concat(new Uint8Array([2]), rlpEncode([...fields, num(parity), num(r), num(s)]));
    return { raw: hex0x(raw), hash: hex0x(keccak_256(raw)), maxFee: tx.gas * tx.maxFeePerGas };
  }
  // Legacy with replay protection (EIP-155).
  const fields: Rlp[] = [num(tx.nonce), num(tx.gasPrice!), num(tx.gas), toField(tx.to), num(tx.value), tx.data];
  const { parity, r, s } = sign(keccak_256(rlpEncode([...fields, num(tx.chainId), new Uint8Array(), new Uint8Array()])));
  const raw = rlpEncode([...fields, num(tx.chainId * 2 + 35 + parity), num(r), num(s)]);
  return { raw: hex0x(raw), hash: hex0x(keccak_256(raw)), maxFee: tx.gas * tx.gasPrice! };
}

/** The address a private key controls on every EVM chain. */
export const evmAddressOf = (priv: Uint8Array): string => evmAddress(secp256k1.getPublicKey(priv, false));

/** Where a contract lands when `sender` creates it with `nonce`. */
export function contractAddress(sender: string, nonce: number): string {
  return evmChecksum(hex.encode(keccak_256(rlpEncode([evmBytes(sender), num(nonce)])).slice(12)));
}

/* ---------------- ABI ---------------- */

export type AbiType = 'address' | 'uint256' | 'uint64' | 'uint8' | 'bytes32' | 'bool' | 'bytes';
export type AbiValue = string | bigint | number | boolean | Uint8Array;

/** The first four bytes of Keccak-256 of a function signature such as "transfer(address,uint256)". */
export const selector = (signature: string): Uint8Array => keccak_256(utf8.decode(signature)).slice(0, 4);

function word(type: AbiType, v: AbiValue): Uint8Array {
  const out = new Uint8Array(32);
  if (type === 'address') out.set(evmBytes(v as string), 12);
  else if (type === 'bytes32') {
    const b = typeof v === 'string' ? unhex(v) : (v as Uint8Array);
    if (b.length !== 32) throw new Error('A bytes32 value must be 32 bytes.');
    out.set(b);
  } else if (type === 'bool') out[31] = v ? 1 : 0;
  else {
    const n = BigInt(v as bigint | number);
    const max = type === 'uint256' ? 1n << 256n : type === 'uint64' ? 1n << 64n : 1n << 8n;
    if (n < 0n || n >= max) throw new Error(`The number does not fit ${type}.`);
    const b = bigToBytes(n);
    out.set(b, 32 - b.length);
  }
  return out;
}

/** ABI-encodes arguments: fixed-size values in place, `bytes` behind an offset. */
export function abiEncode(types: AbiType[], values: AbiValue[]): Uint8Array {
  if (types.length !== values.length) throw new Error('Wrong number of arguments.');
  const heads: Uint8Array[] = [];
  const tails: Uint8Array[] = [];
  let offset = 32 * types.length;
  types.forEach((t, i) => {
    if (t !== 'bytes') return heads.push(word(t, values[i]));
    const b = values[i] as Uint8Array;
    const padded = new Uint8Array(32 + Math.ceil(b.length / 32) * 32);
    padded.set(word('uint256', BigInt(b.length)));
    padded.set(b, 32);
    heads.push(word('uint256', BigInt(offset)));
    tails.push(padded);
    offset += padded.length;
  });
  return concat(...heads, ...tails);
}

/** Calldata: selector, then the arguments. */
export function callData(signature: string, values: AbiValue[] = []): Uint8Array {
  const inside = signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')'));
  const types = (inside ? inside.split(',') : []) as AbiType[];
  return concat(selector(signature), abiEncode(types, values));
}

/** Reads the fixed-size words of a return value. */
export function abiWords(data: Uint8Array | string): Uint8Array[] {
  const b = typeof data === 'string' ? unhex(data) : data;
  const out: Uint8Array[] = [];
  for (let i = 0; i + 32 <= b.length; i += 32) out.push(b.slice(i, i + 32));
  return out;
}
export const wordToAddress = (w: Uint8Array): string => evmChecksum(hex.encode(w.slice(12)));
export const wordToBig = (w: Uint8Array): bigint => bytesToBig(w);

/** Reads a returned `string` or `bytes` (one dynamic value). */
export function abiString(data: Uint8Array | string): string {
  const b = typeof data === 'string' ? unhex(data) : data;
  if (b.length < 64) return '';
  const offset = Number(bytesToBig(b.slice(0, 32)));
  if (offset + 32 > b.length) return '';
  const len = Number(bytesToBig(b.slice(offset, offset + 32)));
  if (len > 100_000 || offset + 32 + len > b.length) return '';
  try {
    return utf8.encode(b.slice(offset + 32, offset + 32 + len));
  } catch {
    return '';
  }
}

/* ---------------- the token calls this wallet makes ---------------- */

export const erc20 = {
  balanceOf: (owner: string) => callData('balanceOf(address)', [owner]),
  transfer: (to: string, amount: bigint) => callData('transfer(address,uint256)', [to, amount]),
  approve: (spender: string, amount: bigint) => callData('approve(address,uint256)', [spender, amount]),
  allowance: (owner: string, spender: string) => callData('allowance(address,address)', [owner, spender]),
};

export const erc721 = {
  /** Moves a token without asking whoever receives it. Only for tokens that do not have the safe transfer (see chain/evm.ts, Hedera). */
  transferFrom: (from: string, to: string, tokenId: bigint) => callData('transferFrom(address,address,uint256)', [from, to, tokenId]),
  ownerOf: (tokenId: bigint) => callData('ownerOf(uint256)', [tokenId]),
  tokenURI: (tokenId: bigint) => callData('tokenURI(uint256)', [tokenId]),
  /** The safe transfer: a contract that receives it is told, which is how a swap lock is made in one step. */
  safeTransferFrom: (from: string, to: string, tokenId: bigint, data: Uint8Array = new Uint8Array()) => callData('safeTransferFrom(address,address,uint256,bytes)', [from, to, tokenId, data]),
};

export const erc1155 = {
  balanceOf: (owner: string, id: bigint) => callData('balanceOf(address,uint256)', [owner, id]),
  uri: (id: bigint) => callData('uri(uint256)', [id]),
  safeTransferFrom: (from: string, to: string, id: bigint, amount: bigint, data: Uint8Array = new Uint8Array()) => callData('safeTransferFrom(address,address,uint256,uint256,bytes)', [from, to, id, amount, data]),
};
