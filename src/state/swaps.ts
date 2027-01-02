/**
 * Swaps, as the wallet runs them.
 *
 * core/swap decides and builds; this file fetches what the chains show, keeps
 * the record, and borrows the key for each signature. The division of labour:
 *
 *   look()         reads both locks from the chains and asks the engine for the one next step
 *   prepareLock()  builds and signs this wallet's lock for the preview. Nothing is sent
 *   sendLock()     broadcasts exactly what was previewed
 *   act()          collects or refunds when the engine says so. Both only ever move
 *                  an asset to this burner, so they run without another prompt
 *   tendSwaps()    does that for every open swap while the wallet is open
 *
 * A record holds the offer or terms as text, the nonce the maker's secret is
 * derived from, what was sent, and where the locks sit, so a lock is read
 * directly and never has to be searched for twice. No secret is stored before a
 * chain has shown it to everyone. What happened is read from the chains each
 * time, each side by itself: a reload loses nothing, and trouble with one chain
 * does not hold up the other.
 *
 * Offers that wait for a taker, with coins set aside for them and a place on
 * the Ordpool board, are in offers.ts. Once one is taken, it is a swap like any
 * other and lives here.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { providerFor, utxoProviderFor } from '../chain';
import { readSetAside } from '../chain/setaside';
import { demoSecretOf } from '../chain/demo-board';
import { demoFaucet } from '../chain/demo';
import { HttpError } from '../chain/http';
import { DEMO_NFT, demoCredit, demoLock, demoSetLock, demoSetNftOwner } from '../chain/demo-multi';
import { assetsOn, formatUnits, isEvm, isUtxo, NETS, type EvmNetId, type NetId } from '../core/assets';
import { randomBytes } from '../core/crypto';
import { deriveSwapSecret } from '../core/derive';
import { abiWords, contractAddress, erc20, evmAddressOf, wordToBig } from '../core/evm';
import { defaultAddress, hexToBytes, publicKey } from '../core/keys';
import { CHAINS, type ChainId, type UtxoChainId } from '../core/networks';
import { nextStep, NO_LOCK, unreadLock, type LockView, type Outcome, type Role, type Step } from '../core/swap/engine';
import { deployData, evmLockId, isBurnerHtlc, lockCalls, redeemCall, refundCall } from '../core/swap/htlc-evm';
import { buildRedeem, buildRefund, findHtlcOutput, htlcAddress, suggestedReserve, type HtlcCoin } from '../core/swap/htlc-utxo';
import { buildSetAsideSpend, setAsideOf } from '../core/swap/setaside';
import { acceptOffer, decodeOffer, decodeTerms, encodeOffer, encodeTerms, evmLock, hashOfSecret, offerProblem, POLICY, storedOffer, storedTerms, termsMatchOffer, utxoLock, utxoLockValue, type Party, type Side, type SwapItem, type SwapOffer, type SwapTerms } from '../core/swap/terms';
import { buildLock, type TxPlan, type Utxo } from '../core/tx';
import { feeRateFor, refresh, requireActive, sendPlan, withKey } from './actions';
import { adapterOf, ensureProfile, getMulti, isOpenSwap, markUsed, planEvm, refreshNet, sendEvm, setMulti, waitMined, type EvmPlan } from './multi';
import { chainData, getState, toast } from './store';

export interface SwapRecord {
  /** The swap's hash: it names the swap on both chains. */
  id: string;
  accountId: string;
  role: Role;
  /** The offer as text. The maker shares it; the taker keeps what they accepted. */
  offer: string;
  /** The terms as text, once a taker has answered. */
  terms?: string;
  /** Maker only: the nonce the secret is derived from, hex. Useless without the burner's key. */
  nonce?: string;
  createdAt: number;
  /** What the last look at the chains said. */
  last?: { do: Step['do']; text: string; at: number; outcome?: Outcome; until?: number; side?: Side };
  /** What this wallet sent for the swap. 'aside' and 'release': coins set aside for the offer, and brought back untaken. */
  txs: { what: 'approve' | 'lock' | 'collect' | 'refund' | 'aside' | 'release'; net: NetId; id: string; at: number }[];
  /**
   * The coin set aside for an offer of ours (core/swap/setaside.ts), and the
   * signed transaction that made it, so it can be sent again. `done`: the chain
   * has shown that it moved on, into the lock or back to the burner.
   */
  aside?: HtlcCoin & { raw: string; done?: boolean };
  /** The Ordpool board: where an offer of ours hangs, or where the one we took was found. */
  board?: BoardNote;
  /** On a Bitcoin-style chain, the output each lock sits in. `raw` is the signed transaction that made this wallet's own, kept so it can be sent again. */
  coins?: Partial<Record<Side, HtlcCoin & { raw?: string }>>;
  /** The secret, hex, once a chain has shown it to everyone. */
  secret?: string;
  /** Why the last try to collect or refund did not work, in words. */
  trouble?: string;
  /** Made-up counterparty, demo data only. */
  demo?: boolean;
}

