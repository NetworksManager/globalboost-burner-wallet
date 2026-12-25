/** Picks the provider for a chain from the current settings (live servers or demo data). */
import type { ChainId } from '../core/networks';
import { getState } from '../state/store';
import { bitcoinProvider } from './bitcoin';
import { demoProvider } from './demo';
import { ordpoolProvider } from './ordpool';
import type { ChainProvider } from './types';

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
