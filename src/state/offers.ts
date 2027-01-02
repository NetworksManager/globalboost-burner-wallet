/**
 * Offers on their way to a taker: setting coins aside for one, hanging it on
 * the Ordpool board, finding offers of others there, and what happens when
 * somebody answers.
 *
 *   prepareListing()  builds and signs the transaction that sets the coins aside. Nothing is sent
 *   setAsideAndList() sends exactly what was previewed, then puts the offer on the board
 *   listOnBoard()     puts an offer up, or tries again
 *   browseBoard()     offers of others, each read and checked by this wallet
 *   takeOffer()       takes one and hands the answer to its maker
 *   takeBack()        brings set-aside coins back to the burner
 *   tendOffers()      looks after the offers of this wallet while it is open
 *
 * The hold that sets coins aside is the maker's decision for the whole offer,
 * and the preview says so: this wallet may lock them, as shown, for whoever
 * takes it. So that lock needs no second hold. What may be locked, for how long
 * and against what is fixed at that moment, and core/swap checks all of it
 * again. An offer with nothing set aside works as it always did: when it is
 * taken, the person reviews the lock and holds to send it.
 *
 * Nobody is asked anything here unless the person opened the board, or has an
 * offer of their own on it.
 */
import { hex } from '@scure/base';
import { boardFor, utxoProviderFor } from '../chain';
import { BOARD_NETS, type BoardNet, type BoardQuery } from '../chain/board';
import { HttpError } from '../chain/http';
import { readSetAside } from '../chain/setaside';
import { isUtxo, NETS, type NetId } from '../core/assets';
import { deriveSwapSecret } from '../core/derive';
import { hexToBytes, watchList } from '../core/keys';
import { CHAINS, UTXO_CHAIN_IDS, type UtxoChainId } from '../core/networks';
import { nextOfferStep, usableAnswer, type Answer, type SetAsideView } from '../core/swap/listing';
import { buildSetAsideSpend, findSetAside, firstCoinOf, setAsideAddress, setAsideNonce, setAsideOf, SET_ASIDE_ATTEMPTS, setAsideReserve } from '../core/swap/setaside';
import { encodeOffer, hashOfSecret, type SwapItem, type SwapOffer } from '../core/swap/terms';
import type { HtlcCoin } from '../core/swap/htlc-utxo';
import { buildCommit, moneyCoins, TxError, type TxPlan } from '../core/tx';
import { haptic } from '../ui/haptics';
import { refresh, recordSent, requireActive, sendPlan, withKey } from './actions';
import { flushMulti, getMulti, isListedSwap, isSetAside, markUsed, refreshNet, setMulti } from './multi';
import { getState, quiet, reachable, setState, toast } from './store';
import { acceptSwap, addSwap, adoptTerms, alone, coinsOn, describeItem, draftOffer, forgetSwap, IN_FLIGHT, lastSent, look, maybeSent, offerOf, patch, prepareLock, readOffer, sendLock, swapById, type BoardNote, type OfferInput, type SwapRecord } from './swaps';

const now = () => Math.floor(Date.now() / 1000);
const isDemo = () => getState().settings.demo;
/** How long an offer stays open, for the choices on the screen. */
export const OFFER_DAYS = [1, 3, 7] as const;
const home = (chain: UtxoChainId): chain is 'bsty' | 'btc' => chain === 'bsty' || chain === 'btc';

/* ---------------- words ---------------- */

