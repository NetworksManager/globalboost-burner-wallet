/**
 * The demo's market: made-up sellers and buyers, real offers, real signatures.
 * It does what the explorer does (keep signed offers, build the transaction
 * that completes one) against the demo's own ledger, so the whole path of a
 * sale can be walked without a network. Nothing here is on a chain.
 */
import * as btc from '@scure/btc-signer';
import { base64, hex } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { text } from '../core/crypto';
import { addressesFor, publicKey } from '../core/keys';
import { purchaseFee } from '../core/market/coins';
import { draftOffer, outpoint, readOffer, scriptOf, signOffer } from '../core/market/offer';
import { checkPurchase, signPurchase } from '../core/market/purchase';
import type { KeyPair, Utxo } from '../core/tx';
import { DEMO_ART, demoCoins, demoGrant, demoHolder, demoMint, demoProvider } from './demo';
import { HttpError } from './http';
import type { ListingStatus, MarketApi, MarketItem, MarketListing } from './market';
import type { InscriptionCard } from './types';

const COIN = 100_000_000;
/** What each made-up seller asks, in BSTY, by the number of the artwork. */
const PRICES: Record<number, number> = { 3: 12, 11: 48.5, 33: 150, 64: 25, 77: 77, 90: 9.9 };
/** A made-up collector takes offers up to this price, after this long. */
const BUYS_UP_TO = 200 * COIN;
export const DEMO_BUYER_MS = 40_000;

const person = (seed: string): KeyPair => {
  const priv = sha256(text.enc('gbb-demo-market:' + seed));
  return { priv, pub: publicKey(priv) };
};
const wait = (ms = 260) => new Promise((r) => setTimeout(r, ms + Math.random() * 200));

interface Entry extends MarketListing {
  token: string;
}
let board: Entry[] = [];
let nextId = 1;

export function resetDemoMarket(): void {
  board = [];
  nextId = 1;
}

function seed(): void {
  if (board.length) return;
  for (const [n] of DEMO_ART) {
    const seller = person('seller-' + n);
    const { coin, card } = demoMint(addressesFor(seller.pub, 'bsty').tr, n);
    add(signOffer(seller, draftOffer(seller.pub, coin, Math.round(PRICES[n] * COIN), coin.address)), coin, card, Math.floor(Date.now() / 1000) - n * 5400);
  }
}

function add(psbt: string, coin: Utxo, card: InscriptionCard, createdAt = Math.floor(Date.now() / 1000)): Entry {
  const offer = readOffer(psbt, coin);
  const entry: Entry = {
    id: nextId++, status: 'active', price: offer.price, payout: offer.payout, coin: { txid: coin.txid, vout: coin.vout, value: coin.value, address: coin.address },
    createdAt, pending: false, closedTxid: null, card, psbt, verified: true, onCoin: [card], token: hex.encode(sha256(text.enc(`token-${nextId}-${psbt}`))).slice(0, 48),
  };
  board.push(entry);
  return entry;
}

const there = (l: Entry) => demoCoins(l.coin.address).some((u) => outpoint(u) === outpoint(l.coin));
/** Follows the ledger the way the explorer does after every block. */
function follow(l: Entry): Entry {
  if ((l.status === 'active' || l.status === 'delisted') && !l.closedTxid && !there(l)) {
    const h = demoCoins(l.payout).find((u) => u.value === l.price && u.txid !== l.coin.txid);
    l.pending = !!h && !h.confirmed;
    if (!h) l.status = 'moved';
    else if (h.confirmed) {
      l.status = 'sold';
      l.closedTxid = h.txid;
    }
  }
  return l;
}
const view = ({ token: _t, ...l }: Entry): MarketListing => l;
const find = (id: number): Entry => {
  const l = board.find((x) => x.id === id);
  if (!l) throw new HttpError('Listing not found', 404);
  return follow(l);
};