export interface BoardNote {
  /** The Ordpool server it is on. */
  server: string;
  /** The board's number for the offer. */
  id?: number;
  /** Lets whoever has it read the answers and take the offer down, and nothing else. */
  token?: string;
  /**
   * For a maker: 'listed', 'unlisted' (it is not up, and `problem` says why),
   * 'lost' (it is up, but the code for it never arrived), 'closed'.
   * For a taker: 'answered', or 'unsent' while the maker does not have the answer.
   */
  state: 'listed' | 'unlisted' | 'lost' | 'closed' | 'answered' | 'unsent';
  /** Unix seconds: when the offer runs out. */
  until: number;
  /** Why the board did not do what it was asked, in words. */
  problem?: string;
  /** Answers that have come in. */
  answers?: number;
}

const now = () => Math.floor(Date.now() / 1000);
const isDemo = () => getState().settings.demo;
type Seen = LockView & { coin?: HtlcCoin };
/** Swaps this wallet is working on at this moment. One job at a time for each: two ticks must never collect twice. */
const busy = new Map<string, { locking: boolean; over: Promise<unknown> }>();
export async function alone<T>(id: string, locking: boolean, job: () => Promise<T>): Promise<T> {
  const running = job();
  busy.set(id, { locking, over: running.catch(() => undefined) });
  try {
    return await running;
  } finally {
    busy.delete(id);
  }
}
/** How long one chain may take before the other side goes ahead without it. */
const PATIENCE = 30_000;
/** How long something sent may wait for a block before it counts as gone. */
export const IN_FLIGHT = 15 * 60_000;

/** A broadcast that failed without the network saying no: the transaction may well be out there. */
export const maybeSent = (e: unknown) => e instanceof HttpError && (e.status === 0 || e.status === 408 || e.status >= 500);

export const patch = (id: string, p: Partial<SwapRecord> | ((r: SwapRecord) => Partial<SwapRecord>)) => setMulti((s) => ({ swaps: s.swaps.map((r) => (r.id === id ? { ...r, ...(typeof p === 'function' ? p(r) : p) } : r)) }));
/** Puts a new swap on top. The list is kept short, but one that is still open never falls off the end. */
export const addSwap = (record: SwapRecord) => setMulti((s) => ({ swaps: [record, ...s.swaps].filter((r, i) => i < 60 || isOpenSwap(r)) }));
export const swapById = (id: string): SwapRecord | undefined => getMulti().swaps.find((r) => r.id === id);
export const termsOf = (r: SwapRecord): SwapTerms | null => (r.terms ? storedTerms(r.terms) : null);
export const offerOf = (r: SwapRecord): SwapOffer => storedOffer(r.offer);

/* ---------------- words ---------------- */

/** One side of a swap in words: "2.5 USDT on Ethereum". With `withNet` false the network is left for the caller to show. */
export function describeItem(i: SwapItem, withNet = true): string {
  const net = NETS[i.net];
  const on = withNet ? ` on ${net.name}` : '';
  switch (i.kind) {
    case 'coin':
      // A coin names its own network, except where one network carries another's name (HYPE on Hyperliquid reads fine either way).
      return `${formatUnits(i.amount, net.decimals)} ${net.ticker}`;
    case 'token': {
      const known = assetsOn(i.net).find((a) => a.contract?.toLowerCase() === i.contract.toLowerCase());
      return known ? `${formatUnits(i.amount, known.decimals)} ${known.ticker}${on}` : `${i.amount} units of token ${i.contract.slice(0, 8)}…${on}`;
    }
    case 'inscription':
      return `${CHAINS[i.net].ordinalsName.replace(/s$/, '')} ${i.id.slice(0, 8)}…${i.id.slice(-4)}`;
    case 'nft':
      return `NFT #${i.tokenId} of ${i.contract.slice(0, 8)}…${on}`;
    case 'multi':
      return `${i.amount} × token #${i.tokenId} of ${i.contract.slice(0, 8)}…${on}`;
  }
}

/* ---------------- identities ---------------- */

async function identity(accountId: string, net: NetId): Promise<string> {
  const account = getState().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error('That burner is not in this browser.');
  if (isUtxo(net)) return account.pub;
  if (isEvm(net)) return (await ensureProfile(accountId))[net];
  throw new Error(`${NETS[net].name} cannot take part in a swap yet.`);
}

function contractsFor(items: SwapItem[]): Partial<Record<EvmNetId, string>> {
  const out: Partial<Record<EvmNetId, string>> = {};
  for (const i of items) {
    if (!isEvm(i.net)) continue;
    const at = isDemo() ? DEMO_NFT : getMulti().contracts[i.net];
    if (!at) throw new Error(`No swap lock contract is set for ${NETS[i.net].name} yet. Deploy it once below: it has no owner, and after that anyone can use it.`);
    out[i.net] = at;
  }
  return out;
}