/** Why the board did not do something, in words a person can act on. */
export function boardProblem(e: unknown): string {
  if (!(e instanceof HttpError)) return (e as Error).message || 'The Ordpool board did not answer.';
  const said = e.message.replace(/([^.!?])$/, '$1.');
  if (e.status === 0) return getState().settings.localOnly ? said : 'The Ordpool board could not be reached. Check your connection, or try again in a few minutes.';
  if (e.status === 501) return 'This Ordpool server has its swap board switched off.';
  if (e.status === 404 && /route/i.test(e.message)) return 'This Ordpool server has no swap board yet.';
  if (e.status === 429) return 'The Ordpool board is busy. Wait a minute and try again.';
  if (e.status === 400 || e.status === 403 || e.status === 404 || e.status === 409 || e.status === 503) return `The Ordpool board said no: ${said}`;
  return `The Ordpool board has a problem of its own right now (error ${e.status}). Try again later.`;
}
/** The board may have done what it was asked, but its answer did not arrive. */
const unclear = (e: unknown) => e instanceof HttpError && (e.status === 0 || e.status === 408 || (e.status >= 500 && e.status !== 501 && e.status !== 503));

/* ---------------- what fits on the board ---------------- */

const boardNet = (i: SwapItem): BoardNet | null => (i.kind === 'coin' && (BOARD_NETS as readonly string[]).includes(i.net) ? (i.net as BoardNet) : null);
/** Coins for coins, GlobalBoost on exactly one side: what the board lists. */
export const fitsBoard = (o: { give: SwapItem; want: SwapItem }): boolean => {
  const [g, w] = [boardNet(o.give), boardNet(o.want)];
  return !!g && !!w && (g === 'bsty') !== (w === 'bsty');
};

/** The person agreed to look at the board during this visit. */
export const openBoard = (): void => setState({ boardOpen: true });

/* ---------------- setting coins aside ---------------- */

export interface ListingPreview {
  accountId: string;
  chain: UtxoChainId;
  plan: TxPlan<UtxoChainId>;
  /** The offer as it goes out, with the coin it names. */
  offer: SwapOffer;
  /** hex */
  nonce: string;
  /** Set aside on top of the amount, for the fee of the lock. */
  reserve: number;
}

function checkOnline(): void {
  if (getState().settings.localOnly) throw new Error('Local mode is on. Turn it off to put an offer up.');
  if (!reachable()) throw new Error('There is no connection right now. Nothing was sent.');
}

/** Builds and signs the transaction that sets coins aside for a new offer, and the offer itself. Nothing is stored or sent. */
export async function prepareListing(input: OfferInput): Promise<ListingPreview> {
  const account = requireActive();
  checkOnline();
  const { give } = input;
  if (give.kind !== 'coin' || !isUtxo(give.net)) throw new Error('Only coins on GlobalBoost, Bitcoin, Litecoin and Dogecoin can be set aside. Make an open offer for anything else.');
  const chain = give.net;
  if (isDemo() && !home(chain)) throw new Error(`The demo does not send on ${NETS[chain].name}. Give BSTY instead.`);
  const { utxos, feeRate, getRawTx } = await coinsOn(account.id, chain);
  // The offer is named after the coin that pays first, so the burner's key alone can find it again.
  const first = moneyCoins(utxos)[0];
  if (!first) throw new TxError(`This burner has no ${NETS[chain].ticker} it can spend yet.`, 'funds');
  let nonce = setAsideNonce(first);
  let bare = await draftOffer(input, nonce);
  for (let n = 1, was = swapById(bare.hash); was; was = swapById(bare.hash), n++) {
    if (isSetAside(was) || n >= SET_ASIDE_ATTEMPTS) throw new Error('Another offer already uses this coin and has not reached a block yet. Wait a moment and try again.');
    nonce = setAsideNonce(first, n); // an offer the network never took in: this one gets a name of its own
    bare = await draftOffer(input, nonce);
  }
  const s = setAsideOf(bare);
  const reserve = setAsideReserve(chain, feeRate);
  const plan = await withKey(account.id, (key) => buildCommit({ chain, key, utxos, outputs: [{ address: setAsideAddress(s), value: Number(give.amount) + reserve, note: 'Set aside' }], feeRate, getRawTx }));
  const coin = findSetAside(plan.hex, s);
  if (!coin || plan.inputs[0].txid !== first.txid || plan.inputs[0].vout !== first.vout) throw new TxError('Internal check failed: the offer does not match its coin. Nothing was sent.');
  return { accountId: account.id, chain, plan, offer: { ...bare, setAside: coin }, nonce: hex.encode(nonce), reserve };
}

