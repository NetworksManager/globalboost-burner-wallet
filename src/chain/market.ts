/**
 * The marketplace of Ordpool GlobalBoost, as this wallet uses it. The protocol
 * is ordpool-globalboost's docs/MARKETPLACE.md; the routes are the ones in its
 * backend/src/api/routes/market.ts.
 *
 * The market is a notice board. It keeps offers that sellers signed and helps
 * a buyer build the transaction that completes one. It never holds a key, a
 * coin or an inscription. Everything it says is checked again in
 * core/market before anything is signed.
 */
import type { OfferedCoin } from '../core/market/offer';
import { getJson, HttpError, post, trimSlash } from './http';
import { card, type ApiCard } from './ordpool';
import type { InscriptionCard } from './types';

export type ListingStatus = 'active' | 'sold' | 'moved' | 'delisted';
export type MarketSort = 'newest' | 'price_asc' | 'price_desc' | 'number';

export interface MarketQuery {
  q?: string;
  sort?: MarketSort;
  page?: number;
}

/** A listing as it stands on the board. */
export interface MarketItem {
  id: number;
  status: ListingStatus;
  price: number;
  /** The coin on offer. Its boosts go to the buyer too. */
  coin: OfferedCoin;
  payout: string;
  /** Unix seconds. */
  createdAt: number;
  /** A transaction spending the coin is waiting for a block. */
  pending: boolean;
  /** What ended it. */
  closedTxid: string | null;
  card: InscriptionCard | null;
}

export interface MarketPage {
  total: number;
  /** Lowest price among everything that matches. */
  floor: number | null;
  items: MarketItem[];
}

/** One listing with the offer the seller signed. */
export interface MarketListing extends MarketItem {
  psbt: string;
  /** The market's own check of the offer. The wallet makes its own (core/market/offer.ts). */
  verified: boolean;
  /** Everything on the coin. The buyer gets all of it. */
  onCoin: InscriptionCard[];
}

export interface MarketApi {
  /** Says which market an offer was put on. */
  server: string;
  browse(q: MarketQuery): Promise<MarketPage>;
  listing(id: number): Promise<MarketListing>;
  /** The active listing of an inscription, if there is one. */
  ofInscription(inscription: string): Promise<MarketItem | null>;
  /** Puts a signed offer on the board. */
  list(inscription: string, psbt: string): Promise<{ id: number; token: string }>;
  /** Takes a listing off the board. The signed offer itself stays good until the coin moves. */
  hide(id: number, token: string): Promise<ListingStatus>;
  /** The transaction that completes an offer, for the buyer to check and sign. */
  purchase(id: number, p: { payFrom: string; receive: string; feeRate: number }): Promise<string>;
  /** Relays a finished purchase. */
  broadcast(hex: string): Promise<string>;
  /** The listing's page on the explorer. */
  pageUrl(id: number): string;
}

interface ApiListing {
  id: number;
  status: ListingStatus;
  price: number;
  postage: number;
  seller: string;
  payout: string;
  outpoint: { txid: string; vout: number };
  createdAt: string;
  closed: { txid: string } | null;
  pending: boolean;
  inscription: ApiCard | null;
}

const unreadable = () => new HttpError('The market answered with something the wallet cannot read.', 502);
const whole = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw unreadable();
  return n;
};
const words = (v: unknown): string => {
  if (typeof v !== 'string' || v.length > 400_000) throw unreadable();
  return v;
};
const txid = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw unreadable();
  return v;
};

function item(l: ApiListing): MarketItem {
  return {
    id: whole(l.id),
    status: l.status,
    price: whole(l.price),
    coin: { txid: txid(l.outpoint?.txid), vout: whole(l.outpoint?.vout), value: whole(l.postage), address: words(l.seller) },
    payout: words(l.payout),
    createdAt: Math.floor(Date.parse(l.createdAt) / 1000) || 0,
    pending: !!l.pending,
    closedTxid: l.closed ? txid(l.closed.txid) : null,
    card: l.inscription ? card(l.inscription, l.seller) : null,
  };
}

export function ordpoolMarket(baseUrl: string): MarketApi {
  const base = trimSlash(baseUrl);
  const api = (path: string) => `${base}/api/v1/market${path}`;
  // Sent once. A second try could list twice, or tell a buyer "no" about a purchase that went through.
  const send = async <T>(path: string, body: unknown): Promise<T> => {
    const text = await post(api(path), JSON.stringify(body), 'application/json');
    try {
      return JSON.parse(text) as T;
    } catch {
      throw unreadable();
    }
  };
  return {
    server: base,
    async browse({ q, sort = 'newest', page = 0 }) {
      const query = new URLSearchParams({ sort, page: String(page), limit: '24', ...(q?.trim() ? { q: q.trim() } : {}) });
      const r = await getJson<{ total: number; floor: number | null; items: ApiListing[] }>(api(`/listings?${query}`), { retry: 1 });
      return { total: whole(r.total), floor: r.floor === null ? null : whole(r.floor), items: r.items.map(item) };
    },
    async listing(id) {
      const l = await getJson<ApiListing & { psbt: string; verified: boolean; onOutput: ApiCard[] }>(api(`/listings/${id}`), { retry: 1 });
      return { ...item(l), psbt: words(l.psbt), verified: l.verified === true, onCoin: (l.onOutput ?? []).map((c) => card(c, l.seller)) };
    },
    async ofInscription(inscription) {
      const r = await getJson<{ active: ApiListing | null }>(api(`/inscription/${inscription}`), { retry: 1 });
      return r.active ? item(r.active) : null;
    },
    async list(inscription, psbt) {
      const r = await send<{ id: number; manageToken: string }>('/listings', { inscription, psbt });
      return { id: whole(r.id), token: words(r.manageToken) };
    },
    async hide(id, token) {
      return (await send<{ status: ListingStatus }>(`/listings/${id}/delist`, { token })).status;
    },
    async purchase(id, p) {
      return words((await send<{ psbt: string }>(`/listings/${id}/buy`, p)).psbt);
    },
    async broadcast(hex) {
      return txid((await send<{ txid: string }>('/broadcast', { signed: hex })).txid);
    },
    pageUrl: (id) => `${base}/market/listing/${id}`,
  };
}