/** Refuses an asset that cannot go into a lock, before anybody agrees to a swap with it. */
async function checkLockable(accountId: string, items: SwapItem[]): Promise<void> {
  for (const i of items) {
    if (i.kind !== 'token' && i.kind !== 'nft' && i.kind !== 'multi') continue;
    const why = await adapterOf(i.net, accountId).whyNotLockable?.(i.contract);
    if (why) throw new Error(why);
  }
}

/* ---------------- making and accepting ---------------- */

/** For an inscription this burner gives: the coin that carries it now, and a reserve for moving it out of the lock. */
export function inscriptionItem(chain: ChainId, id: string): SwapItem {
  const account = requireActive();
  const coin = chainData(getState(), account.id, chain).utxos.find((u) => u.inscriptions.some((x) => x.id === id));
  if (!coin) throw new Error('The coin that carries this inscription is not in this burner right now.');
  return { kind: 'inscription', net: chain, id, coin: { txid: coin.txid, vout: coin.vout, value: coin.value }, reserve: suggestedReserve(chain, feeRateFor(chain)) };
}

/** For an inscription this burner asks for: where the index says it is. */
export async function wantedInscription(chain: ChainId, id: string): Promise<SwapItem> {
  const d = await providerFor(chain).getInscription(id.trim());
  if (!d.location || !d.outputValue) throw new Error('The index does not know where that inscription is.');
  return { kind: 'inscription', net: chain, id: d.id, coin: { txid: d.location.txid, vout: d.location.vout, value: d.outputValue }, reserve: suggestedReserve(chain, feeRateFor(chain)) };
}

export interface OfferInput {
  give: SwapItem;
  want: SwapItem;
  takerWindow?: number;
  gap?: number;
  /** Seconds the offer stays open. */
  validFor?: number;
}

/** Works out an offer of the active burner. Nothing is stored or sent. */
export async function draftOffer(input: OfferInput, nonce: Uint8Array): Promise<SwapOffer> {
  const account = requireActive();
  const hash = await withKey(account.id, ({ priv }) => hashOfSecret(deriveSwapSecret(priv, nonce)));
  const offer: SwapOffer = {
    v: 1,
    hash,
    give: input.give,
    want: input.want,
    maker: { give: await identity(account.id, input.give.net), want: await identity(account.id, input.want.net) },
    contracts: contractsFor([input.give, input.want]),
    takerWindow: input.takerWindow ?? POLICY.defaultTakerWindow,
    gap: input.gap ?? POLICY.defaultGap,
    expires: now() + (input.validFor ?? 24 * 3600),
  };
  const problem = offerProblem(offer, now());
  if (problem) throw new Error(problem);
  if (!isDemo()) await checkLockable(account.id, [input.give, input.want]);
  return offer;
}

/** An open offer: nothing is set aside and nothing is locked. It goes to somebody as a link, or on the board (offers.ts). */
export async function makeOffer(input: OfferInput): Promise<SwapRecord> {
  const nonce = randomBytes(16);
  const offer = await draftOffer(input, nonce);
  const record: SwapRecord = { id: offer.hash, accountId: requireActive().id, role: 'maker', offer: encodeOffer(offer), nonce: hex.encode(nonce), createdAt: Date.now(), txs: [], ...(isDemo() ? { demo: true } : {}) };
  addSwap(record);
  if (isDemo()) setTimeout(() => demoAccept(record.id), 1400);
  return record;
}

/** Reads an offer somebody sent, for the preview. Throws with a message that can be shown. */
export const readOffer = (text: string): SwapOffer => decodeOffer(text, now());

/** Accepts an offer with the active burner. The terms in the result go back to the maker. */
export async function acceptSwap(offerText: string): Promise<SwapRecord> {
  const account = requireActive();
  const offer = readOffer(offerText);
  // The demo plays the other side itself, and only for the offers it made up.
  if (isDemo() && !demoSecretOf(offer.hash)) throw new Error('In the demo, make an offer and a made-up person takes it, or take one from the board.');
  if (isDemo() && offer.want.net !== 'bsty' && offer.want.net !== 'btc') throw new Error(`The demo does not send on ${NETS[offer.want.net].name}. Take an offer that asks for BSTY instead.`);
  if (swapById(offer.hash)) throw new Error('This offer is already one of your swaps.');
  const taker: Party = { give: await identity(account.id, offer.give.net), want: await identity(account.id, offer.want.net) };
  const terms = acceptOffer(offer, taker, now());
  if (!isDemo()) await checkLockable(account.id, [offer.give, offer.want]);
  const record: SwapRecord = { id: offer.hash, accountId: account.id, role: 'taker', offer: offerText.trim(), terms: encodeTerms(terms), createdAt: Date.now(), txs: [], ...(isDemo() ? { demo: true } : {}) };
  addSwap(record);
  // The made-up maker locks first, like a real one.
  if (isDemo()) setTimeout(() => demoSetLock(record.id, 'give', OPEN), 2600);
  return record;
}

