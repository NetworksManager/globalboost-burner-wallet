/**
 * The swap board of Ordpool GlobalBoost, as this wallet uses it. The routes are
 * the ones in ordpool-globalboost's backend/src/api/routes/swap.ts, and what it
 * accepts is in its backend/src/lib/swapboard.ts.
 *
 * The board is a notice board: offers hang there as text, and the answers to
 * them wait for their maker. It holds no key and no coin. What it says about an
 * offer next to the offer's own text is not used for anything: the wallet reads
 * the text itself and checks the chains itself.
 */
import { getJson, HttpError, post, trimSlash } from './http';

/** The networks the board lists, always GlobalBoost against one of the others. */
export type BoardNet = 'bsty' | 'btc' | 'ltc' | 'doge';
export const BOARD_NETS: readonly BoardNet[] = ['bsty', 'btc', 'ltc', 'doge'];

export interface BoardQuery {
  /** The maker's side: what whoever takes the offer gets. */
  give?: BoardNet;
  /** What whoever takes the offer pays with. */
  want?: BoardNet;
  sort?: 'rate' | 'newest' | 'amount';
  page?: number;
  limit?: number;
}

/** An offer as it hangs on the board. */
export interface BoardEntry {
  id: number;
  /** The offer, as its maker's wallet wrote it. */
  text: string;
  /** How many have answered. */
  answers: number;
}

export interface BoardApi {
  /** Says which board an offer hangs on. */
  server: string;
  browse(q: BoardQuery): Promise<{ total: number; items: BoardEntry[] }>;
  /** One offer, and whether it can still be taken. */
  offer(id: number): Promise<BoardEntry & { open: boolean }>;
  /** Puts an offer up. The token is the only way to read its answers and to take it down. */
  put(offer: string): Promise<{ id: number; token: string }>;
  /** Hands a taker's answer to the maker. */
  answer(id: number, terms: string): Promise<void>;
  /** The answers to an offer of ours, oldest first. */
  answers(id: number, token: string): Promise<{ open: boolean; items: string[] }>;
  takeDown(id: number, token: string): Promise<void>;
  /** The board's page on the explorer. */
  pageUrl: string;
}

const unreadable = () => new HttpError('The board answered with something the wallet cannot read.', 502);
const whole = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw unreadable();
  return n;
};
const wire = (v: unknown, tag: 'o' | 't'): string => {
  if (typeof v !== 'string' || v.length > 4_000 || v[0] !== tag || !/^[A-Za-z0-9_-]+$/.test(v)) throw unreadable();
  return v;
};
const list = (v: unknown): unknown[] => {
  if (!Array.isArray(v)) throw unreadable();
  return v;
};

interface ApiOffer {
  id: number;
  offer: string;
  answers?: number;
  open?: boolean;
}
const entry = (o: ApiOffer): BoardEntry => ({ id: whole(o.id), text: wire(o.offer, 'o'), answers: whole(o.answers ?? 0) });

export function ordpoolBoard(baseUrl: string): BoardApi {
  const base = trimSlash(baseUrl);
  const api = (path: string) => `${base}/api/v1/swap/offers${path}`;
  // Sent once. What to do when the answer gets lost is decided by whoever asked.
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
    async browse({ give, want, sort = 'rate', page = 0, limit = 24 }) {
      const q = new URLSearchParams({ sort, page: String(page), limit: String(limit), ...(give ? { give } : {}), ...(want ? { want } : {}) });
      const r = await getJson<{ total: number; items: ApiOffer[] }>(api(`?${q}`), { retry: 1 });
      return { total: whole(r.total), items: list(r.items).map((o) => entry(o as ApiOffer)) };
    },
    async offer(id) {
      const o = await getJson<ApiOffer>(api(`/${id}`), { retry: 1 });
      return { ...entry(o), open: o.open === true };
    },
    async put(offer) {
      const r = await send<{ id: number; manageToken: string }>('', { offer });
      if (typeof r.manageToken !== 'string' || !r.manageToken || r.manageToken.length > 200) throw unreadable();
      return { id: whole(r.id), token: r.manageToken };
    },
    async answer(id, terms) {
      await send(`/${id}/answers`, { answer: terms });
    },
    async answers(id, token) {
      const r = await send<{ open: boolean; items: { answer: string }[] }>(`/${id}/answers/read`, { token });
      return { open: r.open === true, items: list(r.items).map((a) => wire((a as { answer?: unknown })?.answer, 't')) };
    },
    async takeDown(id, token) {
      await send(`/${id}/close`, { token });
    },
    pageUrl: `${base}/swap`,
  };
}