/**
 * Sends what was previewed and puts the offer on the board. The record is
 * written down before anything leaves: from then on it is what finds the coins
 * again. When the board says no, the coins are set aside all the same and the
 * reason is kept with the offer, where it can be tried again.
 */
export async function setAsideAndList(p: ListingPreview): Promise<SwapRecord> {
  checkOnline();
  const id = p.offer.hash;
  if (swapById(id)) throw new Error('This is being sent already.');
  const coin = p.offer.setAside!;
  addSwap({
    id, accountId: p.accountId, role: 'maker', offer: encodeOffer(p.offer), nonce: p.nonce, createdAt: Date.now(), txs: [{ what: 'aside', net: p.chain, id: coin.txid, at: Date.now() }],
    aside: { ...coin, raw: p.plan.hex }, ...(isDemo() ? { demo: true } : {}),
  });
  flushMulti();
  const meta = { accountId: p.accountId, label: 'Set aside for a swap offer', kind: 'sent' as const };
  try {
    if (home(p.chain)) await sendPlan(p.plan as TxPlan, meta);
    else await utxoProviderFor(p.chain).broadcast(p.plan.hex);
  } catch (e) {
    if (!maybeSent(e)) {
      // The network said no, so nothing is out there and nothing is to be remembered.
      setMulti((s) => ({ swaps: s.swaps.filter((r) => r.id !== id) }));
      flushMulti();
      throw e;
    }
    // No answer is not a no: it counts as sent, is looked for, and is sent again if it never arrived.
    if (home(p.chain)) recordSent(p.plan as TxPlan, meta);
  }
  markUsed(p.accountId);
  if (!home(p.chain)) setTimeout(() => void refreshNet(p.accountId, p.chain), 2500);
  await listOnBoard(id);
  return swapById(id)!;
}

/* ---------------- the board ---------------- */

const note = (id: string, b: Partial<BoardNote>) => patch(id, (r) => ({ board: { server: boardFor().server, until: offerOf(r).expires, state: 'unlisted', ...r.board, ...b } }));

/** Looks for an offer on the board by its text. */
async function findOnBoard(text: string, offer: SwapOffer): Promise<number | null> {
  const [give, want] = [boardNet(offer.give), boardNet(offer.want)];
  if (!give || !want) return null;
  for (let page = 0; page < 5; page++) {
    const r = await boardFor().browse({ give, want, sort: 'newest', limit: 100, page });
    const hit = r.items.find((i) => i.text === text);
    if (hit) return hit.id;
    if ((page + 1) * 100 >= r.total) break;
  }
  return null;
}

/** Puts an offer of ours on the board. What goes wrong is kept with the offer, in words. Returns whether it is up. */
export async function listOnBoard(id: string): Promise<boolean> {
  const record = swapById(id);
  if (!record || record.role !== 'maker') throw new Error('That is not an offer of this wallet.');
  if (record.board?.state === 'listed') return true;
  const offer = offerOf(record);
  if (!fitsBoard(offer)) throw new Error('The Ordpool board lists coins for coins, with GlobalBoost on one side. Send this offer as a link instead.');
  if (record.terms || record.last?.do === 'stop') throw new Error('This offer has been taken or is over.');
  if (offer.expires <= now()) throw new Error('This offer has expired. Make a new one.');
  const board = boardFor();
  try {
    checkOnline();
    const up = await board.put(record.offer);
    note(id, { ...up, server: board.server, state: 'listed', problem: undefined });
  } catch (e) {
    // It may hang there all the same, from this try or an earlier one whose answer got lost.
    const there = unclear(e) || (e as HttpError).status === 409 ? await findOnBoard(record.offer, offer).catch(() => null) : null;
    if (there !== null) note(id, { id: there, server: board.server, state: 'lost', problem: 'The offer is on the board, but the code to read its answers never arrived here. Somebody who takes it can still send you their answer as a link. To start over, take it back and make a new offer.' });
    else note(id, { server: board.server, state: 'unlisted', problem: boardProblem(e) });
  }
  flushMulti();
  return swapById(id)?.board?.state === 'listed';
}

