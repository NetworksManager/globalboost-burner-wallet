/**
 * The demo's swap board: made-up people with offers of their own, and somebody
 * who takes yours after a moment. The offers and answers are real ones, made
 * with the same functions. Nothing here is on a chain or on a server.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { text } from '../core/crypto';
import { publicKey } from '../core/keys';
import { acceptOffer, decodeOffer, encodeOffer, encodeTerms, hashOfSecret } from '../core/swap/terms';
import type { BoardApi, BoardNet } from './board';
import { HttpError } from './http';

const COIN = 100_000_000;
const now = () => Math.floor(Date.now() / 1000);
const seedOf = (what: string) => sha256(text.enc('gbb-demo-board:' + what));
const wait = (ms = 220) => new Promise((r) => setTimeout(r, ms));
/** How long it takes until somebody in the demo takes an offer. */
export const DEMO_TAKER_MS = 9_000;

/** What made-up people give and want, in whole coins, and whether coins are set aside for it. */
const PEOPLE: [BoardNet, number, BoardNet, number, boolean, number][] = [
  ['ltc', 0.4, 'bsty', 120, true, 51],
  ['bsty', 300, 'ltc', 1.1, true, 30],
  ['doge', 180, 'bsty', 95, true, 20],
  ['btc', 0.0004, 'bsty', 150, false, 9],
  ['bsty', 1000, 'doge', 1900, false, 70],
];

interface Entry {
  id: number;
  text: string;
  token: string;
  at: number;
  open: boolean;
  /** Put up by the person using the demo. */
  yours: boolean;
  took?: string;
}
let board: Entry[] = [];
const secrets = new Map<string, Uint8Array>();

/** The secret of an offer the demo made up, so its maker can collect. Undefined for every other offer. */
export const demoSecretOf = (hash: string): Uint8Array | undefined => secrets.get(hash);

export function resetDemoBoard(): void {
  board = [];
  secrets.clear();
}

function seed(): void {
  if (board.length) return;
  PEOPLE.forEach(([give, g, want, w, aside, hours], n) => {
    const secret = seedOf(`secret ${n} ${now()}`);
    const hash = hashOfSecret(secret);
    const pub = hex.encode(publicKey(seedOf('person ' + n)));
    const amount = Math.round(g * COIN);
    secrets.set(hash, secret);
    add(encodeOffer({
      v: 1, hash, give: { kind: 'coin', net: give, amount: BigInt(amount) }, want: { kind: 'coin', net: want, amount: BigInt(Math.round(w * COIN)) },
      maker: { give: pub, want: pub }, contracts: {}, takerWindow: 12 * 3600, gap: 12 * 3600, expires: now() + hours * 3600,
      ...(aside ? { setAside: { txid: hex.encode(seedOf(`coin ${n}`)), vout: 0, value: amount + 5000 } } : {}),
    }), false);
  });
}

function add(offer: string, yours: boolean): Entry {
  const e: Entry = { id: board.length + 1, text: offer, token: hex.encode(seedOf(`token ${board.length} ${Math.random()}`)).slice(0, 48), at: Date.now(), open: true, yours };
  board.push(e);
  return e;
}

const find = (id: number): Entry => {
  const e = board.find((x) => x.id === id);
  if (!e) throw new HttpError('Offer not found', 404);
  return e;
};
const mine = (id: number, token: string): Entry => {
  const e = find(id);
  if (e.token !== token) throw new HttpError('That is not the manage code of this offer', 403);
  return e;
};

export function demoBoard(): BoardApi {
  return {
    server: 'demo',
    async browse({ give, want }) {
      await wait();
      seed();
      const items = board.filter((e) => e.open).filter((e) => {
        const o = decodeOffer(e.text, 0);
        return (!give || o.give.net === give) && (!want || o.want.net === want);
      });
      return { total: items.length, items: items.map((e) => ({ id: e.id, text: e.text, answers: e.took ? 1 : 0 })) };
    },
    async offer(id) {
      await wait();
      const e = find(id);
      return { id, text: e.text, answers: e.took ? 1 : 0, open: e.open };
    },
    async put(offer) {
      await wait(500);
      seed();
      const e = add(offer, true);
      return { id: e.id, token: e.token };
    },
    async answer(id, terms) {
      await wait();
      const e = find(id);
      e.took = terms;
      e.open = false;
    },
    async answers(id, token) {
      await wait();
      const e = mine(id, token);
      if (!e.took && e.open && Date.now() - e.at > DEMO_TAKER_MS) {
        const pub = hex.encode(publicKey(seedOf('a taker for ' + id)));
        e.took = encodeTerms(acceptOffer(decodeOffer(e.text, now()), { give: pub, want: pub }, now()));
      }
      return { open: e.open, items: e.took ? [e.took] : [] };
    },
    async takeDown(id, token) {
      await wait();
      mine(id, token).open = false;
    },
    pageUrl: '',
  };
}
