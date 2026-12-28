/**
 * Chain definitions. One private key gives the burner an address on both
 * chains: GlobalBoost and Bitcoin use the same curve, the same script types
 * and even the same WIF version byte (0x80). Only the address prefixes differ.
 *
 * GlobalBoost values mirror GlobalBoost Core 25.x (src/kernel/chainparams.cpp)
 * and the constants already used by globalboost-wallet and ordpool-globalboost.
 */
import type { BTC_NETWORK } from '@scure/btc-signer/utils.js';

export type ChainId = 'bsty' | 'btc';
/**
 * Every chain that is spent with Bitcoin-style transactions. `ChainId` stays the
 * home pair the wallet was built around (the two with Ordinals galleries);
 * Litecoin and Dogecoin share the same key, the same builders in tx.ts and the
 * same rule that small unchecked coins are never spent as money.
 */
export type UtxoChainId = ChainId | 'ltc' | 'doge';
export type AddrType = 'tr' | 'wpkh' | 'pkh';

export interface ChainDef {
  id: UtxoChainId;
  name: string;
  ticker: string;
  /** Name of the smallest unit: 1 BSTY = 100,000,000 boosts, 1 BTC = 100,000,000 sats. */
  unit: string;
  units: string;
  net: BTC_NETWORK;
  /** Scheme of payment links (BIP21). */
  uriScheme: string;
  /** WIF version bytes written by old wallets. Read on import, never written. */
  legacyWif: number[];
  /** What the Ordinals on this chain are called in the interface. */
  ordinalsName: string;
  /** Lowest fee rate the network relays, in units per virtual byte. */
  minFeeRate: number;
  /** Address types the chain has. The first one is the default: receiving, change and what the interface shows. */
  types: AddrType[];
  /** One dust limit for every output, where the chain sets it as a flat amount instead of by script size. */
  dust?: number;
  /** Coins this small could be carrying an inscription. Held back when no index can be asked. */
  smallCoin: number;
}

export const CHAINS: Record<UtxoChainId, ChainDef> = {
  bsty: {
    id: 'bsty',
    name: 'GlobalBoost',
    ticker: 'BSTY',
    unit: 'boost',
    units: 'boosts',
    net: { bech32: 'gb', pubKeyHash: 77, scriptHash: 139, wif: 0x80 },
    uriScheme: 'globalboost',
    legacyWif: [0xd0, 0xcd], // GlobalBoost-Y 0.16 / 0.17
    ordinalsName: 'GlobalBoost Ordinals',
    minFeeRate: 1,
    types: ['tr', 'wpkh', 'pkh'],
    smallCoin: 10_000,
  },
  btc: {
    id: 'btc',
    name: 'Bitcoin',
    ticker: 'BTC',
    unit: 'sat',
    units: 'sats',
    net: { bech32: 'bc', pubKeyHash: 0, scriptHash: 5, wif: 0x80 },
    uriScheme: 'bitcoin',
    legacyWif: [],
    ordinalsName: 'Bitcoin Ordinals',
    minFeeRate: 1,
    types: ['tr', 'wpkh', 'pkh'],
    smallCoin: 10_000,
  },
  ltc: {
    id: 'ltc',
    name: 'Litecoin',
    ticker: 'LTC',
    unit: 'litoshi',
    units: 'litoshis',
    net: { bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0 },
    uriScheme: 'litecoin',
    legacyWif: [],
    ordinalsName: 'Litecoin Ordinals',
    minFeeRate: 1,
    // SegWit first: ltc1q is what every Litecoin wallet and exchange accepts.
    types: ['wpkh', 'tr', 'pkh'],
    smallCoin: 10_000,
  },
  doge: {
    id: 'doge',
    name: 'Dogecoin',
    ticker: 'DOGE',
    unit: 'koinu',
    units: 'koinu',
    // Dogecoin has no SegWit: the bech32 prefix is never used, only D... addresses.
    net: { bech32: 'doge', pubKeyHash: 0x1e, scriptHash: 0x16, wif: 0x9e },
    uriScheme: 'dogecoin',
    legacyWif: [],
    ordinalsName: 'Doginals',
    // Dogecoin Core 1.14.6 and later: 0.01 DOGE per kilobyte, and 0.01 DOGE as the smallest output.
    minFeeRate: 1000,
    types: ['pkh'],
    dust: 1_000_000,
    smallCoin: 1_000_000,
  },
};

/** The home pair. Everything written before the multi-chain layer iterates over these two. */
export const CHAIN_IDS: ChainId[] = ['bsty', 'btc'];
export const UTXO_CHAIN_IDS: UtxoChainId[] = ['bsty', 'btc', 'ltc', 'doge'];
export const UNITS_PER_COIN = 100_000_000;

export const ADDR_TYPE_LABEL: Record<AddrType, string> = {
  tr: 'Taproot',
  wpkh: 'SegWit',
  pkh: 'Legacy',
};

/** Smallest output the network relays for each script type (Core's dust rule at 3 units/vB). */
export function dustLimit(type: AddrType | 'sh' | 'wsh' | 'unknown', chain?: UtxoChainId): number {
  const flat = chain ? CHAINS[chain].dust : undefined;
  if (flat) return flat;
  switch (type) {
    case 'tr':
    case 'wsh':
      return 330;
    case 'wpkh':
      return 294;
    case 'sh':
      return 540;
    default:
      return 546;
  }
}

/** Default public endpoints. All of them can be changed in Settings. */
export const DEFAULT_ENDPOINTS = {
  /** Ordpool GlobalBoost: BSTY balances, coins, history, fees, broadcast and every inscription. */
  ordpool: 'https://ordpool.globalboost.ai',
  /** Any Esplora-compatible server (mempool.space, blockstream.info, your own). */
  esplora: 'https://mempool.space/api',
  /** Any ord server with its JSON API on (ordinals.com, your own). */
  ord: 'https://ordinals.com',
};
export type Endpoints = typeof DEFAULT_ENDPOINTS;