/** Takes an offer of ours off the board, as well as that goes. Asked again later when the board does not answer. */
async function takeDown(r: SwapRecord): Promise<void> {
  const b = r.board;
  if (!b?.token || b.id === undefined || b.state !== 'listed') return;
  const board = boardFor();
  // On another server now: out of reach. An expired offer is off by itself.
  if (board.server !== b.server || b.until <= now()) return note(r.id, { state: 'closed', problem: undefined });
  try {
    await board.takeDown(b.id, b.token);
    note(r.id, { state: 'closed', problem: undefined });
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 403)) note(r.id, { state: 'closed' });
  }
}

/** Removes an offer or an ended swap from the list. One that still hangs on the board comes down first, or people would answer to nobody. */
export async function removeOffer(id: string): Promise<void> {
  const r = swapById(id);
  if (!r) return;
  if (isListedSwap(r) && !isSetAside(r)) {
    await takeDown(r);
    if (isListedSwap(swapById(id)!)) throw new Error('The Ordpool board did not answer, so this offer is still up. Try again in a moment, or wait until it runs out.');
  }
  forgetSwap(id);
}

/* ---------------- offers of others ---------------- */

/** What stands behind an offer, as its chain shows it. 'none': the offer does not say that anything does. */
export type Funds = 'none' | 'there' | 'arriving' | 'gone' | 'unknown';

/** One set-aside coin as the chain shows it now. In the demo the chain is made up, and so are the coins of its people. */
async function viewOf(o: Pick<SwapOffer, 'hash' | 'give' | 'maker'>, coin: HtlcCoin): Promise<SetAsideView> {
  const provider = utxoProviderFor(o.give.net as UtxoChainId);
  if (!isDemo()) return readSetAside(provider, setAsideOf(o), coin);
  if (!home(o.give.net as UtxoChainId)) return { state: 'there', confirmations: 1 };
  if (await provider.getOutspend(coin.txid, coin.vout)) return { state: 'spent', confirmations: 1 };
  return { state: 'there', confirmations: (await provider.getTx(coin.txid)).confirmed ? 1 : 0 };
}

const seenFunds = new Map<string, { at: number; funds: Funds }>();
/** Checks the coins behind an offer on their own chain. Remembered for a minute. */
export async function fundsOf(o: SwapOffer, fresh = false): Promise<Funds> {
  if (!o.setAside) return 'none';
  const key = `${o.hash}:${o.setAside.txid}:${o.setAside.vout}`;
  const was = seenFunds.get(key);
  if (was && !fresh && Date.now() - was.at < 60_000) return was.funds;
  const v = await viewOf(o, o.setAside);
  const funds: Funds = v.state === 'unknown' ? 'unknown' : v.state === 'there' ? (v.confirmations > 0 ? 'there' : 'arriving') : 'gone';
  if (funds !== 'unknown') seenFunds.set(key, { at: Date.now(), funds });
  return funds;
}

/** Whether a key holds an amount on a Bitcoin-style chain, at the addresses a burner has there. Null: the chain did not say. */
async function holds(pub: string, net: NetId, amount: bigint): Promise<boolean | null> {
  if (!isUtxo(net)) return null;
  try {
    const rows = await utxoProviderFor(net).getBalances(watchList(hexToBytes(pub), net));
    return BigInt(rows.reduce((n, b) => n + b.confirmed + b.pending, 0)) >= amount;
  } catch {
    return null;
  }
}

export interface BoardRow {
  id: number;
  text: string;
  offer: SwapOffer;
  answers: number;
  /** Made by this wallet. */
  own: boolean;
}

