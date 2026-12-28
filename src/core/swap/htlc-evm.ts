/**
 * The hash-timelock on EVM chains: what to send to the BurnerHTLC contract
 * (contracts/BurnerHTLC.sol), and how to check what it holds.
 *
 * Nothing here talks to a network. Each function returns a call (where it
 * goes, how much coin rides with it, the data), and the wallet signs it as an
 * ordinary transaction. The id of a lock is a hash of its terms, so either
 * side can compute it from the agreed terms alone and then ask the chain one
 * question: is there an open lock with exactly this id?
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hex } from '@scure/base';
import { abiEncode, abiWords, callData, erc1155, erc20, erc721, hex0x, unhex, wordToAddress, wordToBig } from '../evm';
import { evmChecksum } from '../addresses';
import { HTLC_BYTECODE, HTLC_CODE_HASH } from './htlc-artifact';

export type EvmKind = 'native' | 'erc20' | 'erc721' | 'erc1155';
const KINDS: EvmKind[] = ['native', 'erc20', 'erc721', 'erc1155'];
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export interface EvmLock {
  chainId: number;
  /** The BurnerHTLC contract on that chain. */
  contract: string;
  sender: string;
  recipient: string;
  kind: EvmKind;
  /** Token contract. The zero address for the chain's own coin. */
  token: string;
  /** ERC-721 and ERC-1155 token id; 0 otherwise. */
  tokenId: bigint;
  /** Smallest units as the contract sees them; 1 for an ERC-721. */
  amount: bigint;
  /**
   * For the chain's own coin, where the contract counts it in other units than
   * the transaction does (Hedera): what to multiply `amount` by for the value
   * that goes into the transaction. The lock's id never includes it.
   */
  coinScale?: bigint;
  /** SHA-256 of the secret, 32 bytes. */
  hash: Uint8Array;
  /** Unix seconds. */
  timelock: number;
}

export interface EvmCall {
  to: string;
  value: bigint;
  data: Uint8Array;
}

/** The lock's id: the same hash the contract computes. */
export function evmLockId(l: EvmLock): string {
  return hex0x(
    keccak_256(
      abiEncode(
        ['uint256', 'address', 'address', 'address', 'uint8', 'address', 'uint256', 'uint256', 'bytes32', 'uint64'],
        [BigInt(l.chainId), l.contract, l.sender, l.recipient, KINDS.indexOf(l.kind), l.token, l.tokenId, l.amount, l.hash, BigInt(l.timelock)],
      ),
    ),
  );
}

/** The terms an NFT carries with it into the contract. */
const nftData = (l: EvmLock) => abiEncode(['address', 'bytes32', 'uint64'], [l.recipient, l.hash, BigInt(l.timelock)]);

/**
 * The transactions that make a lock, in order. A coin or an NFT takes one. An
 * ERC-20 takes an approval first, and tokens like USDT on Ethereum refuse to
 * change a non-zero approval, so an old one is cleared before.
 */
export function lockCalls(l: EvmLock, currentAllowance = 0n): EvmCall[] {
  if (l.amount <= 0n) throw new Error('Nothing to lock.');
  switch (l.kind) {
    case 'native':
      return [{ to: l.contract, value: l.amount * (l.coinScale ?? 1n), data: callData('lockNative(address,bytes32,uint64)', [l.recipient, l.hash, BigInt(l.timelock)]) }];
    case 'erc20': {
      const calls: EvmCall[] = [];
      if (currentAllowance < l.amount) {
        if (currentAllowance > 0n) calls.push({ to: l.token, value: 0n, data: erc20.approve(l.contract, 0n) });
        calls.push({ to: l.token, value: 0n, data: erc20.approve(l.contract, l.amount) });
      }
      calls.push({ to: l.contract, value: 0n, data: callData('lockERC20(address,uint256,address,bytes32,uint64)', [l.token, l.amount, l.recipient, l.hash, BigInt(l.timelock)]) });
      return calls;
    }
    case 'erc721':
      // One step and no approval: the token contract tells the lock contract, which records the terms.
      return [{ to: l.token, value: 0n, data: erc721.safeTransferFrom(l.sender, l.contract, l.tokenId, nftData(l)) }];
    case 'erc1155':
      return [{ to: l.token, value: 0n, data: erc1155.safeTransferFrom(l.sender, l.contract, l.tokenId, l.amount, nftData(l)) }];
  }
}

