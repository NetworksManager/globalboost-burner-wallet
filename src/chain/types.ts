/**
 * What the wallet needs from a chain. Keys never go near this layer: providers
 * only read public data and relay transactions that are already signed.
 */
import type { WatchAddress } from '../core/keys';
import type { AddrType, ChainId, UtxoChainId } from '../core/networks';
import type { InscriptionKind, Trait } from '../core/inscriptions';
import type { Utxo } from '../core/tx';

export interface AddressBalance {
  address: string;
  type: AddrType;
  /** Confirmed units. */
  confirmed: number;
  /** Net effect of unconfirmed transactions (can be negative). */
  pending: number;
  txCount: number;
  inscriptionCount?: number;
}

export interface HistoryItem<C extends UtxoChainId = ChainId> {
  chain: C;
  txid: string;
  /** Unix seconds: block time, or when it was first seen. */
  time: number | null;
  height: number | null;
  confirmed: boolean;
  /** Net change for this burner. Negative: sent (fee included). */
  delta: number;
  fee: number | null;
  /** Addresses on the other side, as far as known. */
  others: string[];
  inscriptions: { id: string; number?: number | null; kind?: string }[];
  /** Has a data output, which may be an encrypted note. */
  hasData: boolean;
}

export interface FeeRates {
  fast: number;
  normal: number;
  slow: number;
  min: number;
}

export interface InscriptionCard<C extends UtxoChainId = ChainId> {
  chain: C;
  id: string;
  number: number | null;
  contentType: string | null;
  kind: InscriptionKind;
  contentLength: number | null;
  genesisHeight: number | null;
  genesisTime: number | null;
  /** Coin that carries it now. */
  location: { txid: string; vout: number; offset: number } | null;
  outputValue: number | null;
  address: string | null;
  title: string | null;
}

export interface InscriptionDetail<C extends UtxoChainId = ChainId> extends InscriptionCard<C> {
  genesisTxid: string | null;
  genesisFee: number | null;
  metadata: unknown;
  traits: Trait[];
  description: string | null;
  collection: string | null;
  categories: string[];
  tags: string[];
  places: string[];
  metaprotocol: string | null;
  charms: string[];
  /** Number of the inscribed unit (ord calls it the sat; GlobalBoost calls it the boost). */
  unitNumber: string | null;
  rarity: string | null;
  transferCount: number | null;
  parents: string[];
  children: string[];
  delegate: string | null;
  /** The number ord-globalboost gives it, when different (GlobalBoost only). */
  ordNumber: number | null;
}

export interface InscriptionTransfer {
  kind: 'genesis' | 'transfer';
  txid: string;
  height: number | null;
  time: number | null;
  address: string | null;
  value: number | null;
}

export interface TxDetail {
  txid: string;
  confirmed: boolean;
  /** Block it is in. Null while it waits for one. */
  height?: number | null;
  time: number | null;
  inputs: { address: string | null; scriptHex: string | null; value: number | null }[];
  outputs: { address: string | null; scriptHex: string; value: number }[];
}

export interface ProviderStatus {
  /** False when inscriptions could not be checked, so coins are held back. */
  ordinalsOk: boolean;
  note?: string;
}

/** An unspent output as the chain lists it: no opinion on what it carries. */
export interface Unspent {
  txid: string;
  vout: number;
  value: number;
  /** Null while unconfirmed. */
  height: number | null;
}

export interface ChainProvider<C extends UtxoChainId = ChainId> {
  chain: C;
  getBalances(watch: WatchAddress[]): Promise<AddressBalance[]>;
  /** Unspent coins, each marked with what it carries and whether it is held back. */
  getUtxos(watch: WatchAddress[], ownPending: Set<string>): Promise<{ utxos: Utxo[]; status: ProviderStatus }>;
  getHistory(watch: WatchAddress[]): Promise<HistoryItem<C>[]>;
  getFees(): Promise<FeeRates>;
  getRawTx(txid: string): Promise<string>;
  /** Height of the newest block. With a transaction's own height it gives its confirmations. */
  getTipHeight(): Promise<number>;
  getTx(txid: string): Promise<TxDetail>;
  /** Everything unspent at one address, unchecked. How a swap lock is found: what others send there cannot push it off the list. */
  getUnspent(address: string): Promise<Unspent[]>;
  /** The transaction that spent an output, waiting ones included, or null while nothing has. */
  getOutspend(txid: string, vout: number): Promise<string | null>;
  /** Relays a signed transaction. Returns its id. */
  broadcast(hex: string): Promise<string>;
  getInscriptions(watch: WatchAddress[], search?: string): Promise<InscriptionCard<C>[]>;
  getInscription(id: string): Promise<InscriptionDetail<C>>;
  getTransfers(id: string): Promise<InscriptionTransfer[] | null>;
  /** URL of the raw content. Never executed by the wallet: shown as an image or in a sandbox. */
  contentUrl(id: string): string;
  explorerTx(txid: string): string;
  explorerAddress(address: string): string;
  explorerInscription(id: string): string;
}

/** Coins this small could be inscription postage. Held back when the index cannot be asked. */
export const SMALL_COIN = 10_000;
