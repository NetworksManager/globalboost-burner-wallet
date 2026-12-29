/** fetch with a timeout and readable errors. No cookies, no referrer, and nothing at all in local mode. */
import { gatedFetch, isLocal, LOCAL_MESSAGE } from './gate';

export class HttpError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

interface Opts {
  timeout?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: string;
  /** How many more times to ask when the server is busy. For reads only: a broadcast is never repeated. */
  retry?: number;
  /** A stand-in for fetch, for tests. */
  fetchImpl?: typeof fetch;
}

/**
 * Answers that a second try often turns into a good one. 406 is here because
 * ordinals.com is several servers behind one name, and some of them refuse
 * what the others answer.
 */
const BUSY = new Set([406, 408, 425, 429, 502, 503, 504]);
const rest = (n: number) => new Promise((r) => setTimeout(r, 400 * 3 ** n + Math.random() * 200));

async function request(url: string, opts: Opts = {}): Promise<Response> {
  for (let n = 0; ; n++) {
    const last = isLocal() || n >= (opts.retry ?? 0);
    try {
      const res = await once(url, opts);
      if (last || !BUSY.has(res.status)) return res;
    } catch (e) {
      // A busy server that forgets its CORS headers looks like no server at all from a web page.
      if (last) throw e;
    }
    await rest(n);
  }
}

async function once(url: string, opts: Opts): Promise<Response> {
  // Status 0, like any other time nothing answers: what can wait for a connection waits.
  if (isLocal()) throw new HttpError(LOCAL_MESSAGE, 0);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout ?? 15_000);
  try {
    return await (opts.fetchImpl ?? gatedFetch)(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
      signal: ctrl.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    });
  } catch (e) {
    const name = (e as Error).name;
    throw new HttpError(name === 'AbortError' ? 'The server took too long to answer.' : 'Could not reach the server. Check your connection.', 0);
  } finally {
    clearTimeout(timer);
  }
}

const words = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/^\[Request ID: [^\]]*\]\s*/, '').slice(0, 300) : null);

/** Why a server said no, in its own words: the text field of whichever JSON shape it uses, or a short plain-text body. */
export function reasonIn(body: string): string | null {
  try {
    const j = JSON.parse(body) as { error?: unknown; Error?: unknown; message?: unknown } | null;
    const e = j?.error as { message?: unknown; data?: unknown } | null | undefined;
    return words(e && typeof e === 'object' ? e.message : null) ?? words(j?.message) ?? words(j?.error) ?? words(j?.Error);
  } catch {
    // A web page (a block page, a gateway error) explains nothing to the person reading.
    return body.length < 300 && !/^\s*</.test(body) ? words(body) : null;
  }
}

async function fail(res: Response): Promise<never> {
  const why = reasonIn(await res.text().catch(() => ''));
  throw new HttpError(why ?? (res.status === 429 ? 'The server is busy. Try again in a moment.' : `Server error ${res.status}`), res.status);
}

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) await fail(res);
  try {
    return (await res.json()) as T;
  } catch {
    throw new HttpError('The server answered with something the wallet cannot read.', 502);
  }
}

export async function getJson<T>(url: string, opts: Opts = {}): Promise<T> {
  return readJson<T>(await request(url, { ...opts, headers: { Accept: 'application/json', ...opts.headers } }));
}

/** Asks a question that is sent as a POST (JSON-RPC, GraphQL). A read like any other: it can be repeated. */
export async function askJson<T>(url: string, body: unknown, opts: Opts = {}): Promise<T> {
  return readJson<T>(await request(url, { ...opts, method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...opts.headers } }));
}

export async function getText(url: string, opts: Opts = {}): Promise<string> {
  const res = await request(url, opts);
  if (!res.ok) await fail(res);
  return res.text();
}

export async function post(url: string, body: string, contentType: string): Promise<string> {
  // A picture on its way to the chain is up to 760 kB of text. On a crowded network that takes its time.
  const res = await request(url, { method: 'POST', body, headers: { 'Content-Type': contentType }, timeout: 30_000 + body.length / 8 });
  if (!res.ok) await fail(res);
  return res.text();
}

/** Runs `fn` over items with at most `limit` requests in flight. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export const trimSlash = (u: string) => u.replace(/\/+$/, '');
