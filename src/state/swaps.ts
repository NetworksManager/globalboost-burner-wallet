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
 *
 * A record holds the offer or terms as text, the nonce the maker's secret is
 * derived from, and the ids of what was sent. No secret is stored. Everything
 * else is read from the chains each time, so a reload loses nothing.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { providerFor, utxoProviderFor } from '../chain';
import { demoFaucet } from '../chain/demo';
import { DEMO_NFT, demoCredit, demoLock, demoSetLock, demoSetNftOwner } from '../chain/demo-multi';
import { assetsOn, formatUnits, isEvm, isUtxo, NETS, type EvmNetId, type NetId } from '../core/assets';
import { randomBytes } from '../core/crypto';
import { deriveSwapSecret } from '../core/derive';
import { abiWords, contractAddress, erc20, evmAddressOf, wordToBig } from '../core/evm';
import { defaultAddress, hexToBytes, publicKey } from '../core/keys';
import { CHAINS, type ChainId, type UtxoChainId } from '../core/networks';
import { nextStep, type LockView, type Outcome, type Role, type Step, type SwapView } from '../core/swap/engine';
import { deployData, evmLockId, isBurnerHtlc, lockCalls, redeemCall, refundCall } from '../core/swap/htlc-evm';
import { buildRedeem, buildRefund, htlcAddress, suggestedReserve, type HtlcCoin } from '../core/swap/htlc-utxo';
import { acceptOffer, decodeOffer, decodeTerms, encodeOffer, encodeTerms, evmLock, hashOfSecret, offerProblem, POLICY, storedOffer, storedTerms, termsMatchOffer, utxoLock, utxoLockValue, type Party, type Side, type SwapItem, type SwapOffer, type SwapTerms } from '../core/swap/terms';
import { buildLock, type TxPlan } from '../core/tx';
import { feeRateFor, refresh, requireActive, sendPlan, withKey } from './actions';
import { adapterOf, ensureProfile, getMulti, markUsed, planEvm, refreshNet, sendEvm, setMulti, waitMined, type EvmPlan } from './multi';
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
  /** What this wallet sent for the swap. */
  txs: { what: 'approve' | 'lock' | 'collect' | 'refund'; net: NetId; id: string; at: number }[];
  /** Made-up counterparty, demo data only. */
  demo?: boolean;
}

const now = () => Math.floor(Date.now() / 1000);
const isDemo = () => getState().settings.demo;
const views = new Map<string, { give: LockView & { coin?: HtlcCoin }; want: LockView & { coin?: HtlcCoin } }>();

const patch = (id: string, p: Partial<SwapRecord> | ((r: SwapRecord) => Partial<SwapRecord>)) => setMulti((s) => ({ swaps: s.swaps.map((r) => (r.id === id ? { ...r, ...(typeof p === 'function' ? p(r) : p) } : r)) }));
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

export async function makeOffer(input: { give: SwapItem; want: SwapItem; takerWindow?: number; gap?: number; validFor?: number }): Promise<SwapRecord> {
  const account = requireActive();
  const nonce = randomBytes(16);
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
  const record: SwapRecord = { id: hash, accountId: account.id, role: 'maker', offer: encodeOffer(offer), nonce: hex.encode(nonce), createdAt: Date.now(), txs: [], ...(isDemo() ? { demo: true } : {}) };
  setMulti((s) => ({ swaps: [record, ...s.swaps].slice(0, 60) }));
  if (isDemo()) setTimeout(() => demoAccept(record.id), 1400);
  return record;
}

/** Reads an offer somebody sent, for the preview. Throws with a message that can be shown. */
export const readOffer = (text: string): SwapOffer => decodeOffer(text, now());

/** Accepts an offer with the active burner. The terms in the result go back to the maker. */
export async function acceptSwap(offerText: string): Promise<SwapRecord> {
  if (isDemo()) throw new Error('In the demo, make an offer and a made-up person takes it.');
  const account = requireActive();
  const offer = readOffer(offerText);
  if (swapById(offer.hash)) throw new Error('This offer is already one of your swaps.');
  const taker: Party = { give: await identity(account.id, offer.give.net), want: await identity(account.id, offer.want.net) };
  const terms = acceptOffer(offer, taker, now());
  const record: SwapRecord = { id: offer.hash, accountId: account.id, role: 'taker', offer: offerText.trim(), terms: encodeTerms(terms), createdAt: Date.now(), txs: [] };
  setMulti((s) => ({ swaps: [record, ...s.swaps].slice(0, 60) }));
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
  setMulti((s) => ({ swaps: s.swaps.filter((r) => r.id !== id) }));
  views.delete(id);
}

/** Swaps of a burner that still have something locked or still need this wallet to act. */
export function openSwaps(accountId: string | null): SwapRecord[] {
  return getMulti().swaps.filter((r) => r.accountId === accountId && r.last?.do !== 'stop' && r.txs.some((t) => t.what === 'lock'));
}

/* ---------------- looking ---------------- */

/** Reads both locks and asks the engine what to do. Returns null while an offer has no taker yet. */
export async function look(id: string): Promise<{ step: Step; view: SwapView } | null> {
  const record = swapById(id);
  const terms = record && termsOf(record);
  if (!record || !terms) return null;
  // In the demo the locks live in memory, on every network alike.
  const [give, want] = await Promise.all((['give', 'want'] as Side[]).map((side) => (record.demo ? demoLock(id, side) : adapterOf(terms[side].net, record.accountId).readLock(terms, side))));
  const view = { give, want };
  views.set(id, view);
  const step = nextStep(record.role, terms, view, now());
  patch(id, { last: { do: step.do, text: step.text, at: Date.now(), ...('outcome' in step ? { outcome: step.outcome } : {}), ...('until' in step && step.until ? { until: step.until } : {}), ...('side' in step ? { side: step.side } : {}) } });
  return { step, view };
}

