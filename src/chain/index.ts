/** Picks the provider or adapter for a network from the current settings (live servers or demo data). */
import { isEvm, isUtxo, NETS, type NetId } from '../core/assets';
import type { ChainId, UtxoChainId } from '../core/networks';
import { getState } from '../state/store';
import type { ChainAdapter } from './adapter';
import { bitcoinProvider } from './bitcoin';
import { ordpoolBoard, type BoardApi } from './board';
import { demoProvider } from './demo';
import { demoBoard } from './demo-board';
import { demoMarket } from './demo-market';
import { demoAdapter } from './demo-multi';
import { NET_ENDPOINTS, type EndpointKey } from './endpoints';
import { evmAdapter } from './evm';
import { ordpoolMarket, type MarketApi } from './market';
import { ordpoolProvider } from './ordpool';
import type { ChainProvider } from './types';
import { blockbookProvider, esploraProvider, utxoAdapter } from './utxo';
import { watchAdapter } from './watch';

const cache = new Map<string, ChainProvider>();

export function providerFor(chain: ChainId): ChainProvider {
  const { demo, endpoints } = getState().settings;
  const key = demo ? `demo:${chain}` : chain === 'bsty' ? `bsty:${endpoints.ordpool}` : `btc:${endpoints.esplora}|${endpoints.ord}`;
  let p = cache.get(key);
  if (!p) {
    p = demo ? demoProvider(chain) : chain === 'bsty' ? ordpoolProvider(endpoints.ordpool) : bitcoinProvider(endpoints.esplora, endpoints.ord);
    cache.set(key, p);
  }
  return p;
}

let market: { key: string; api: MarketApi } | null = null;
/** The marketplace for GlobalBoost Ordinals. It runs on the same Ordpool server the balances come from. */
export function marketFor(): MarketApi {
  const { demo, endpoints } = getState().settings;
  const key = demo ? 'demo' : endpoints.ordpool;
  if (market?.key !== key) market = { key, api: demo ? demoMarket() : ordpoolMarket(endpoints.ordpool) };
  return market.api;
}

/** The notice board for swap offers, on the same server. */
export function boardFor(): BoardApi {
  const { demo, endpoints } = getState().settings;
  return demo ? demoBoard() : ordpoolBoard(endpoints.ordpool);
}

/* ---------------- every network, behind one interface ---------------- */

/** Servers the owner set for the newer networks, by key. Filled by state/multi.ts; empty means the defaults. */
let overrides: Partial<Record<EndpointKey, string>> = {};
export function setNetEndpoints(e: Partial<Record<EndpointKey, string>>): void {
  overrides = e;
  adapters.clear();
}
export const endpointOf = (k: EndpointKey): string => overrides[k]?.trim() || NET_ENDPOINTS[k];

const adapters = new Map<string, ChainAdapter>();

/** The provider for any Bitcoin-style chain. Litecoin and Dogecoin read an Esplora API when the URL ends in /api, a Blockbook server otherwise. */
export function utxoProviderFor<C extends UtxoChainId>(chain: C): ChainProvider<C> {
  if (chain === 'bsty' || chain === 'btc') return providerFor(chain) as unknown as ChainProvider<C>;
  const url = endpointOf(chain);
  return /\/api\/?$/.test(url) ? esploraProvider(chain, url) : blockbookProvider(chain, url);
}

/**
 * The adapter for a network. `pubOf` lets a Bitcoin-style adapter expand one of
 * the burner's own addresses to all its address types; it is the burner's
 * public key, never anything secret.
 */
export function adapterFor(net: NetId, pubOf: (address: string) => Uint8Array | null = () => null): ChainAdapter {
  const demo = getState().settings.demo;
  // Bitcoin-style adapters close over the public key they were made for, so they are not shared.
  if (isUtxo(net) && !(demo && net !== 'bsty' && net !== 'btc')) return utxoAdapter(utxoProviderFor(net), pubOf);
  const key = demo ? `demo:${net}` : `${net}:${net === 'xmr' ? '' : endpointOf(net as EndpointKey)}`;
  let a = adapters.get(key);
  if (!a) {
    a = demo ? demoAdapter(net) : isEvm(net) ? evmAdapter(net, endpointOf(net), { ipfsGateway: endpointOf('ipfs') }) : watchAdapter(net, NETS[net].level === 'watch' ? endpointOf(net as EndpointKey) : '');
    adapters.set(key, a);
  }
  return a;
}