/** Offers on the board, each read by this wallet. What it cannot read, or would not accept, is left out. */
export async function browseBoard(q: BoardQuery): Promise<{ total: number; shown: number; rows: BoardRow[] }> {
  const r = await boardFor().browse(q);
  const mine = new Set(getMulti().swaps.filter((x) => x.role === 'maker').map((x) => x.id));
  const pubs = new Set(getState().accounts.map((a) => a.pub));
  const rows = r.items.flatMap((i): BoardRow[] => {
    try {
      const offer = readOffer(i.text);
      return fitsBoard(offer) ? [{ id: i.id, text: i.text, offer, answers: i.answers, own: mine.has(offer.hash) || pubs.has(offer.maker.give) }] : [];
    } catch {
      return [];
    }
  });
  return { total: r.total, shown: r.items.length, rows };
}

/**
 * Takes an offer that hangs on the board. Locks nothing: it tells the maker who
 * to lock for. The maker's wallet only does that for somebody who holds what
 * they are to pay, so that is checked here first.
 */
export async function takeOffer(text: string, at: number): Promise<SwapRecord> {
  const account = requireActive();
  checkOnline();
  const offer = readOffer(text);
  if (swapById(offer.hash)) throw new Error('This offer is already one of your swaps.');
  if (getState().accounts.some((a) => a.pub === offer.maker.give)) throw new Error('This is your own offer.');
  if ((await fundsOf(offer, true)) === 'gone') throw new Error('The coins behind this offer are not there any more. Somebody was faster, or the maker took them back.');
  if (!isDemo() && (await holds(account.pub, offer.want.net, offer.want.kind === 'coin' ? offer.want.amount : 0n)) === false) {
    throw new Error(`This burner does not hold the ${describeItem(offer.want)} this offer asks for. Put that in first: the maker's wallet only locks for somebody who holds it.`);
  }
  const record = await acceptSwap(text);
  note(record.id, { id: at, state: 'unsent' });
  await sendAnswer(record.id);
  return swapById(record.id)!;
}

/** Hands our answer to the maker through the board. What goes wrong is kept with the swap. Returns whether it arrived. */
export async function sendAnswer(id: string): Promise<boolean> {
  const record = swapById(id);
  if (!record?.terms || record.role !== 'taker') throw new Error('There is no answer to send.');
  try {
    checkOnline();
    const at = record.board?.id ?? (await findOnBoard(record.offer, offerOf(record)));
    if (at === null) throw new Error('This offer is not on the Ordpool board. Send your answer as a link instead.');
    // The same answer twice is one answer to the board, so a lost reply is simply asked again.
    await boardFor().answer(at, record.terms).catch((e) => (unclear(e) ? boardFor().answer(at, record.terms!) : Promise.reject(e)));
    note(id, { id: at, state: 'answered', problem: undefined });
  } catch (e) {
    note(id, { state: 'unsent', problem: boardProblem(e) });
  }
  return swapById(id)?.board?.state === 'answered';
}

/* ---------------- bringing coins back ---------------- */

/** Brings the coins set aside for an offer back to the burner. It can only ever pay this burner, so it needs no preview. */
export async function takeBack(id: string): Promise<void> {
  await alone(id, true, async () => {
    const r = swapById(id);
    if (!r?.aside || !isSetAside(r)) throw new Error('Nothing is set aside for this offer any more.');
    const offer = offerOf(r);
    const chain = offer.give.net as UtxoChainId;
    const view = await viewOf(offer, r.aside);
    if (view.state === 'unknown') throw new Error(`${NETS[chain].name} cannot be read right now${view.problem ? ` (${view.problem.replace(/\.$/, '')})` : ''}. Try again in a moment.`);
    if (view.state === 'spent') throw new Error('These coins are on the move already.');
    if (view.state === 'none') throw new Error(`${NETS[chain].name} does not show these coins yet. Try again in a few minutes.`);
    await release(r.accountId, { chain, hash: hexToBytes(offer.hash), coin: r.aside }, (txid) =>
      patch(id, (x) => ({
        txs: [...x.txs, { what: 'release', net: chain, id: txid, at: Date.now() }], trouble: undefined,
        last: { do: 'stop', outcome: 'expired', text: 'Nobody got these coins. They are on their way back to your burner.', at: Date.now() },
      })),
    );
    flushMulti();
  });
  void takeDown(swapById(id)!);
}

