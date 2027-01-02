/**
 * The swap board of Ordpool GlobalBoost, for tests: the routes, limits and
 * answers of its backend/src/api/routes/swap.ts, and the checks of its
 * backend/src/lib/swapboard.ts, without the database. Written from that code
 * (ordpool-globalboost 1.3.0) and sharing nothing with the wallet, so an offer
 * the board would refuse is refused here too. The wallet was also run against
 * the real backend; see docs/UNIVERSAL.md, section 8.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { base64urlnopad, hex, utf8 } from '@scure/base';

type Raw = Record<string, unknown>;
interface Row {
  id: number;
  payload: string;
  raw: Raw;
  token: string;
  status: 'open' | 'closed';
  answers: string[];
}
export class Says extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const bad = (m: string): never => {
  throw new Says(400, m);
};

const NETS = ['bsty', 'btc', 'ltc', 'doge'];
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Raw).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const keyOk = (v: unknown) => {
  try {
    secp256k1.Point.fromBytes(hex.decode(String(v)));
    return /^0[23][0-9a-f]{64}$/.test(String(v));
  } catch {
    return false;
  }
};

export class SwapBoard {
  rows: Row[] = [];
  /** Answers every request with this, when set: a server in trouble. */
  fails: { status: number; body: string } | null = null;
  maxOpen = 500;
  constructor(private clock: () => number) {}

  private read(input: unknown, tag: 'o' | 't'): { payload: string; raw: Raw } {
    const text = new RegExp(`swap/${tag}/(${tag}[A-Za-z0-9_-]+)`).exec(String(input).trim())?.[1] ?? String(input).trim();
    if (text.length > 4000 || !/^[ot][A-Za-z0-9_-]+$/.test(text) || text[0] !== tag) bad('That is not a swap offer.');
    // Big numbers stay as they are written here: {"$n": "..."}.
    return { payload: text, raw: JSON.parse(utf8.encode(base64urlnopad.decode(text.slice(1)))) as Raw };
  }
  private coin(v: unknown): { net: string; amount: number } {
    const c = v as { kind?: string; net: string; amount?: { $n: string } };
    if (c?.kind !== 'coin' || !NETS.includes(c.net)) bad('The board lists coin for coin swaps between GlobalBoost and Bitcoin, Litecoin or Dogecoin.');
    return { net: c.net, amount: Number(c.amount!.$n) };
  }

  private json(r: Row) {
    return { id: r.id, status: r.status, hash: r.raw.hash, give: this.coin(r.raw.give), want: this.coin(r.raw.want), expires: r.raw.expires, answers: r.answers.length, offer: r.payload };
  }
  private open = (r: Row) => r.status === 'open' && Number(r.raw.expires) > this.clock();

  private put(body: Raw) {
    const { payload, raw } = this.read(body.offer, 'o');
    if (raw.v !== 1 || !/^[0-9a-f]{64}$/.test(String(raw.hash))) bad('The offer has no valid hash.');
    const [give, want] = [this.coin(raw.give), this.coin(raw.want)];
    if ((give.net === 'bsty') === (want.net === 'bsty')) bad('The board is for getting or selling BSTY: exactly one side of the offer has to be GlobalBoost.');
    const maker = raw.maker as Raw;
    if (!keyOk(maker?.give) || !keyOk(maker?.want)) bad("The maker's keys are not valid.");
    const [w, g] = [Number(raw.takerWindow), Number(raw.gap)];
    if (w < 4 * 3600 || g < 6 * 3600 || w + g > 7 * 86400) bad('The refund times of the offer are not safe.');
    if (!(Number(raw.expires) > this.clock())) bad('This offer has expired. Make a new one in GlobalBoost Burner.');
    if (this.rows.filter(this.open).length >= this.maxOpen) throw new Says(503, 'The board is full right now. Try again later, or send your offer to somebody directly.');
    if (this.rows.some((r) => r.raw.hash === raw.hash)) throw new Says(409, 'This offer is on the board already, or was before. To list again, make a new offer in GlobalBoost Burner.');
    const row: Row = { id: this.rows.length + 1, payload, raw, token: (this.rows.length + 1).toString(16).padStart(48, 'f'), status: 'open', answers: [] };
    this.rows.push(row);
    return { ...this.json(row), rate: want.amount / give.amount, manageToken: row.token };
  }

  private answer(r: Row, body: Raw) {
    if (!this.open(r)) throw new Says(409, 'This offer is no longer open');
    const { payload, raw } = this.read(body.answer, 't');
    const { taker, takerRefund, makerRefund, ...rest } = raw;
    const { expires: _e, ...terms } = r.raw;
    if (canonical(rest) !== canonical(terms)) bad('This answer belongs to another offer, or changes something in this one.');
    const t = taker as Raw;
    const maker = r.raw.maker as Raw;
    if (!keyOk(t?.give) || !keyOk(t?.want)) bad("The taker's keys are not valid.");
    if (Number(makerRefund) - Number(takerRefund) !== r.raw.gap || Number(takerRefund) > this.clock() + Number(r.raw.takerWindow) + 900) bad('The refund times of the answer do not match the offer.');
    if (this.clock() + 3 * 3600 >= Number(takerRefund)) bad('This answer is too old to start the swap. Take the offer again in GlobalBoost Burner.');
    if (t.give === maker.give || t.want === maker.want) bad('Both sides of this answer are the same wallet.');
    if (r.answers.length >= 20) throw new Says(409, 'This offer has enough answers already. Its maker decides which one to take.');
    if (!r.answers.includes(payload)) r.answers.push(payload);
    return { id: r.id, received: true };
  }

  /** Answers one request below /api/v1/swap/offers, as [status, body]. */
  handle(method: string, url: string, sent?: string): [number, unknown] {
    if (this.fails) return [this.fails.status, this.fails.body];
    const [path, query] = url.split('?');
    const body = sent ? (JSON.parse(sent) as Raw) : {};
    try {
      const m = /^\/api\/v1\/swap\/offers(?:\/(\d+)(\/answers\/read|\/answers|\/close)?)?$/.exec(path);
      if (!m) throw new Says(404, `No route for ${method} ${url}`);
      if (!m[1]) {
        if (method === 'POST') return [200, this.put(body)];
        const q = new URLSearchParams(query);
        const hit = this.rows.filter(this.open).filter((r) => (!q.get('give') || this.coin(r.raw.give).net === q.get('give')) && (!q.get('want') || this.coin(r.raw.want).net === q.get('want'))).reverse();
        const [limit, page] = [Math.min(100, Number(q.get('limit') ?? 24)), Number(q.get('page') ?? 0)];
        return [200, { total: hit.length, page, limit, items: hit.slice(page * limit, (page + 1) * limit).map((r) => this.json(r)) }];
      }
      const r = this.rows.find((x) => x.id === Number(m[1]));
      if (!r) throw new Says(404, 'Offer not found');
      if (!m[2]) return [200, { ...this.json(r), open: this.open(r) }];
      if (m[2] === '/answers') return [200, this.answer(r, body)];
      if (body.token !== r.token) throw new Says(403, 'That is not the manage code of this offer');
      if (m[2] === '/close') return ((r.status = 'closed'), [200, { id: r.id, status: 'closed' }]);
      return [200, { ...this.json(r), open: this.open(r), items: r.answers.map((a, i) => ({ id: i + 1, answer: a, createdAt: '2027-01-01T00:00:00Z', takerRefund: 0, usable: true })) }];
    } catch (e) {
      if (e instanceof Says) return [e.status, { error: e.message }];
      throw e;
    }
  }
}