/** Builds the purchase the way ordpool-globalboost's backend/src/lib/market.ts does. */
function build(l: Entry, p: { payFrom: string; receive: string; feeRate: number }): string {
  const offer = readOffer(l.psbt, l.coin);
  const usable = demoCoins(p.payFrom).filter((u) => u.confirmed && !u.inscriptions.length && u.value >= 546).sort((a, b) => a.value - b.value);
  if (usable.length < 3) throw new HttpError('The paying address needs three separate coins (unspent outputs) without inscriptions.', 400);
  const pads = usable.slice(0, 2);
  const payments: Utxo[] = [];
  let paid = 0;
  let fee = 0;
  for (const u of usable.slice(2).reverse()) {
    payments.push(u);
    paid += u.value;
    fee = purchaseFee(payments.length, p.feeRate);
    if (paid >= offer.price + fee) break;
  }
  if (paid < offer.price + fee) throw new HttpError('Not enough to pay the price and the fee.', 400);
  const tx = new btc.Transaction({ version: 2, lockTime: 0 });
  const coin = (u: Utxo) => tx.addInput({ txid: u.txid, index: u.vout, sequence: 0xffffffff, witnessUtxo: { script: scriptOf(u.address), amount: BigInt(u.value) } }, true);
  pads.forEach(coin);
  tx.addInput({ txid: l.coin.txid, index: l.coin.vout, sequence: offer.sequence, witnessUtxo: { script: scriptOf(l.coin.address), amount: BigInt(l.coin.value) }, finalScriptWitness: [offer.signature] }, true);
  payments.forEach(coin);
  const change = paid - offer.price - fee;
  tx.addOutput({ script: scriptOf(p.payFrom), amount: BigInt(pads[0].value + pads[1].value) }, true);
  tx.addOutput({ script: scriptOf(p.receive), amount: BigInt(l.coin.value) }, true);
  tx.addOutput({ script: scriptOf(offer.payout), amount: BigInt(offer.price) }, true);
  if (change >= 546) tx.addOutput({ script: scriptOf(p.payFrom), amount: BigInt(change) }, true);
  return base64.encode(tx.toPSBT());
}

/** A made-up collector completes the owner's offer: same checks, same signatures, made-up coins. */
async function collect(l: Entry): Promise<void> {
  if (follow(l).status !== 'active' || l.price > BUYS_UP_TO) return;
  const buyer = person('collector');
  const address = addressesFor(buyer.pub, 'bsty').tr;
  demoGrant('bsty', address, 10_000);
  demoGrant('bsty', address, 10_000);
  demoGrant('bsty', address, l.price + 5 * COIN);
  const want = { psbt: l.psbt, coin: l.coin, inscriptions: l.onCoin.map((c) => c.id), price: l.price, payFrom: address, receive: address, feeRate: 1 };
  const plan = signPurchase(buyer, checkPurchase(build(l, want), demoCoins(address), want));
  await demoProvider('bsty').broadcast(plan.hex);
}

export function demoMarket(): MarketApi {
  return {
    server: 'demo',
    async browse({ q, sort = 'newest' }) {
      await wait();
      seed();
      const term = q?.trim().toLowerCase();
      const items = board.filter((l) => follow(l).status === 'active' && !l.pending && (!term || l.card?.title?.toLowerCase().includes(term)));
      const order: Record<string, (a: Entry, b: Entry) => number> = {
        newest: (a, b) => b.createdAt - a.createdAt, price_asc: (a, b) => a.price - b.price, price_desc: (a, b) => b.price - a.price, number: (a, b) => (a.card?.number ?? 0) - (b.card?.number ?? 0),
      };
      return { total: items.length, floor: items.length ? Math.min(...items.map((l) => l.price)) : null, items: [...items].sort(order[sort]).map(view) };
    },
    async listing(id) {
      await wait();
      seed();
      return view(find(id));
    },
    async ofInscription(id): Promise<MarketItem | null> {
      await wait();
      const l = board.find((x) => x.card?.id === id && follow(x).status === 'active');
      return l ? view(l) : null;
    },
    async list(inscription, psbt) {
      await wait();
      seed();
      const held = demoHolder(inscription);
      if (!held) throw new HttpError('Inscription not found', 404);
      const [card] = (await demoProvider('bsty').getInscriptions([{ address: held.coin.address, type: 'tr' }])).filter((c) => c.id === inscription);
      for (const l of board) if (outpoint(l.coin) === outpoint(held.coin) && l.status === 'active') l.status = 'delisted';
      const l = add(psbt, held.coin, card);
      setTimeout(() => void collect(l).catch(() => undefined), DEMO_BUYER_MS);
      return { id: l.id, token: l.token };
    },
    async hide(id, token): Promise<ListingStatus> {
      await wait();
      const l = find(id);
      if (l.token !== token.trim()) throw new HttpError('That is not the manage code of this listing', 403);
      if (l.status === 'active') l.status = 'delisted';
      return l.status;
    },
    async purchase(id, p) {
      await wait();
      const l = find(id);
      if (l.status !== 'active' || l.pending) throw new HttpError(`This listing is ${l.pending ? 'being bought' : l.status}`, 409);
      return build(l, p);
    },
    broadcast: (raw) => demoProvider('bsty').broadcast(raw),
    pageUrl: (id) => `#demo-listing-${id}`,
  };
}