/** Signs and sends one set-aside coin home. */
async function release(accountId: string, a: { chain: UtxoChainId; hash: Uint8Array; coin: HtlcCoin }, sent: (txid: string) => void): Promise<void> {
  const provider = utxoProviderFor(a.chain);
  const feeRate = Math.max(CHAINS[a.chain].minFeeRate, (await provider.getFees()).normal);
  const plan = await withKey(accountId, (key) => buildSetAsideSpend({ from: { chain: a.chain, hash: a.hash, owner: key.pub }, coin: a.coin, key, feeRate }));
  let txid = plan.txid;
  try {
    txid = (await provider.broadcast(plan.hex)) || txid;
  } catch (e) {
    if (!maybeSent(e)) throw e;
  }
  sent(txid);
  markUsed(accountId);
  const { chain } = a;
  setTimeout(() => void (home(chain) ? refresh(accountId, [chain], { force: true }) : refreshNet(accountId, chain)), 2500);
}

/* ---------------- looking after our own offers ---------------- */

/** One look at a time for each offer. */
const tending = new Set<string>();

/** Looks at one offer of ours and does what is due: lock for a taker, bring coins back, clear the board. */
export async function tendOffer(id: string): Promise<void> {
  if (tending.has(id) || quiet() || getState().phase !== 'ready') return;
  tending.add(id);
  try {
    await tend(id);
  } catch (e) {
    patch(id, { trouble: ((e as Error).message || 'It did not work').replace(/([^.!?])$/, '$1.') });
  } finally {
    tending.delete(id);
  }
}

async function tend(id: string): Promise<void> {
  const r = swapById(id);
  if (!r || r.role !== 'maker' || !!r.demo !== isDemo() || !getState().accounts.some((a) => a.id === r.accountId)) return;
  const locked = !!lastSent(r, 'lock');
  const released = lastSent(r, 'release');
  const over = r.last?.do === 'stop';

  if (locked || released || (r.terms && over)) {
    await takeDown(r);
    if (!isSetAside(r)) return;
    const view = await viewOf(offerOf(r), r.aside!);
    if (view.state === 'spent' && view.confirmations > 0) return patch(id, (x) => ({ aside: { ...x.aside!, done: true }, ...(released ? { last: { ...x.last!, text: 'The coins set aside for this offer are back in your burner.' } } : {}) }));
    // Never locked, or a lock that was lost for good, or a way back that got stuck: the coins are still there, and come home.
    const stuck = released ? Date.now() - released.at > IN_FLIGHT : over;
    if (view.state === 'there' && stuck) await takeBack(id);
    return;
  }
  if (r.terms) {
    // Taken, and the lock did not go out yet. For an offer with nothing set aside that is the person's to do.
    if (r.aside) await lockForTaker(id);
    return;
  }

  const offer = offerOf(r);
  const coin = r.aside ? await arrived(r) : null;
  const step = nextOfferStep(offer, { coin, answers: await answersTo(r, offer) }, now());
  // Asking took a while. Somebody may have pressed a button in the meantime.
  const since = swapById(id);
  if (!since || since.terms || since.last?.do === 'stop') return;
  patch(id, { trouble: undefined, last: { do: step.do === 'over' ? 'stop' : 'wait', text: step.text, at: Date.now(), ...(step.do === 'over' ? { outcome: 'expired' as const } : {}) } });
  if (step.do === 'take') {
    adoptTerms(step.answer);
    flushMulti();
    haptic('success');
    if (r.aside) await lockForTaker(id);
    else toast('Somebody took your offer. Review your lock to go on.', 'success');
  } else if (step.do === 'return') await takeBack(id);
  else if (step.do === 'over') {
    if (r.aside && coin?.state === 'spent') patch(id, (x) => ({ aside: { ...x.aside!, done: true } }));
    await takeDown(swapById(id)!);
  }
}

