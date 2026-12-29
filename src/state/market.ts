/**
 * The market, as this wallet takes part in it: putting an inscription up for
 * sale, taking it down, buying one, and noticing when an offer was taken.
 *
 * Nothing here talks to the market on its own. The person opens it for the
 * visit (`marketOpen`), or holds a button that says the next step goes online.
 * Whether an offer of ours was taken is read from the chain, not asked of the
 * market: that also works for an offer somebody kept a copy of.
 */
import { marketFor, providerFor } from '../chain';
import { HttpError } from '../chain/http';
import type { MarketListing } from '../chain/market';
import type { InscriptionCard } from '../chain/types';
import { withTicker } from '../core/format';
import { addressesFor, hexToBytes } from '../core/keys';
import { buildSpareCoins, readyToBuy, type Readiness } from '../core/market/coins';
import { draftOffer, outpoint, readOffer, signOffer, type OfferDraft } from '../core/market/offer';
import { checkPurchase, signPurchase } from '../core/market/purchase';
import { TxError, type TxPlan, type Utxo } from '../core/tx';
import { haptic } from '../ui/haptics';
import { ensureFresh, feeRateFor, planInscriptionSend, refresh, requireActive, sendPlan, withKey } from './actions';
import { chainData, flushSave, getState, isOpenOffer, logEvent, quiet, reachable, setState, subscribe, toast, type OwnListing } from './store';

const nowS = () => Math.floor(Date.now() / 1000);
const patch = (id: number, server: string, p: Partial<OwnListing>) => setState((s) => ({ listings: s.listings.map((l) => (l.id === id && l.server === server ? { ...l, ...p } : l)) }));
const coins = (accountId: string): Utxo[] => chainData(getState(), accountId, 'bsty').utxos;
const coinOf = (accountId: string, inscription: string) => coins(accountId).find((u) => u.inscriptions.some((i) => i.id === inscription));

/** Every offer of a burner that somebody could still take. */
export const openOffers = (accountId = getState().activeId): OwnListing[] => getState().listings.filter((l) => isOpenOffer(getState(), l, accountId));

/** The market may have done what it was asked, but its answer did not arrive. */
const unclear = (e: unknown) => !(e instanceof HttpError) || e.status === 0 || e.status === 408 || (e.status >= 500 && e.status !== 501);

export function openMarket(): void {
  setState({ marketOpen: true });
}

/** The market's answers in words a person can act on. */
export function marketProblem(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 501) return 'This Ordpool server has its market switched off.';
    if (e.status === 404 && /route/i.test(e.message)) return 'This Ordpool server has no market yet.';
    if (e.status === 429) return 'The market is busy. Wait a minute and try again.';
  }
  return (e as Error).message || 'The market did not answer.';
}
const explain = (e: unknown): never => {
  throw e instanceof TxError ? e : new Error(marketProblem(e));
};

/* ---------------- selling ---------------- */

/**
 * Works out an offer from what this burner holds. Runs offline: nothing is asked and nothing is signed.
 * `later`: for something made here a moment ago. The market only takes it once it is in a block (see mint.ts).
 */
export function planOffer(inscription: string, price: number, payout: string, later = false): OfferDraft {
  const account = requireActive();
  const coin = coinOf(account.id, inscription);
  const draft = draftOffer(hexToBytes(account.pub), coin && later ? { ...coin, confirmed: true } : coin, price, payout);
  // A signed offer holds until its coin moves. A second, dearer one would not replace it: buyers would use the cheap copy.
  const cheaper = openOffers(account.id).filter((l) => outpoint(l) === outpoint(draft.coin) && l.price < price).sort((a, b) => a.price - b.price)[0];
  if (cheaper) throw new CheaperOffer(cheaper);
  return draft;
}

/** Raising a price takes a move first. */
export class CheaperOffer extends Error {
  constructor(public earlier: OwnListing) {
    super(`You already signed an offer for this at ${withTicker(earlier.price, 'bsty')}. It stays good for anybody who kept a copy, so a higher price only counts after the inscription has moved to a new coin.`);
  }
}

