/**
 * One shape for every network.
 *
 * An adapter reads public data and relays bytes that are already signed. It
 * never sees a key and never decides what a transaction does: `buildUnsignedTx`
 * only gathers what a signer needs from the network (coins, a nonce, current
 * fees), src/core builds and signs from that, and the result is shown in full
 * before `broadcastSignedTx` is ever called.
 *
 * Families live in one file each: utxo.ts (GlobalBoost, Bitcoin, Litecoin,
 * Dogecoin), evm.ts (Ethereum, BNB Smart Chain, Avalanche, HyperEVM, Hedera),
 * watch.ts (networks this wallet can show but not yet send on). Every endpoint
 * is public, key-free and can be replaced in Settings.
 */
import type { AssetDef, NetId } from '../core/assets';
import type { EvmTx } from '../core/evm';
import type { UtxoChainId } from '../core/networks';
import type { LockView } from '../core/swap/engine';
import type { EvmCall } from '../core/swap/htlc-evm';
import type { HtlcCoin } from '../core/swap/htlc-utxo';
import type { Side, SwapTerms } from '../core/swap/terms';
import type { Utxo } from '../core/tx';

export interface Balance {
  /** Asset id from core/assets.ts. */
  asset: string;
  /** Smallest units. */
  amount: bigint;
  /** Not in a block yet, where the network reports it. */
  pending?: bigint;
}

/** Told about each token whose balance could not be read. */
export type Missed = (asset: string, why: string) => void;

export interface Activity {
  id: string;
  /** Unix seconds. */
  time: number | null;
  confirmed: boolean;
  asset: string;
  /** Net change for this address. Negative: sent. */
  delta: bigint;
  other?: string;
}

/** An NFT, an inscription or another one-of-a-kind thing. Never spent as money. */
export interface Collectible {
  net: NetId;
  /** Inscription id, or "contract:tokenId". */
  id: string;
  kind: 'inscription' | 'erc721' | 'erc1155';
  title: string | null;
  /** Where its picture is. Shown as an image, never executed. */
  image: string | null;
  contract?: string;
  tokenId?: bigint;
  /** How many the address holds (ERC-1155). */
  amount?: bigint;
  description?: string | null;
}

/** A token the owner asked the wallet to keep an eye on. Chains without an index cannot list them by themselves. */
export interface Tracked {
  kind: 'erc721' | 'erc1155';
  contract: string;
  tokenId: bigint;
}

export interface FeeQuote {
  /** Bitcoin-style: units per virtual byte. EVM: wei per gas, the most a transaction will pay. */
  slow: bigint;
  normal: bigint;
  fast: bigint;
  /** EVM with a base fee: the tip that goes with it. */
  tip?: bigint;
}

/** What somebody wants to do, before the network has been asked anything. */
export type Intent =
  | { kind: 'coin'; to: string; amount: bigint | 'max' }
  | { kind: 'token'; contract: string; to: string; amount: bigint }
  | { kind: 'nft'; contract: string; tokenId: bigint; to: string }
  | { kind: 'multi'; contract: string; tokenId: bigint; amount: bigint; to: string }
  /** A contract call that core already built (a swap lock, a redeem, a refund). */
  | { kind: 'call'; call: EvmCall }
  /** Creating a contract from its bytecode (the swap lock contract, which anyone may deploy). */
  | { kind: 'deploy'; data: Uint8Array };

/** Everything a signer needs, and nothing signed. */
export type UnsignedTx =
  | { family: 'utxo'; chain: UtxoChainId; utxos: Utxo[]; feeRate: number; getRawTx: (txid: string) => Promise<string> }
  | { family: 'evm'; tx: EvmTx; /** Most it can cost in fees, in wei. */ maxFee: bigint };

export class NotYet extends Error {}

export interface ChainAdapter {
  net: NetId;
  /**
   * The coin and the tokens asked about. When the coin was read but a token was
   * not, `missed` is told which one and why, and the rest is returned. Without
   * `missed`, one failure fails the read: a gap is never passed off as a zero.
   */
  getBalance(address: string, assets: AssetDef[], missed?: Missed): Promise<Balance[]>;
  /** Recent activity. Empty where the network has no public index for it. */
  getHistory(address: string): Promise<Activity[]>;
  /** NFTs, inscriptions and the like. `tracked` is checked on chain where nothing can list them. */
  getAssets(address: string, tracked?: Tracked[]): Promise<Collectible[]>;
  getAssetDetail(id: string): Promise<Collectible>;
  estimateFee(): Promise<FeeQuote>;
  buildUnsignedTx(from: string, intent: Intent): Promise<UnsignedTx>;
  /** Relays signed bytes. Returns the transaction id. */
  broadcastSignedTx(raw: string): Promise<string>;
  /**
   * What the chain shows about one of a swap's two locks. `known` is the coin
   * this wallet already saw it in, on a Bitcoin-style chain: with it, the lock
   * is read directly instead of searched for.
   */
  readLock(terms: SwapTerms, side: Side, known?: HtlcCoin): Promise<LockView & { coin?: HtlcCoin }>;
  /** Why a token cannot be put into a swap lock on this network, or null when it can. Left out where every token can. */
  whyNotLockable?(contract: string): Promise<string | null>;
  /** True once a transaction is in a block (and did not fail). Null: not yet. */
  isMined(txid: string): Promise<boolean | null>;
  explorerTx(id: string): string;
  explorerAddress(address: string): string;
}

/** Fills {} in an explorer link. */
export const link = (template: string, value: string): string => template.replace('{}', value);
