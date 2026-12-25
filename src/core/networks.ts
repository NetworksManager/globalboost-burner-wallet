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
export type AddrType = 'tr' | 'wpkh' | 'pkh';

export interface ChainDef {
  id: ChainId;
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
}

export const CHAINS: Record<ChainId, ChainDef> = {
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
  },
};

export const CHAIN_IDS: ChainId[] = ['bsty', 'btc'];
export const UNITS_PER_COIN = 100_000_000;

export const ADDR_TYPE_LABEL: Record<AddrType, string> = {
  tr: 'Taproot',
  wpkh: 'SegWit',
  pkh: 'Legacy',
};

/** Smallest output the network relays for each script type (Core's dust rule at 3 units/vB). */
export function dustLimit(type: AddrType | 'sh' | 'wsh' | 'unknown'): number {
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