/** Signs an offer exactly as reviewed and puts it on the board. */
export async function listOffer(draft: OfferDraft, card: Pick<InscriptionCard, 'id' | 'title' | 'number'>): Promise<OwnListing> {
  const account = requireActive();
  if (getState().settings.localOnly) throw new Error('Local mode is on. Turn it off to put this on the market.');
  // Without a connection nothing is signed: an offer that may or may not have left is worse than none.
  if (!reachable()) throw new Error('There is no connection right now. Nothing was signed.');
  // The coin must still be there, and still be the one that was shown.
  await ensureFresh(account.id, 'bsty', 20_000);
  const coin = coinOf(account.id, card.id);
  if (!coin || outpoint(coin) !== outpoint(draft.coin)) throw new TxError('The inscription has moved in the meantime. Start again.');
  const psbt = await withKey(account.id, (key) => signOffer(key, draft));
  const market = marketFor();
  let lost: unknown = null;
  const made = await market.list(card.id, psbt).catch(async (e) => {
    if (!unclear(e)) return explain(e);
    // It may be on the board all the same. Look before saying anything.
    const l = await market.ofInscription(card.id).catch(() => null);
    if (l && l.price === draft.price && outpoint(l.coin) === outpoint(draft.coin)) return { id: l.id, token: '' };
    lost = e;
    return { id: -Date.now(), token: '' };
  });
  const listing: OwnListing = {
    id: made.id, server: market.server, accountId: account.id, inscriptionId: card.id, title: card.title ?? `GlobalBoost Ordinal #${card.number ?? ''}`,
    txid: draft.coin.txid, vout: draft.coin.vout, postage: draft.coin.value, price: draft.price, payout: draft.payout, payoutMine: draft.payoutMine,
    token: made.token, createdAt: nowS(), state: lost ? 'hidden' : 'active', ...(lost ? { unsure: true } : {}),
  };
  // Earlier offers for the same coin asked as much or more (planOffer sees to that), so nobody would take them now.
  setState((s) => ({ listings: [listing, ...s.listings.filter((l) => outpoint(l) !== outpoint(listing))] }));
  if (lost) {
    flushSave();
    throw new Error('The market did not answer, so it may or may not be listed. Your signed offer has left this device: look under Your offers, where you can check again or cancel it for good.');
  }
  logEvent({ accountId: account.id, kind: 'listed', chain: 'bsty', amount: draft.price, text: `${listing.title} is for sale at ${withTicker(draft.price, 'bsty')}` });
  flushSave();
  void refresh(account.id, ['bsty'], { force: true });
  return listing;
}

/** Asks again about an offer whose listing was cut off. */
export async function checkUnsure(l: OwnListing): Promise<void> {
  const market = marketFor();
  const found = await market.ofInscription(l.inscriptionId).catch(explain);
  if (found && found.price === l.price && outpoint(found.coin) === outpoint(l)) {
    setState((s) => ({ listings: s.listings.map((x) => (x === l ? { ...l, id: found.id, state: 'active' as const, unsure: undefined } : x)) }));
    toast('It is on the market', 'success');
  } else {
    // It never arrived, so nobody has a copy.
    setState((s) => ({ listings: s.listings.filter((x) => x !== l) }));
    toast('It was not listed. You can try again.');
  }
  flushSave();
}

/** Takes a listing off the board. The signed offer stays good until the coin moves: see `planCancel`. */
export async function hideListing(l: OwnListing): Promise<void> {
  const market = marketFor();
  if (market.server !== l.server) throw new Error(`This was listed on ${l.server}. Set that Ordpool server in Settings to take it down.`);
  const status = await market.hide(l.id, l.token).catch(explain);
  patch(l.id, l.server, { state: status === 'delisted' || status === 'active' ? 'hidden' : status, buying: false });
  logEvent({ accountId: l.accountId, kind: 'delisted', chain: 'bsty', text: `${l.title} is off the market` });
  flushSave();
}

