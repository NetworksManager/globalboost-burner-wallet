/** fetch with a timeout and readable errors. No cookies, no referrer. */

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
}

async function request(url: string, opts: Opts = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout ?? 15_000);
  try {
    return await fetch(url, {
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

async function fail(res: Response): Promise<never> {
  let message = `Server error ${res.status}`;
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body) as { error?: string; message?: string };
      message = j.error ?? j.message ?? message;
    } catch {
      if (body && body.length < 300) message = body;
    }
  } catch {
    /* keep the default */
  }
  throw new HttpError(message, res.status);
}

export async function getJson<T>(url: string, opts: Opts = {}): Promise<T> {
  const res = await request(url, { ...opts, headers: { Accept: 'application/json', ...opts.headers } });
  if (!res.ok) await fail(res);
  return (await res.json()) as T;
}

export async function getText(url: string, opts: Opts = {}): Promise<string> {
  const res = await request(url, opts);
  if (!res.ok) await fail(res);
  return res.text();
}

export async function post(url: string, body: string, contentType: string): Promise<string> {
  const res = await request(url, { method: 'POST', body, headers: { 'Content-Type': contentType }, timeout: 30_000 });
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