/** The coin set aside for an offer. One the network has dropped is sent again, always the same one. */
async function arrived(r: SwapRecord): Promise<SetAsideView> {
  const view = await viewOf(offerOf(r), r.aside!);
  const sent = lastSent(r, 'aside');
  if (r.demo || view.state !== 'none' || !sent || Date.now() - sent.at < 60_000) return view;
  const chain = offerOf(r).give.net as UtxoChainId;
  try {
    await utxoProviderFor(chain).broadcast(r.aside!.raw);
  } catch (e) {
    const waiting = maybeSent(e) || /already|known|mempool/i.test((e as Error).message) || Date.now() - sent.at < 2 * IN_FLIGHT;
    // Refused for good: its coins went elsewhere before it ever reached a block. Nothing of this offer is out there.
    if (!waiting) return { state: 'spent', confirmations: 1, problem: 'The network never took these coins in, so they stayed in your burner. The offer is void.' };
  }
  return view;
}

/** The answers to an offer of ours, and for each whether its taker holds what they are to pay. Null when the board cannot be asked. */
async function answersTo(r: SwapRecord, offer: SwapOffer): Promise<Answer[] | null> {
  const b = r.board;
  const board = boardFor();
  if (!b?.token || b.id === undefined || b.server !== board.server) return null;
  let texts: string[];
  try {
    texts = (await board.answers(b.id, b.token)).items;
    if (b.answers !== texts.length || b.problem) note(r.id, { answers: texts.length, problem: undefined });
  } catch (e) {
    note(r.id, { problem: boardProblem(e) });
    return null;
  }
  const out: Answer[] = [];
  for (const text of texts.slice(0, 20)) {
    const t = usableAnswer(offer, text, now());
    if (!t) continue;
    const funded = isDemo() || t.want.kind !== 'coin' ? true : await holds(t.taker.want, t.want.net, t.want.amount);
    out.push({ text, funded });
    if (funded) break; // the first one counts, so nobody asks about the rest
  }
  return out;
}

/** Makes the lock for whoever took a set-aside offer. The engine still decides whether it may be made. */
async function lockForTaker(id: string): Promise<void> {
  const seen = await look(id);
  if (seen?.step.do !== 'lock') return;
  const p = await prepareLock(id);
  // Only ever from the coin that was set aside, and only what the person held the button for.
  const r = swapById(id)!;
  if (p.kind !== 'utxo' || p.plan.inputs.length !== 1 || p.plan.inputs[0].txid !== r.aside?.txid || p.plan.inputs[0].vout !== r.aside.vout) throw new Error('The lock is not made from the coins that were set aside. Nothing was sent.');
  await sendLock(p);
  flushMulti();
  toast(`Somebody took your offer. ${describeItem(offerOf(r).give)} locked for them.`, 'success');
  haptic('success');
  await takeDown(swapById(id)!);
}

/** Offers of ours that still need looking after. */
const needsTending = (r: SwapRecord): boolean => r.role === 'maker' && (isSetAside(r) || isListedSwap(r) || (!r.terms && r.board?.state === 'listed' && r.last?.do !== 'stop'));

/** Looks after every offer of this wallet, whichever screen is showing. In two tabs at once, only one of them does. */
export async function tendOffers(): Promise<void> {
  if (quiet() || getState().phase !== 'ready') return;
  const round = async () => {
    for (const r of getMulti().swaps) if (needsTending(r)) await tendOffer(r.id);
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) await locks.request('gbb:offers', { ifAvailable: true }, (mine) => (mine ? round() : undefined));
  else await round();
}