/** Collects a lock for its recipient. Anyone can send it; it shows the secret to everyone. */
export const redeemCall = (contract: string, id: string, secret: Uint8Array): EvmCall => ({ to: contract, value: 0n, data: callData('redeem(bytes32,bytes32)', [id, secret]) });
/** Returns a lock to its sender after the timelock. Anyone can send it. */
export const refundCall = (contract: string, id: string): EvmCall => ({ to: contract, value: 0n, data: callData('refund(bytes32)', [id]) });
/** The read that returns everything about one lock. */
export const readLockCall = (id: string): Uint8Array => callData('locks(bytes32)', [id]);

export interface EvmLockState {
  state: 'none' | 'open' | 'redeemed' | 'refunded';
  sender: string;
  recipient: string;
  kind: EvmKind;
  token: string;
  tokenId: bigint;
  amount: bigint;
  hash: Uint8Array;
  timelock: number;
  /** The revealed secret, once redeemed. */
  secret: Uint8Array | null;
}

/** Reads the answer to `readLockCall`. */
export function parseLock(returned: string | Uint8Array): EvmLockState {
  const w = abiWords(returned);
  if (w.length < 10) throw new Error('The lock contract gave an answer that cannot be read.');
  const state = (['none', 'open', 'redeemed', 'refunded'] as const)[Number(wordToBig(w[8]))];
  if (!state) throw new Error('The lock contract gave an answer that cannot be read.');
  return {
    sender: wordToAddress(w[0]),
    recipient: wordToAddress(w[1]),
    kind: KINDS[Number(wordToBig(w[2]))] ?? 'native',
    token: wordToAddress(w[3]),
    tokenId: wordToBig(w[4]),
    amount: wordToBig(w[5]),
    hash: w[6],
    timelock: Number(wordToBig(w[7])),
    state,
    secret: state === 'redeemed' ? w[9] : null,
  };
}

/**
 * Compares what the chain holds with the agreed terms. Returns null when they
 * match, or the first difference in plain words. The id already commits to
 * every field; this spells it out so a failure can be explained.
 */
export function lockProblem(onChain: EvmLockState, l: EvmLock): string | null {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (onChain.state === 'none') return 'There is no such lock on the chain.';
  if (!same(onChain.sender, l.sender)) return 'The lock was made by another address.';
  if (!same(onChain.recipient, l.recipient)) return 'The lock pays to another address.';
  if (onChain.kind !== l.kind || !same(onChain.token, l.token)) return 'The lock holds a different asset.';
  if (onChain.tokenId !== l.tokenId) return 'The lock holds a different token id.';
  if (onChain.amount !== l.amount) return 'The lock holds a different amount.';
  if (hex.encode(onChain.hash) !== hex.encode(l.hash)) return 'The lock uses a different hash.';
  if (onChain.timelock !== l.timelock) return 'The lock has a different refund time.';
  return null;
}

/** True when the code at an address is exactly the reviewed contract. Checked before trusting any lock in it. */
export function isBurnerHtlc(codeHex: string): boolean {
  const code = unhex(codeHex);
  return code.length > 0 && hex0x(keccak_256(code)) === HTLC_CODE_HASH;
}

/** The transaction data that creates the contract. It has no owner, so it does not matter who sends this. */
export const deployData = (): Uint8Array => unhex(HTLC_BYTECODE);

/** Normalises an address for a lock, or throws. */
export const lockAddress = (a: string): string => evmChecksum(a);
