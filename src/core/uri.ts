/**
 * Links the wallet makes and understands:
 *  - BIP21 payment URIs (globalboost:... and bitcoin:...), read by any wallet
 *  - request links that open GlobalBoost Burner with a payment filled in
 *  - claim links that hand a whole temporary burner to someone
 *  - note links that carry an encrypted message
 *  - pairing links that connect two browsers directly (see mesh/links/pair.ts)
 * Everything after the "#" stays in the browser: it is never sent to a server.
 */
import { detectAddress, parseAddress } from './keys';
import { CHAINS, CHAIN_IDS, type ChainId } from './networks';
import { formatCoin, parseCoin } from './format';

export interface PayRequest {
  chain: ChainId;
  address: string;
  amount?: number;
  memo?: string;
  label?: string;
  /** Id of a session that may pay this without asking (see sessions.ts). */
  session?: string;
}

export function buildBip21(r: PayRequest): string {
  const q = new URLSearchParams();
  if (r.amount) q.set('amount', formatCoin(r.amount, { group: false }));
  if (r.label) q.set('label', r.label);
  if (r.memo) q.set('message', r.memo);
  const qs = q.toString().replace(/\+/g, '%20');
  return `${CHAINS[r.chain].uriScheme}:${r.address}${qs ? '?' + qs : ''}`;
}

/** Address of this app without any "#..." part, so links work wherever it is hosted. */
export function appBase(): string {
  if (typeof location === 'undefined') return 'https://burner.globalboost.ai/';
  return location.origin + location.pathname;
}

export function buildPayLink(r: PayRequest, base = appBase()): string {
  const q = new URLSearchParams({ c: r.chain, to: r.address });
  if (r.amount) q.set('a', formatCoin(r.amount, { group: false }));
  if (r.memo) q.set('m', r.memo);
  return `${base}#/pay?${q.toString()}`;
}

export function buildClaimLink(payload: string, base = appBase()): string {
  return `${base}#/claim/${payload}`;
}

export function buildNoteLink(payload: string, base = appBase()): string {
  return `${base}#/note/${payload}`;
}

export function buildPairLink(payload: string, base = appBase()): string {
  return `${base}#/pair/${payload}`;
}

export type Scanned =
  | { kind: 'pay'; request: PayRequest }
  | { kind: 'claim'; payload: string }
  | { kind: 'note'; payload: string }
  | { kind: 'pair'; payload: string }
  | { kind: 'key'; key: string }
  | { kind: 'unknown' };

/** Understands whatever was pasted or scanned: an address, a payment URI, or one of the app's links. */
export function parseScanned(input: string): Scanned {
  const raw = input.trim();
  if (!raw) return { kind: 'unknown' };

  // App links: anything with "#/pay?", "#/claim/", "#/note/" or "#/pair/".
  const hash = raw.includes('#/') ? raw.slice(raw.indexOf('#/') + 1) : raw.startsWith('/') ? raw : '';
  if (hash.startsWith('/pay?')) {
    const q = new URLSearchParams(hash.slice(5));
    const chain = q.get('c') as ChainId | null;
    const to = q.get('to') ?? '';
    if (chain && CHAIN_IDS.includes(chain) && parseAddress(to, chain)) {
      const amount = q.get('a') ? parseCoin(q.get('a')!) : null;
      return {
        kind: 'pay',
        request: { chain, address: to, amount: amount ?? undefined, memo: q.get('m')?.slice(0, 200) || undefined, session: q.get('s') || undefined },
      };
    }
    return { kind: 'unknown' };
  }
  if (hash.startsWith('/claim/')) return { kind: 'claim', payload: hash.slice(7) };
  if (hash.startsWith('/note/')) return { kind: 'note', payload: hash.slice(6) };
  if (hash.startsWith('/pair/')) return { kind: 'pair', payload: hash.slice(6) };

  // BIP21.
  const m = /^(globalboost|bitcoin|bsty):(?:\/\/)?([^?]+)(?:\?(.*))?$/i.exec(raw);
  if (m) {
    const chain: ChainId = m[1].toLowerCase() === 'bitcoin' ? 'btc' : 'bsty';
    const address = m[2];
    if (!parseAddress(address, chain)) return { kind: 'unknown' };
    const q = new URLSearchParams(m[3] ?? '');
    const amount = q.get('amount') ? parseCoin(q.get('amount')!) : null;
    return {
      kind: 'pay',
      request: { chain, address, amount: amount ?? undefined, memo: (q.get('message') ?? q.get('label'))?.slice(0, 200) || undefined },
    };
  }

  // A bare address.
  const parsed = detectAddress(raw);
  if (parsed) return { kind: 'pay', request: { chain: parsed.chain, address: raw } };

  // A private key (WIF) to sweep or import.
  if (/^[KL5][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(raw)) return { kind: 'key', key: raw };
  return { kind: 'unknown' };
}