/** Cancels an offer for good: moves the inscription to a new coin of this burner, which makes every signed copy worthless. */
export function planCancel(inscription: string): Promise<TxPlan> {
  const account = requireActive();
  return planInscriptionSend('bsty', inscription, addressesFor(hexToBytes(account.pub), 'bsty').tr, feeRateFor('bsty', 'normal'));
}

/* ---------------- buying ---------------- */

/** A listing whose offer this wallet has checked itself. */
export interface CheckedListing extends MarketListing {
  /** Why it cannot be bought, or null when everything holds. */
  problem: string | null;
}

/** Loads a listing and checks the signed offer against everything the page says about it. */
export async function loadListing(id: number): Promise<CheckedListing> {
  const l = await marketFor().listing(id).catch(explain);
  return { ...l, problem: listingProblem(l) };
}

export function listingProblem(l: MarketListing): string | null {
  if (l.status !== 'active') return { sold: 'It has been sold.', moved: 'The owner has moved it, which cancels the offer.', delisted: 'The seller took it off the market.' }[l.status];
  if (l.pending) return 'Somebody is buying it right now.';
  try {
    const offer = readOffer(l.psbt, l.coin);
    if (offer.price !== l.price) return 'The seller signed for another price than the one shown here.';
    if (offer.payout !== l.payout) return 'The seller signed for another address than the one shown here.';
  } catch (e) {
    return (e as Error).message;
  }
  if (!l.card || !l.onCoin.some((c) => c.id === l.card!.id)) return 'The explorer cannot confirm that this inscription is on the coin for sale.';
  if (!l.verified) return 'The explorer itself no longer stands behind this offer.';
  return null;
}

/** Whether the active burner can pay for something right now. */
export function canPay(price: number, feeRate = feeRateFor('bsty', 'normal')): Readiness {
  return readyToBuy(coins(requireActive().id), price, feeRate);
}

/** The payment to oneself that makes the small coins a purchase needs. */
export async function planSpareCoins(): Promise<TxPlan> {
  const account = requireActive();
  await ensureFresh(account.id, 'bsty');
  return withKey(account.id, (key) => buildSpareCoins({ key, utxos: coins(account.id), feeRate: feeRateFor('bsty', 'normal'), getRawTx: providerFor('bsty').getRawTx }));
}

/** Asks the market for the transaction, checks every line of it and signs our side. Nothing is sent until `buy`. */
export async function planPurchase(l: CheckedListing, o: { payFrom: string; receive: string; feeRate: number }): Promise<TxPlan> {
  const account = requireActive();
  if (l.problem) throw new TxError(l.problem);
  await ensureFresh(account.id, 'bsty', 20_000);
  const want = { psbt: l.psbt, coin: l.coin, inscriptions: l.onCoin.map((c) => c.id), price: l.price, ...o, receive: o.receive.trim() };
  const proposal = await marketFor().purchase(l.id, { payFrom: want.payFrom, receive: want.receive, feeRate: want.feeRate }).catch(explain);
  const checked = checkPurchase(proposal, coins(account.id), want);
  return withKey(account.id, (key) => signPurchase(key, checked));
}