/** Starts that, twice a minute. The offer's own page looks more often. */
export function startOffers(): void {
  let running = false;
  const round = () => {
    if (running) return;
    running = true;
    void tendOffers().finally(() => (running = false));
  };
  setInterval(round, 30_000);
  window.addEventListener('online', () => setTimeout(round, 1200));
  setTimeout(round, 1500);
}

/* ---------------- coins this browser has forgotten ---------------- */

export interface Forgotten {
  chain: UtxoChainId;
  /** The offer's hash, hex. */
  hash: string;
  coin: HtlcCoin;
}

/**
 * Coins this burner set aside for offers this browser knows nothing about: the
 * key was imported from a backup, or the browser's data was cleared. The chain
 * and the key are enough (see setAsideNonce). Looks at what the burner sent
 * lately on each chain. `silent` names the chains that could not be read.
 */
export async function findForgotten(accountId = requireActive().id): Promise<{ found: Forgotten[]; silent: UtxoChainId[] }> {
  checkOnline();
  const pub = hexToBytes(getState().accounts.find((a) => a.id === accountId)!.pub);
  const known = new Set(getMulti().swaps.flatMap((r) => (r.aside ? [`${r.aside.txid}:${r.aside.vout}`] : [])));
  const found: Forgotten[] = [];
  const silent: UtxoChainId[] = [];
  if (isDemo()) return { found, silent };
  for (const chain of UTXO_CHAIN_IDS) {
    const provider = utxoProviderFor(chain);
    try {
      const out = (await provider.getHistory(watchList(pub, chain))).filter((h) => h.delta < 0);
      for (const h of out) {
        if (known.has(`${h.txid}:0`)) continue;
        const raw = await provider.getRawTx(h.txid);
        const first = firstCoinOf(raw);
        if (!first) continue;
        const hashes = await withKey(accountId, ({ priv }) => Array.from({ length: SET_ASIDE_ATTEMPTS }, (_, n) => hashOfSecret(deriveSwapSecret(priv, setAsideNonce(first, n)))));
        for (const hash of hashes) {
          const coin = findSetAside(raw, { chain, hash: hexToBytes(hash), owner: pub });
          if (coin && !(await provider.getOutspend(coin.txid, coin.vout))) found.push({ chain, hash, coin });
        }
      }
    } catch {
      silent.push(chain);
    }
  }
  return { found, silent };
}

/** Brings one of those back. */
export function takeBackForgotten(f: Forgotten, accountId = requireActive().id): Promise<void> {
  return release(accountId, { chain: f.chain, hash: hexToBytes(f.hash), coin: f.coin }, () => toast('On their way back to your burner', 'success'));
}


/* ---------------- what the screens start with ---------------- */

/** The pair the Swap screen opens on: BSTY for LTC, the one most people come for. A link can name others ("give=doge&want=bsty"). */
export function startingPair(q: URLSearchParams): { give: NetId; want: NetId } {
  const net = (v: string | null): NetId | null => (v && Object.hasOwn(NETS, v) && NETS[v as NetId].level === 'full' ? (v as NetId) : null);
  const give = net(q.get('give')) ?? net(q.get('net')) ?? 'bsty';
  return { give, want: net(q.get('want')) ?? (give === 'ltc' ? 'bsty' : 'ltc') };
}

/** "1 LTC = 250 BSTY", for an offer the board would list. Null for any other. */
export function rateText(o: { give: SwapItem; want: SwapItem }): string | null {
  if (!fitsBoard(o) || o.give.kind !== 'coin' || o.want.kind !== 'coin') return null;
  const [bsty, coin] = o.give.net === 'bsty' ? [o.give, o.want] : [o.want, o.give];
  const rate = Number(bsty.amount) / Number(coin.amount);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  // Four figures are enough to compare two offers by.
  const text = rate.toLocaleString('en-US', { maximumFractionDigits: Math.min(8, Math.max(0, 3 - Math.floor(Math.log10(rate)))) });
  return `1 ${NETS[coin.net].ticker} = ${text} BSTY`;
}