/* ---------------- locking ---------------- */

export type LockPreview =
  | { kind: 'utxo'; id: string; side: Side; chain: UtxoChainId; plan: TxPlan<UtxoChainId> }
  /** 'approve': a first transaction that only lets the lock contract take the tokens. The lock follows. */
  | { kind: 'evm'; id: string; side: Side; stage: 'approve' | 'lock'; plan: EvmPlan };

/** Builds and signs this wallet's lock so it can be shown in full. Nothing is sent. */
export async function prepareLock(id: string): Promise<LockPreview> {
  const record = swapById(id);
  const terms = record && termsOf(record);
  if (!record || !terms) throw new Error('This swap has not been accepted yet.');
  const side: Side = record.role === 'maker' ? 'give' : 'want';
  const item = terms[side];
  if (isUtxo(item.net)) {
    const chain = item.net;
    const h = utxoLock(terms, side);
    const { value } = utxoLockValue(item);
    let utxos, feeRate: number, getRawTx: (txid: string) => Promise<string>;
    if (chain === 'bsty' || chain === 'btc') {
      // The home chains read their coins through the main store, with pending change and pledges already accounted for.
      await refresh(record.accountId, [chain]);
      utxos = chainData(getState(), record.accountId, chain).utxos;
      feeRate = feeRateFor(chain, 'normal', record.accountId);
      getRawTx = providerFor(chain).getRawTx;
    } else {
      const draft = await adapterOf(chain, record.accountId).buildUnsignedTx((await ensureProfile(record.accountId))[chain], { kind: 'coin', to: '', amount: 0n });
      if (draft.family !== 'utxo') throw new Error('Unexpected kind of network.');
      ({ utxos, feeRate, getRawTx } = draft);
    }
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
  const record = swapById(p.id)!;
  const terms = termsOf(record)!;
  const item = terms[p.side];
  let txid: string;
  if (p.kind === 'utxo') {
    if (p.chain === 'bsty' || p.chain === 'btc') txid = await sendPlan(p.plan as TxPlan, { accountId: record.accountId, label: 'Locked for a swap', kind: item.kind === 'inscription' ? 'ordinal-sent' : 'sent' });
    else txid = (await utxoProviderFor(p.chain).broadcast(p.plan.hex)) || p.plan.txid;
  } else {
    txid = await sendEvm(p.plan);
    if (p.stage === 'approve') await waitMined(record.accountId, item.net, txid);
  }
  const what = p.kind === 'evm' && p.stage === 'approve' ? 'approve' : 'lock';
  patch(p.id, (r) => ({ txs: [...r.txs, { what, net: item.net, id: txid, at: Date.now() }] }));
  markUsed(record.accountId);
  if (record.demo && what === 'lock') demoAfterLock(record, terms, p.side);
  return txid;
}

/* ---------------- collecting and refunding ---------------- */

/**
 * Does what the engine says when that is collecting or refunding. Returns
 * true when a transaction went out. Both only ever pay this burner, so they
 * need no prompt; the lock was the decision.
 */
export async function act(id: string): Promise<boolean> {
  const seen = await look(id);
  const record = swapById(id);
  const terms = record && termsOf(record);
  if (!seen || !record || !terms || (seen.step.do !== 'redeem' && seen.step.do !== 'refund')) return false;
  const { step } = seen;
  const item = terms[step.side];
  const view = views.get(id)![step.side];
  const secret = step.do === 'redeem' ? (record.role === 'maker' ? await withKey(record.accountId, ({ priv }) => deriveSwapSecret(priv, hexToBytes(record.nonce!))) : seen.view.want.secret) : null;
  if (step.do === 'redeem' && !secret) return false;
  let txid: string;
  if (record.demo) txid = demoAct(record, terms, step.do, step.side, secret);
  else if (isUtxo(item.net)) {
    const chain = item.net;
    if (!view.coin) return false;
    const provider = utxoProviderFor(chain);
    const fees = await provider.getFees();
    const account = getState().accounts.find((a) => a.id === record.accountId)!;
    const to = defaultAddress(hexToBytes(account.pub), chain).address;
    const { keep } = utxoLockValue(item);
    const spend = await withKey(record.accountId, (key) => {
      const base = { htlc: utxoLock(terms, step.side), coin: view.coin!, key, to, feeRate: Math.max(CHAINS[chain].minFeeRate, step.do === 'redeem' ? fees.fast : fees.normal), keep };
      return step.do === 'redeem' ? buildRedeem({ ...base, secret: secret! }) : buildRefund(base);
    });
    txid = (await provider.broadcast(spend.hex)) || spend.txid;
    if (chain === 'bsty' || chain === 'btc') setTimeout(() => void refresh(record.accountId, [chain], { force: true }), 2500);
    else setTimeout(() => void refreshNet(record.accountId, chain), 2500);
  } else {
    const lock = evmLock(terms, step.side);
    const call = step.do === 'redeem' ? redeemCall(lock.contract, evmLockId(lock), secret!) : refundCall(lock.contract, evmLockId(lock));
    txid = await sendEvm(await planEvm(record.accountId, item.net as EvmNetId, { kind: 'call', call }));
  }
  patch(id, (r) => ({ txs: [...r.txs, { what: step.do === 'redeem' ? 'collect' : 'refund', net: item.net, id: txid, at: Date.now() }] }));
  markUsed(record.accountId);
  toast(step.do === 'redeem' ? `Collected ${describeItem(item)}` : `Took back ${describeItem(item)}`, 'success');
  return true;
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
  setTimeout(() => demoSetLock(record.id, side === 'give' ? 'want' : 'give', OPEN), 2600);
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