/** Broadcasts a purchase exactly as previewed. The inscription shows up in the gallery at once, marked as arriving. */
export async function buy(plan: TxPlan, l: CheckedListing): Promise<string> {
  const account = requireActive();
  const vout = 1;
  const to = plan.outputs[vout];
  const arriving: InscriptionCard[] = to.mine ? l.onCoin.map((c) => ({ ...c, address: to.address, outputValue: to.value, location: { txid: plan.txid, vout, offset: c.location?.offset ?? 0 } })) : [];
  const title = l.card?.title ?? `GlobalBoost Ordinal #${l.card?.number ?? ''}`;
  const broadcast = (hex: string) =>
    marketFor()
      .broadcast(hex)
      .catch(async (e) => {
        // The answer got lost, not necessarily the purchase. Look before calling it a failure.
        if (unclear(e) && (await providerFor('bsty').getTx(plan.txid).then((t) => t.outputs.length > 0, () => false))) return plan.txid;
        throw e;
      });
  try {
    return await sendPlan(plan, { accountId: account.id, label: `Bought ${title}`, kind: 'bought', broadcast, arriving });
  } catch (e) {
    // The node's own words for "somebody else was first".
    if (/missing|spent|conflict|inputs/i.test((e as Error).message)) throw new Error('Somebody else was faster and bought it first. Your coins are untouched.');
    throw new Error(marketProblem(e));
  }
}

/* ---------------- following our own offers ---------------- */

let following = false;

/**
 * Looks after offers that are still open. While the coin sits in the burner and
 * nothing unknown is moving, nobody is asked anything. Otherwise the chain says
 * which transaction spent the coin: one that pays what the offer asks, where it
 * asks for it, is a sale. Anything else ended the offer some other way.
 */
export async function followListings(): Promise<void> {
  const s = getState();
  if (following || quiet() || s.phase !== 'ready' || !s.online) return;
  following = true;
  try {
    for (const l of s.listings) {
      if (!isOpenOffer(s, l, l.accountId)) continue;
      const d = chainData(getState(), l.accountId, 'bsty');
      if (d.updatedAt === 0 || d.error) continue;
      const here = d.utxos.some((u) => outpoint(u) === outpoint(l));
      const ours = getState().pending.find((p) => p.accountId === l.accountId && p.spent.includes(outpoint(l)));
      if (ours) {
        patch(l.id, l.server, { state: 'moved', closedTxid: ours.txid, buying: false });
        continue;
      }
      const stirring = d.history.some((h) => !h.confirmed && !getState().pending.some((p) => p.txid === h.txid));
      if (here && !stirring && !l.buying) continue;
      const provider = providerFor('bsty');
      const by = await provider.getOutspend(l.txid, l.vout).catch(() => undefined);
      if (by === undefined) continue; // no answer is not an answer
      if (by === null) {
        if (l.buying) patch(l.id, l.server, { buying: false });
        continue;
      }
      const tx = await provider.getTx(by).catch(() => null);
      if (!tx) continue;
      if (!tx.outputs.some((o) => o.address === l.payout && o.value === l.price)) patch(l.id, l.server, { state: 'moved', buying: false, closedTxid: by });
      else if (tx.confirmed) sold(l, by);
      else if (!l.buying) {
        patch(l.id, l.server, { buying: true });
        toast(`Somebody is buying ${l.title}`, 'success');
        haptic('tap');
      }
    }
  } finally {
    following = false;
  }
}

function sold(l: OwnListing, txid: string): void {
  patch(l.id, l.server, { state: 'sold', buying: false, closedTxid: txid });
  logEvent({ accountId: l.accountId, kind: 'sold', chain: 'bsty', txid, amount: l.price, text: `Sold ${l.title}` });
  toast(getState().settings.privacy ? `Sold ${l.title}` : `Sold ${l.title} for ${withTicker(l.price, 'bsty')}`, 'success');
  haptic('success');
  flushSave();
  void refresh(l.accountId, ['bsty'], { force: true });
}

let started = false;
export function startMarket(): void {
  if (started) return;
  started = true;
  // Every refresh of the balance may show that a coin on offer has left.
  let seen = 0;
  subscribe(() => {
    const s = getState();
    if (!s.listings.some((l) => isOpenOffer(s, l, l.accountId))) return;
    const at = Math.max(0, ...s.accounts.map((a) => chainData(s, a.id, 'bsty').updatedAt));
    if (at === seen) return;
    seen = at;
    setTimeout(() => void followListings(), 50);
  });
  void followListings();
}