/** The maker receives the taker's answer. It must be the maker's own offer, completed, with nothing else changed. */
export function adoptTerms(text: string): SwapRecord {
  const terms = decodeTerms(text, now());
  const record = swapById(terms.hash);
  if (!record || record.role !== 'maker') throw new Error('That answer does not belong to an offer made by this wallet.');
  if (record.terms) return record;
  if (!termsMatchOffer(terms, offerOf(record))) throw new Error('That answer changes the offer. It was not accepted.');
  patch(record.id, { terms: encodeTerms(terms) });
  return swapById(record.id)!;
}

export function forgetSwap(id: string): void {
  const r = swapById(id);
  // Without its record nobody finds what it has out on a chain.
  if (r && isOpenSwap(r)) throw new Error('This still has coins out. Let it end, or take them back, before you remove it.');
  setMulti((s) => ({ swaps: s.swaps.filter((r) => r.id !== id) }));
}

/** Swaps of a burner that still have something locked or set aside. */
export function openSwaps(accountId: string | null): SwapRecord[] {
  return getMulti().swaps.filter((r) => r.accountId === accountId && isOpenSwap(r));
}

/* ---------------- looking ---------------- */

/** One side of a swap as its chain shows it. A chain that fails, or takes too long, comes back as 'unknown' and says why. */
async function readSide(record: SwapRecord, terms: SwapTerms, side: Side): Promise<Seen> {
  // In the demo the locks live in memory, on every network alike.
  if (record.demo) return demoLock(record.id, side);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Seen>((done) => (timer = setTimeout(() => done(unreadLock('the server took too long to answer')), PATIENCE)));
  try {
    return await Promise.race([adapterOf(terms[side].net, record.accountId).readLock(terms, side, record.coins?.[side]), late]);
  } catch (e) {
    return unreadLock((e as Error).message || 'the server did not answer');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The coins that stood behind an offer went into somebody else's lock, or back
 * to the maker. Then there is no point in waiting hours for a lock that cannot
 * come. Asked only while this wallet has nothing locked.
 */
const askedAt = new Map<string, number>();
async function wentElsewhere(terms: SwapTerms): Promise<boolean> {
  const { net } = terms.give;
  // Once a minute is enough: nothing hangs on it but somebody's patience.
  if (!terms.setAside || !isUtxo(net) || Math.abs(Date.now() - (askedAt.get(terms.hash) ?? 0)) < 60_000) return false;
  askedAt.set(terms.hash, Date.now());
  const seen = await readSetAside(utxoProviderFor(net), setAsideOf(terms), terms.setAside);
  return seen.state === 'spent' && seen.confirmations > 0 && !!seen.by && !findHtlcOutput(seen.by, utxoLock(terms, 'give'));
}

const mySide = (r: SwapRecord): Side => (r.role === 'maker' ? 'give' : 'want');
export const lastSent = (r: SwapRecord, what: SwapRecord['txs'][number]['what']) => [...r.txs].reverse().find((t) => t.what === what);

/** Reads both locks and asks the engine what to do. Returns null while an offer has no taker yet. */
export async function look(id: string): Promise<{ step: Step; view: { give: Seen; want: Seen } } | null> {
  const record = swapById(id);
  const terms = record && termsOf(record);
  if (!record || !terms) return null;
  const [give, want] = await Promise.all([readSide(record, terms, 'give'), readSide(record, terms, 'want')]);
  const view = { give, want };
  // Somebody else can pay into the address of this wallet's lock before it does. That is not this wallet's lock.
  const own = mySide(record);
  if (!record.demo && isUtxo(terms[own].net) && view[own].state === 'open' && !view[own].ok && !lastSent(record, 'lock')) view[own] = NO_LOCK;
  // What was learned is kept: where a lock sits once that is settled, and a secret once it is public.
  const shown = give.secret ?? want.secret;
  const settled = (['give', 'want'] as Side[]).filter((side) => view[side].coin && (side === own || (view[side].ok && view[side].confirmations > 0)));
  const secret = record.secret ?? (shown ? hex.encode(shown) : undefined);
  let step = nextStep(record.role, terms, view, now(), POLICY, { locked: !!lastSent(record, 'lock'), collected: !!lastSent(record, 'collect'), secret: !!secret });
  // The engine reads "no lock" as "not locked yet". When this wallet did send one, that has to be cleared up first.
  if (!record.demo && (step.do === 'lock' || (step.do === 'stop' && step.outcome === 'expired'))) {
    const text = await missingLock(record, terms, step.do === 'lock');
    if (text) step = { do: 'wait', text };
  }
  if (!record.demo && record.role === 'taker' && step.do === 'wait' && give.state === 'none' && !lastSent(record, 'lock') && (await wentElsewhere(terms))) {
    step = { do: 'stop', outcome: 'expired', text: 'The maker went with somebody else, or took the coins back. Nothing of yours was locked.' };
  }
  const moving = step.do === 'redeem' || step.do === 'refund';
  patch(id, (r) => ({
    coins: settled.reduce((all, side) => (all?.[side]?.txid === view[side].coin!.txid ? all : { ...all, [side]: view[side].coin! }), r.coins),
    ...(secret ? { secret } : {}),
    ...(moving ? {} : { trouble: undefined }),
    last: { do: step.do, text: step.text, at: Date.now(), ...('outcome' in step ? { outcome: step.outcome } : {}), ...('until' in step && step.until ? { until: step.until } : {}), ...('side' in step ? { side: step.side } : {}) },
  }));
  return { step, view };
}

/**
 * This wallet sent its lock, and the chain does not show one. Says what is
 * going on, or returns null when there is nothing on its way and the lock can
 * be made (again). Locking twice is the one mistake this must never allow.
 */
async function missingLock(record: SwapRecord, terms: SwapTerms, resend: boolean): Promise<string | null> {
  const sent = lastSent(record, 'lock');
  const side = mySide(record);
  const { net } = terms[side];
  if (!sent) return null;
  const { name } = NETS[net];
  const age = Date.now() - sent.at;
  const refund = side === 'give' ? terms.makerRefund : terms.takerRefund;
  const waiting = `Your lock has been sent. Waiting for ${name} to show it.`;
  let mined: boolean | null;
  try {
    mined = await adapterOf(net, record.accountId).isMined(sent.id);
  } catch {
    return waiting;
  }
  if (mined === false) return null; // it failed there, and nothing moved
  if (mined || age < 60_000) return waiting; // it is in a block, or was only just sent: the server is behind
  // Too late for this swap, but a lock that is out there can still get into a block, and then it has to come back.
  if (!resend) return now() < refund + 3600 ? `The lock you sent is not on ${name}, and there is no time left to start. If it still gets into a block, it comes back to you at the refund time.` : null;
  const raw = record.coins?.[side]?.raw;
  // The lock contract refuses the same lock twice, so on an EVM network a second try after a while is safe.
  if (!raw || !isUtxo(net)) return age < 2 * IN_FLIGHT ? waiting : null;
  try {
    await utxoProviderFor(net).broadcast(raw);
    return `${name} had dropped your lock, so the same transaction was sent again. Waiting for ${name} to show it.`;
  } catch (e) {
    // Refused for good means its coins went elsewhere, and this lock can never happen. Anything else: it is still on its way.
    return maybeSent(e) || /already|known|mempool/i.test((e as Error).message) || age < 2 * IN_FLIGHT ? waiting : null;
  }
}

/* ---------------- locking ---------------- */

export type LockPreview =
  | { kind: 'utxo'; id: string; side: Side; chain: UtxoChainId; plan: TxPlan<UtxoChainId> }
  /** 'approve': a first transaction that only lets the lock contract take the tokens. The lock follows. */
  | { kind: 'evm'; id: string; side: Side; stage: 'approve' | 'lock'; plan: EvmPlan };

/** Looks once more, right before a lock is built or sent: a preview can stay open for hours, and a button can be pressed twice. */
async function stillToLock(id: string): Promise<void> {
  const seen = await look(id);
  if (seen?.step.do !== 'lock') throw new Error(seen?.step.text ?? 'This swap has not been accepted yet.');
}

/** The coins a burner can spend on a Bitcoin-style chain right now, and what a signer needs with them. */
export async function coinsOn(accountId: string, chain: UtxoChainId): Promise<{ utxos: Utxo[]; feeRate: number; getRawTx: (txid: string) => Promise<string> }> {
  if (chain === 'bsty' || chain === 'btc') {
    // The home chains read their coins through the main store, with pending change and pledges already accounted for.
    await refresh(accountId, [chain]);
    return { utxos: chainData(getState(), accountId, chain).utxos, feeRate: feeRateFor(chain, 'normal', accountId), getRawTx: providerFor(chain).getRawTx };
  }
  const draft = await adapterOf(chain, accountId).buildUnsignedTx((await ensureProfile(accountId))[chain], { kind: 'coin', to: '', amount: 0n });
  if (draft.family !== 'utxo') throw new Error('Unexpected kind of network.');
  return draft;
}

/** Builds and signs this wallet's lock so it can be shown in full. Nothing is sent. */
export async function prepareLock(id: string): Promise<LockPreview> {
  const record = swapById(id);
  const terms = record && termsOf(record);
  if (!record || !terms) throw new Error('This swap has not been accepted yet.');
  await stillToLock(id);
  const side = mySide(record);
  const item = terms[side];
  await checkLockable(record.accountId, [item]);
  if (isUtxo(item.net)) {
    const chain = item.net;
    const h = utxoLock(terms, side);
    const { value } = utxoLockValue(item);
    if (record.aside) {
      // Coins set aside for this offer are the only ones its lock is ever made from. One coin, one lock.
      const { aside } = record;
      const feeRate = Math.max(CHAINS[chain].minFeeRate, (await utxoProviderFor(chain).getFees()).normal);
      const plan = await withKey(record.accountId, (key) => buildSetAsideSpend({ from: setAsideOf(offerOf(record)), coin: aside, key, feeRate, lock: { to: htlcAddress(h), amount: value } }));
      return { kind: 'utxo', id, side, chain, plan };
    }
    const { utxos, feeRate, getRawTx } = await coinsOn(record.accountId, chain);
    const carry = item.kind === 'inscription' ? utxos.find((u) => u.txid === item.coin.txid && u.vout === item.coin.vout) : undefined;
    if (item.kind === 'inscription' && !carry) throw new Error('The coin that carries the inscription is no longer in this burner.');
    const plan = await withKey(record.accountId, (key) => buildLock({ chain, key, utxos, to: htlcAddress(h), amount: item.kind === 'inscription' ? item.reserve : value, carry, feeRate, getRawTx }));
    return { kind: 'utxo', id, side, chain, plan };
  }
  if (!isEvm(item.net)) throw new Error(`${NETS[item.net].name} cannot take part in a swap yet.`);
  const lock = evmLock(terms, side);
  let allowance = lock.amount;
  const adapter = adapterOf(item.net, record.accountId) as ReturnType<typeof adapterOf> & { call?: (to: string, data: Uint8Array) => Promise<string> };
  if (lock.kind === 'erc20' && adapter.call) allowance = wordToBig(abiWords(await adapter.call(lock.token, erc20.allowance(lock.sender, lock.contract)))[0] ?? new Uint8Array(32));
  const calls = lockCalls(lock, allowance);
  const plan = await planEvm(record.accountId, item.net, { kind: 'call', call: calls[0] });
  return { kind: 'evm', id, side, stage: calls.length > 1 ? 'approve' : 'lock', plan };
}

/** Broadcasts a lock exactly as previewed. After an approval, call prepareLock again for the lock itself. */
export async function sendLock(p: LockPreview): Promise<string> {
  // The page looks at the chains every few seconds by itself. Let that finish; only a second press is refused.
  for (let other = busy.get(p.id); other; other = busy.get(p.id)) {
    if (other.locking) throw new Error('This is being sent already.');
    await other.over;
  }
  return alone(p.id, true, async () => {
    await stillToLock(p.id);
    const record = swapById(p.id)!;
    const terms = termsOf(record)!;
    const item = terms[p.side];
    const what = p.kind === 'evm' && p.stage === 'approve' ? 'approve' : 'lock';
    let txid = p.kind === 'utxo' ? p.plan.txid : p.plan.signed.hash;
    try {
      if (p.kind === 'evm') txid = await sendEvm(p.plan);
      else if (p.chain === 'bsty' || p.chain === 'btc') txid = await sendPlan(p.plan as TxPlan, { accountId: record.accountId, label: 'Locked for a swap', kind: item.kind === 'inscription' ? 'ordinal-sent' : 'sent' });
      else txid = (await utxoProviderFor(p.chain).broadcast(p.plan.hex)) || p.plan.txid;
    } catch (e) {
      // No answer is not a no. The lock is noted as sent, so it is looked for and never made a second time.
      if (what !== 'lock' || !maybeSent(e)) throw e;
    }
    patch(p.id, (r) => ({
      txs: [...r.txs, { what, net: item.net, id: txid, at: Date.now() }],
      // The builder always puts the lock first (core/tx.ts buildLock).
      ...(p.kind === 'utxo' ? { coins: { ...r.coins, [p.side]: { txid, vout: 0, value: p.plan.outputs[0].value, raw: p.plan.hex } } } : {}),
    }));
    if (what === 'approve') await waitMined(record.accountId, item.net, txid);
    markUsed(record.accountId);
    if (record.demo && what === 'lock') demoAfterLock(record, terms, p.side);
    return txid;
  });
}

/* ---------------- collecting and refunding ---------------- */

/**
 * Does what the engine says when that is collecting or refunding. Returns
 * true when a transaction went out. Both only ever pay this burner, so they
 * need no prompt; the lock was the decision. What goes wrong is kept with the
 * swap, so the screen can say it, and is tried again on the next round.
 */
export async function act(id: string): Promise<boolean> {
  if (busy.has(id)) return false;
  return alone(id, false, async () => {
    const seen = await look(id);
    if (!seen || (seen.step.do !== 'redeem' && seen.step.do !== 'refund')) return false;
    try {
      const sent = await settle(swapById(id)!, seen.step, seen.view);
      patch(id, { trouble: undefined });
      return sent;
    } catch (e) {
      patch(id, { trouble: inWords(e as Error) });
      throw e;
    }
  });
}

/** Networks compare a refund time with the middle of their last eleven blocks, which runs behind the clock on the wall. */
const inWords = (e: Error) => (/non-?final|locktime/i.test(e.message) ? 'The refund time has passed, but the network goes by the time of its last blocks and is a little behind. The wallet keeps trying until it agrees.' : (e.message || 'It did not work').replace(/([^.!?])$/, '$1.'));

async function settle(record: SwapRecord, step: Extract<Step, { do: 'redeem' | 'refund' }>, view: { give: Seen; want: Seen }): Promise<boolean> {
  const terms = termsOf(record)!;
  const item = terms[step.side];
  const what = step.do === 'redeem' ? 'collect' : 'refund';
  // Sent already, and the chain does not show it yet? Then it is on its way, and a second one would only cost a fee.
  const before = lastSent(record, what);
  if (before && !record.demo && Date.now() - before.at < IN_FLIGHT) {
    const mined = await adapterOf(item.net, record.accountId).isMined(before.id).catch(() => null);
    if (mined !== false || Date.now() - before.at < 120_000) {
      patch(record.id, (r) => ({ last: { ...r.last!, do: 'wait', text: `${what === 'collect' ? 'Your side is on its way to you' : 'Your lock is on its way back'}. Waiting for ${NETS[item.net].name} to include it in a block.` } }));
      return false;
    }
  }
  let secret: Uint8Array | null = null;
  if (step.do === 'redeem') {
    secret = record.role === 'maker' ? await withKey(record.accountId, ({ priv }) => deriveSwapSecret(priv, hexToBytes(record.nonce!))) : (view.want.secret ?? (record.secret ? hexToBytes(record.secret) : null));
    if (!secret) throw new Error('The secret has not been read from the chain yet.');
  }
  let txid: string;
  let note = '';
  const sent = async (id: string, job: Promise<string>) => {
    try {
      return (await job) || id;
    } catch (e) {
      if (!maybeSent(e)) throw e;
      return id; // no answer: looked for before anything is sent again
    }
  };
  if (record.demo) txid = demoAct(record, terms, step.do, step.side, secret);
  else if (isUtxo(item.net)) {
    const chain = item.net;
    const coin = view[step.side].coin;
    if (!coin) throw new Error(`${CHAINS[chain].name} did not say which coin the lock is.`);
    const provider = utxoProviderFor(chain);
    const fees = await provider.getFees();
    const account = getState().accounts.find((a) => a.id === record.accountId)!;
    const to = defaultAddress(hexToBytes(account.pub), chain).address;
    const { keep } = utxoLockValue(item);
    const spend = await withKey(record.accountId, (key) => {
      const base = { htlc: utxoLock(terms, step.side), coin, key, to, feeRate: Math.max(CHAINS[chain].minFeeRate, step.do === 'redeem' ? fees.fast : fees.normal), keep, capFee: true };
      return step.do === 'redeem' ? buildRedeem({ ...base, secret: secret! }) : buildRefund(base);
    });
    if (spend.capped) note = ' Fees are high right now, and the lock only pays for a slower one, so this can take a while.';
    txid = await sent(spend.txid, provider.broadcast(spend.hex));
    if (chain === 'bsty' || chain === 'btc') setTimeout(() => void refresh(record.accountId, [chain], { force: true }), 2500);
    else setTimeout(() => void refreshNet(record.accountId, chain), 2500);
  } else {
    const lock = evmLock(terms, step.side);
    const call = step.do === 'redeem' ? redeemCall(lock.contract, evmLockId(lock), secret!) : refundCall(lock.contract, evmLockId(lock));
    const plan = await planEvm(record.accountId, item.net as EvmNetId, { kind: 'call', call });
    txid = await sent(plan.signed.hash, sendEvm(plan));
  }
  patch(record.id, (r) => ({ txs: [...r.txs, { what, net: item.net, id: txid, at: Date.now() }], last: { ...r.last!, text: r.last!.text + note } }));
  markUsed(record.accountId);
  toast(step.do === 'redeem' ? `Collected ${describeItem(item)}` : `Took back ${describeItem(item)}`, 'success');
  return true;
}

/**
 * Moves every open swap along, whichever screen is showing. A swap needs this
 * most when nobody is looking at it: once the secret is out, collecting has a
 * deadline.
 */
export async function tendSwaps(): Promise<void> {
  const { phase, settings, accounts } = getState();
  if (phase !== 'ready' || settings.demo || settings.localOnly) return;
  for (const r of getMulti().swaps) {
    if (!r.terms || r.demo || r.last?.do === 'stop' || !lastSent(r, 'lock') || !accounts.some((a) => a.id === r.accountId)) continue;
    await act(r.id).catch(() => false); // kept with the swap as `trouble`
  }
}

/** Starts that, once a minute. The open swap's own page looks more often. */
export function startSwaps(): void {
  let running = false;
  const round = () => {
    if (running) return;
    running = true;
    void tendSwaps().finally(() => (running = false));
  };
  setInterval(round, 60_000);
  window.addEventListener('online', () => setTimeout(round, 800));
  round();
}

/* ---------------- the lock contract ---------------- */

/** Builds and signs the transaction that creates the lock contract on a network. Shown before it is sent. */
export function prepareDeploy(net: EvmNetId): Promise<EvmPlan> {
  return planEvm(requireActive().id, net, { kind: 'deploy', data: deployData() });
}

/** Sends it, waits for it, checks that the code on chain is the reviewed contract, and remembers the address. */
export async function finishDeploy(plan: EvmPlan): Promise<string> {
  const txid = await sendEvm(plan);
  await waitMined(plan.accountId, plan.net, txid);
  const address = contractAddress(plan.from, plan.tx.nonce);
  const adapter = adapterOf(plan.net, plan.accountId) as ReturnType<typeof adapterOf> & { rpc?: <T>(m: string, p: unknown[]) => Promise<T> };
  if (adapter.rpc && !isBurnerHtlc(await adapter.rpc<string>('eth_getCode', [address, 'latest']))) throw new Error('The contract was created, but its code is not what was expected. It was not saved.');
  setMulti((s) => ({ contracts: { ...s.contracts, [plan.net]: address } }));
  return address;
}

/** Uses a lock contract somebody else deployed, after checking its code. */
export async function adoptContract(net: EvmNetId, address: string): Promise<void> {
  const adapter = adapterOf(net, requireActive().id) as ReturnType<typeof adapterOf> & { rpc?: <T>(m: string, p: unknown[]) => Promise<T> };
  if (!adapter.rpc || !isBurnerHtlc(await adapter.rpc<string>('eth_getCode', [address, 'latest']))) throw new Error(`The code at that address on ${NETS[net].name} is not the swap lock contract.`);
  setMulti((s) => ({ contracts: { ...s.contracts, [net]: address } }));
}

/* ---------------- the demo's made-up counterparty ---------------- */

const OPEN: LockView = { state: 'open', ok: true, confirmations: 99 };

function demoAccept(id: string): void {
  const record = swapById(id);
  if (!record || record.terms) return;
  const offer = offerOf(record);
  const stranger = randomBytes(32);
  const who = (net: NetId) => (isUtxo(net) ? hex.encode(publicKey(stranger)) : evmAddressOf(secp256k1.utils.randomSecretKey()));
  try {
    patch(id, { terms: encodeTerms(acceptOffer(offer, { give: who(offer.give.net), want: who(offer.want.net) }, now())) });
    toast('Someone in the demo took your offer', 'success');
  } catch {
    /* the offer expired while the demo was idle */
  }
}

function demoAfterLock(record: SwapRecord, terms: SwapTerms, side: Side): void {
  const item = terms[side];
  const me = getMulti().profiles[record.accountId];
  // The demo chains do not run contracts: say here what the lock took.
  if (item.kind === 'token') demoCredit(item.net, me[item.net], assetsOn(item.net).find((a) => a.contract?.toLowerCase() === item.contract.toLowerCase())?.id ?? '', -item.amount);
  if (item.kind === 'nft') demoSetNftOwner(item.tokenId, 'locked');
  demoSetLock(record.id, side, OPEN);
  // A made-up taker follows with their own lock. A made-up maker has locked already, and collects, which shows the secret.
  const secret = demoSecretOf(record.id);
  if (record.role === 'taker' && secret) setTimeout(() => demoSetLock(record.id, 'want', { state: 'redeemed', ok: true, confirmations: 1, secret }), 2600);
  else setTimeout(() => demoSetLock(record.id, side === 'give' ? 'want' : 'give', OPEN), 2600);
}

function demoAct(record: SwapRecord, terms: SwapTerms, what: 'redeem' | 'refund', side: Side, secret: Uint8Array | null | undefined): string {
  const item = terms[side];
  const me = getMulti().profiles[record.accountId];
  const account = getState().accounts.find((a) => a.id === record.accountId)!;
  if (item.kind === 'coin' && (item.net === 'bsty' || item.net === 'btc')) demoFaucet(item.net, defaultAddress(hexToBytes(account.pub), item.net).address, Number(item.amount));
  else if (item.kind === 'coin') demoCredit(item.net, me[item.net], item.net, item.amount);
  else if (item.kind === 'token') demoCredit(item.net, me[item.net], assetsOn(item.net).find((a) => a.contract?.toLowerCase() === item.contract.toLowerCase())?.id ?? '', item.amount);
  else if (item.kind === 'nft') {
    demoSetNftOwner(item.tokenId, me[item.net]);
    setMulti((s) => ({ tracked: { ...s.tracked, [record.accountId]: [...(s.tracked[record.accountId] ?? []), { net: item.net, kind: 'erc721' as const, contract: item.contract, tokenId: item.tokenId.toString() }] } }));
  }
  demoSetLock(record.id, side, what === 'redeem' ? { state: 'redeemed', ok: true, confirmations: 1, secret: secret! } : { state: 'refunded', ok: true, confirmations: 1 });
  // Seeing the secret, the other side collects too.
  if (what === 'redeem') setTimeout(() => demoLock(record.id, 'give').state === 'open' && demoSetLock(record.id, 'give', { state: 'redeemed', ok: true, confirmations: 1, secret: secret! }), 2200);
  if (item.net === 'bsty' || item.net === 'btc') setTimeout(() => void refresh(record.accountId, [item.net as ChainId], { force: true }), 600);
  else void refreshNet(record.accountId, item.net);
  return 'demo-' + hex.encode(randomBytes(8));
}
