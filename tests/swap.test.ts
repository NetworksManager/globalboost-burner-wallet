import { beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { compile, type Compiled } from '../scripts/compile-contracts.mjs';
import { deriveSecp, deriveSwapSecret } from '../src/core/derive';
import { abiWords, callData, erc20, erc721, evmAddressOf, signEvmTx, unhex, wordToAddress, wordToBig } from '../src/core/evm';
import { defaultAddress, parseAddress, publicKey } from '../src/core/keys';
import { comeBackBy, nextStep, NO_LOCK, type LockView, type Role, type Step, type SwapView } from '../src/core/swap/engine';
import { deployData, evmLockId, isBurnerHtlc, lockCalls, lockProblem, parseLock, readLockCall, redeemCall, refundCall, type EvmCall } from '../src/core/swap/htlc-evm';
import { buildRedeem, buildRefund, carriesFirstInput, htlcAddress, utxoLockView, type HtlcCoin, type SeenTx } from '../src/core/swap/htlc-utxo';
import { acceptOffer, decodeOffer, decodeTerms, encodeOffer, encodeTerms, evmLock, hashOfSecret, offerProblem, POLICY, termsMatchOffer, termsProblem, utxoLock, utxoLockValue, type Side, type SwapOffer, type SwapTerms } from '../src/core/swap/terms';
import { buildLock, type KeyPair, type Utxo } from '../src/core/tx';
import { EvmChain } from './helpers/evm-chain';
import { UtxoChain } from './helpers/utxo-chain';

const H = 3600;
const T0 = 1_800_000_000;
const root = (name: string) => sha256(new TextEncoder().encode(name));
const pairOf = (r: Uint8Array): KeyPair => ({ priv: r, pub: publicKey(r) });

/** A burner as the swap sees it: one secret, a Bitcoin-family key and an EVM key. */
function burner(name: string) {
  const r = root(name);
  const evm = deriveSecp(r, 'evm');
  return { root: r, key: pairOf(r), pub: hex.encode(publicKey(r)), evm, address: evmAddressOf(evm) };
}
const maker = burner('maker burner');
const taker = burner('taker burner');
const CONTRACT = '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf';
const nonce = new Uint8Array(16).fill(7);
const secret = deriveSwapSecret(maker.root, nonce);

const offer = (over: Partial<SwapOffer> = {}): SwapOffer => ({
  v: 1,
  hash: hashOfSecret(secret),
  give: { kind: 'coin', net: 'bsty', amount: 50_00000000n },
  want: { kind: 'coin', net: 'eth', amount: 10n ** 16n },
  maker: { give: maker.pub, want: maker.address },
  contracts: { eth: CONTRACT },
  takerWindow: 12 * H,
  gap: 12 * H,
  expires: T0 + H,
  ...over,
});
const takerParty = { give: taker.pub, want: taker.address };

describe('offers and terms', () => {
  it('derives the same swap secret again from the burner and the stored nonce, and nothing else gives it', () => {
    expect(deriveSwapSecret(maker.root, nonce)).toEqual(secret);
    expect(deriveSwapSecret(maker.root, new Uint8Array(16).fill(8))).not.toEqual(secret);
    expect(deriveSwapSecret(taker.root, nonce)).not.toEqual(secret);
    expect(() => deriveSwapSecret(maker.root, new Uint8Array(8))).toThrow();
  });

  it('turns an offer into terms with the earlier refund for the taker and the later one for the maker', () => {
    const t = acceptOffer(offer(), takerParty, T0);
    expect(t.takerRefund).toBe(T0 + 12 * H);
    expect(t.makerRefund).toBe(T0 + 24 * H);
    expect(termsProblem(t, T0)).toBeNull();
    expect(termsMatchOffer(t, offer())).toBe(true);
  });

  it('survives the trip through a link unchanged, big numbers included', () => {
    const o = offer({ want: { kind: 'token', net: 'eth', contract: '0xdAC17F958D2ee523a2206206994597C13D831ec7', amount: 123456789012345678901234567890n } });
    expect(decodeOffer(encodeOffer(o), T0)).toEqual(o);
    const t = acceptOffer(o, takerParty, T0);
    expect(decodeTerms(encodeTerms(t), T0)).toEqual(t);
    expect(encodeTerms(decodeTerms(encodeTerms(t), T0))).toBe(encodeTerms(t));
  });

  it('notices when an accepted swap is not the offer that was made', () => {
    const t = acceptOffer(offer(), takerParty, T0);
    expect(termsMatchOffer({ ...t, want: { kind: 'coin', net: 'eth', amount: 1n } }, offer())).toBe(false);
    expect(termsMatchOffer({ ...t, maker: { ...t.maker, want: taker.address } }, offer())).toBe(false);
    expect(termsMatchOffer({ ...t, contracts: { eth: taker.address } }, offer())).toBe(false);
    // Refund times that were stretched or squeezed are caught by the terms check.
    expect(termsProblem({ ...t, makerRefund: t.makerRefund - H }, T0)).toMatch(/do not match/);
    expect(termsProblem({ ...t, takerRefund: t.takerRefund + 10 * H, makerRefund: t.makerRefund + 10 * H }, T0)).toMatch(/further ahead/);
  });

  it('refuses offers that are unsafe, unreadable or impossible', () => {
    const bad = (over: Partial<SwapOffer>) => offerProblem(offer(over), T0);
    expect(bad({ gap: 2 * H })).toMatch(/too close/);
    expect(bad({ takerWindow: 2 * H })).toMatch(/too little time/);
    expect(bad({ takerWindow: 5 * 86400, gap: 5 * 86400 })).toMatch(/too long/);
    expect(bad({ expires: T0 })).toMatch(/expired/);
    expect(bad({ hash: 'zz' })).toMatch(/hash/);
    expect(bad({ contracts: {} })).toMatch(/lock contract/);
    expect(bad({ maker: { give: maker.address, want: maker.address } })).toMatch(/keys or addresses/);
    expect(bad({ give: { kind: 'coin', net: 'bsty', amount: 0n } })).toMatch(/amount/);
    expect(bad({ give: { kind: 'coin', net: 'sol', amount: 5n } })).toMatch(/cannot take part/);
    expect(bad({ give: { kind: 'coin', net: 'xmr', amount: 5n } })).toMatch(/cannot take part/);
    expect(bad({ want: { kind: 'nft', net: 'eth', contract: '0x1234', tokenId: 1n } })).toMatch(/contract address/);
    expect(bad({ give: { kind: 'inscription', net: 'bsty', id: 'nope', coin: { txid: 'a'.repeat(64), vout: 0, value: 10_000 }, reserve: 900 } })).toMatch(/inscription id/);
    expect(() => decodeOffer('hello', T0)).toThrow('That is not a swap offer.');
    expect(() => decodeOffer(encodeTerms(acceptOffer(offer(), takerParty, T0)), T0)).toThrow('That is not a swap offer.');
    expect(() => decodeOffer('o' + 'A'.repeat(5000), T0)).toThrow();
    expect(() => acceptOffer(offer(), { give: maker.pub, want: taker.address }, T0)).toThrow(/same key/);
  });

  it('builds the two locks from the terms, each paying the right side at the right time', () => {
    const t = acceptOffer(offer(), takerParty, T0);
    const give = utxoLock(t, 'give');
    expect(hex.encode(give.sender)).toBe(maker.pub);
    expect(hex.encode(give.recipient)).toBe(taker.pub);
    expect(give.locktime).toBe(t.makerRefund);
    const want = evmLock(t, 'want');
    expect(want).toMatchObject({ sender: taker.address, recipient: maker.address, timelock: t.takerRefund, kind: 'native', amount: 10n ** 16n, chainId: 1, contract: CONTRACT });
    expect(() => utxoLock(t, 'want')).toThrow();
    expect(() => evmLock(t, 'give')).toThrow();
    expect(utxoLockValue(t.give)).toEqual({ value: 50_00000000, keep: 0 });
    expect(utxoLockValue({ kind: 'inscription', net: 'bsty', id: 'a'.repeat(64) + 'i0', coin: { txid: 'a'.repeat(64), vout: 0, value: 10_000 }, reserve: 900 })).toEqual({ value: 10_900, keep: 10_000 });
  });
});

describe('what to do next', () => {
  const t = acceptOffer(offer(), takerParty, T0);
  const open = (confirmations = 99): LockView => ({ state: 'open', ok: true, confirmations });
  const view = (give: LockView, want: LockView): SwapView => ({ give, want });
  const step = (role: Role, v: SwapView, now = T0 + 60): Step => nextStep(role, t, v, now);
  const none = NO_LOCK;
  const redeemed: LockView = { state: 'redeemed', ok: true, confirmations: 1, secret };
  const refunded: LockView = { state: 'refunded', ok: true, confirmations: 1 };

  it('walks the maker through a swap that goes well', () => {
    expect(step('maker', view(none, none))).toMatchObject({ do: 'lock', side: 'give' });
    expect(step('maker', view(open(), none))).toMatchObject({ do: 'wait' });
    expect(step('maker', view(open(), open(0)))).toMatchObject({ do: 'wait' });
    expect(step('maker', view(open(), open()))).toMatchObject({ do: 'redeem', side: 'want', urgent: false });
    expect(step('maker', view(open(), redeemed))).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(step('maker', view(redeemed, redeemed))).toMatchObject({ do: 'stop', outcome: 'swapped' });
  });

  it('walks the taker through a swap that goes well', () => {
    expect(step('taker', view(none, none))).toMatchObject({ do: 'wait' });
    expect(step('taker', view(open(1), none))).toMatchObject({ do: 'wait' }); // GlobalBoost: three confirmations first
    expect(step('taker', view(open(3), none))).toMatchObject({ do: 'lock', side: 'want' });
    expect(step('taker', view(open(), open()))).toMatchObject({ do: 'wait' });
    expect(step('taker', view(open(), redeemed))).toMatchObject({ do: 'redeem', side: 'give', urgent: true });
    expect(step('taker', view(redeemed, redeemed))).toMatchObject({ do: 'stop', outcome: 'swapped' });
  });

  it('never has the taker lock against a lock that is missing, wrong or unconfirmed', () => {
    expect(step('taker', view({ state: 'open', ok: false, problem: 'it holds less than agreed', confirmations: 99 }, none)).do).toBe('wait');
    expect(step('taker', view(refunded, none))).toMatchObject({ do: 'stop', outcome: 'expired' });
    // Too late to be safe: the taker's own refund is less than three hours away.
    expect(step('taker', view(open(), none), t.takerRefund - POLICY.minTakerWindow + 1)).toMatchObject({ do: 'stop', outcome: 'expired' });
    // Terms with refund times too close together are refused even if they got this far.
    expect(nextStep('taker', { ...t, makerRefund: t.takerRefund + H }, view(open(), none), T0 + 60)).toMatchObject({ do: 'stop', outcome: 'expired' });
  });

  it('never has the maker show the secret too close to the taker’s refund time, or to a lock that is wrong', () => {
    const late = t.takerRefund - POLICY.revealMargin + 1;
    expect(step('maker', view(open(), open()), late).do).toBe('wait');
    expect(step('maker', view(open(), open()), late - 2)).toMatchObject({ do: 'redeem', side: 'want' });
    expect(step('maker', view(open(), { state: 'open', ok: false, problem: 'x', confirmations: 99 })).do).toBe('wait');
    // Not started in time: nothing gets locked at all.
    expect(step('maker', view(none, none), t.takerRefund - H)).toMatchObject({ do: 'stop', outcome: 'expired' });
  });

  it('refunds each side at its own time when the other side goes quiet', () => {
    expect(step('maker', view(open(), none), t.makerRefund - 1).do).toBe('wait');
    expect(step('maker', view(open(), none), t.makerRefund)).toMatchObject({ do: 'refund', side: 'give' });
    expect(step('maker', view(refunded, none), t.makerRefund + 1)).toMatchObject({ do: 'stop', outcome: 'refunded' });
    expect(step('taker', view(open(), open()), t.takerRefund - 1).do).toBe('wait');
    expect(step('taker', view(open(), open()), t.takerRefund)).toMatchObject({ do: 'refund', side: 'want' });
    expect(step('taker', view(open(), refunded), t.takerRefund + 1)).toMatchObject({ do: 'stop', outcome: 'refunded' });
    // The maker whose taker refunded waits for their own time, then refunds too.
    expect(step('maker', view(open(), refunded), t.takerRefund + 1).do).toBe('wait');
    expect(step('maker', view(open(), refunded), t.makerRefund)).toMatchObject({ do: 'refund', side: 'give' });
  });

  it('never takes a lock back once this side has been paid', () => {
    // Long after every refund time, a maker who collected still does not touch their own lock.
    expect(step('maker', view(open(), redeemed), t.makerRefund + 99 * H)).toMatchObject({ do: 'stop', outcome: 'swapped' });
  });

  it('uses a secret the moment it is public, and says plainly when it was too late', () => {
    // The taker comes back after the maker's refund time: still collects if the lock is there...
    expect(step('taker', view(open(), redeemed), t.makerRefund + H)).toMatchObject({ do: 'redeem', side: 'give', urgent: true });
    // ...and is told the truth if it is not.
    expect(step('taker', view(refunded, redeemed), t.makerRefund + H)).toMatchObject({ do: 'stop', outcome: 'lost' });
    // A maker whose lock was collected collects theirs at once, whatever the clock says.
    expect(step('maker', view(redeemed, open()), t.takerRefund - 60)).toMatchObject({ do: 'redeem', side: 'want', urgent: true });
  });

  it('knows by when each side has to be back', () => {
    expect(comeBackBy('maker', t, view(open(), open()))).toBe(t.takerRefund);
    expect(comeBackBy('taker', t, view(open(), open()))).toBe(t.makerRefund);
    expect(comeBackBy('taker', t, view(open(), none))).toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------
 * End to end. Two burners, a Bitcoin-style ledger and a real EVM, both in memory. Each side
 * only ever does what nextStep says, and reads the other side's lock from the chain.
 * ------------------------------------------------------------------------------------------ */

let built: Record<string, Compiled>;
beforeAll(() => {
  built = compile(true);
}, 60_000);

const ETH = 10n ** 18n;

async function world() {
  const btcLike = new UtxoChain();
  const evm = await EvmChain.start(1);
  btcLike.now = evm.now = T0;
  const deployer = root('deployer');
  await evm.fund(evmAddressOf(deployer), 10n * ETH);
  for (const b of [maker, taker]) await evm.fund(b.address, 10n * ETH);
  const send = async (priv: Uint8Array, c: EvmCall | { to: null; value: bigint; data: Uint8Array }, gas = 400_000n) => {
    const r = await evm.send(signEvmTx({ chainId: 1, nonce: await evm.nonce(evmAddressOf(priv)), to: c.to, value: c.value, data: c.data, gas, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, priv).raw);
    if (!r.ok) throw new Error(r.reason ?? 'reverted');
    return r;
  };
  const deploy = async (bytecode: string | Uint8Array) => (await send(deployer, { to: null, value: 0n, data: typeof bytecode === 'string' ? unhex(bytecode) : bytecode }, 3_000_000n)).created!;
  const htlc = wordToAddress(unhex('0x' + '00'.repeat(12) + (await deploy(deployData())).slice(2)));
  expect(isBurnerHtlc(await evm.code(htlc))).toBe(true);
  const coinFor = (who: typeof maker, value: number, extra: Partial<Utxo> = {}): Utxo => {
    const own = defaultAddress(who.key.pub, 'bsty');
    return { ...btcLike.fund(parseAddress(own.address, 'bsty')!.script, value), value, address: own.address, type: own.type, confirmed: true, inscriptions: [], ...extra };
  };
  const tick = (seconds: number) => {
    btcLike.now += seconds;
    evm.now += seconds;
  };
  return { btcLike, evm, send, deploy, htlc, coinFor, tick, deployer };
}
type World = Awaited<ReturnType<typeof world>>;

/** One wallet's part in a swap, driven only by nextStep. */
class Player {
  /** Every transaction of this swap the wallet has seen on the Bitcoin-style chain, as an explorer would list them. */
  seen: SeenTx[] = [];
  log: string[] = [];
  constructor(
    private w: World,
    private role: Role,
    private me: typeof maker,
    private t: SwapTerms,
    private utxos: Utxo[],
    private inscriptionOf: (txid: string, vout: number) => string | null = () => null,
  ) {}

  private async viewOf(side: Side): Promise<LockView & { coin?: HtlcCoin }> {
    const item = this.t[side];
    if (item.net === 'eth') {
      const lock = evmLock(this.t, side);
      const state = parseLock(await this.w.evm.call(lock.contract, readLockCall(evmLockId(lock))));
      if (state.state === 'none') return NO_LOCK;
      const problem = lockProblem(state, lock);
      return { state: state.state, ok: !problem, ...(problem ? { problem } : {}), confirmations: 99, ...(state.secret ? { secret: state.secret } : {}) };
    }
    const h = utxoLock(this.t, side);
    const v = utxoLockView(h, utxoLockValue(item).value, this.chainTxs(h), this.w.btcLike.height);
    if (v.state === 'open' && v.ok && item.kind === 'inscription') {
      // The index is asked where the inscription is now, and the raw lock is checked for the shape that keeps it there.
      const funding = this.w.btcLike.getRawTx(v.coin!.txid);
      if (this.inscriptionOf(v.coin!.txid, v.coin!.vout) !== item.id || !carriesFirstInput(funding, h, item.coin)) return { ...v, ok: false, problem: 'it does not carry the inscription' };
    }
    return v;
  }

  /** What an explorer returns for the lock's address: every transaction that paid it or spent from it. */
  private chainTxs(h: ReturnType<typeof utxoLock>): SeenTx[] {
    const out: SeenTx[] = [];
    for (const txid of this.w.btcLike.touching(htlcAddressScript(h))) out.push({ raw: this.w.btcLike.getRawTx(txid), height: this.w.btcLike.heightOf(txid) });
    return out;
  }

  async step(): Promise<Step> {
    const view = { give: await this.viewOf('give'), want: await this.viewOf('want') };
    const s = nextStep(this.role, this.t, view, this.w.btcLike.now);
    this.log.push(s.do + ('side' in s ? ':' + s.side : '') + ('outcome' in s ? ':' + s.outcome : ''));
    if (s.do === 'wait' || s.do === 'stop') return s;
    const item = this.t[s.side];
    const secretNow = this.role === 'maker' ? deriveSwapSecret(this.me.root, nonce) : (view.want.secret ?? view.give.secret);
    if (item.net === 'eth') {
      const lock = evmLock(this.t, s.side);
      const id = evmLockId(lock);
      if (s.do === 'lock') for (const c of lockCalls(lock)) await this.w.send(this.me.evm, c);
      else if (s.do === 'redeem') await this.w.send(this.me.evm, redeemCall(lock.contract, id, secretNow!));
      else await this.w.send(this.me.evm, refundCall(lock.contract, id));
      return s;
    }
    const h = utxoLock(this.t, s.side);
    const { value, keep } = utxoLockValue(item);
    const to = defaultAddress(this.me.key.pub, 'bsty').address;
    if (s.do === 'lock') {
      const carry = item.kind === 'inscription' ? this.utxos.find((u) => u.txid === item.coin.txid && u.vout === item.coin.vout) : undefined;
      const plan = await buildLock({ chain: 'bsty', key: this.me.key, utxos: this.utxos, to: htlcAddress(h), amount: item.kind === 'inscription' ? item.reserve : value, carry, feeRate: 2, getRawTx: async (id) => this.w.btcLike.getRawTx(id) });
      this.w.btcLike.broadcast(plan.hex);
      return s;
    }
    const coin = (s.side === 'give' ? view.give : view.want).coin!;
    const spend = s.do === 'redeem' ? buildRedeem({ htlc: h, coin, key: this.me.key, to, feeRate: 2, secret: secretNow!, keep }) : buildRefund({ htlc: h, coin, key: this.me.key, to, feeRate: 2, keep });
    this.w.btcLike.broadcast(spend.hex);
    return s;
  }
}
const htlcAddressScript = (h: ReturnType<typeof utxoLock>) => parseAddress(htlcAddress(h), h.chain)!.script;

/** Runs both players until neither has anything left to do right now. */
async function settle(a: Player, b: Player, w: World, rounds = 8): Promise<[Step, Step]> {
  let last: [Step, Step] = [await a.step(), await b.step()];
  for (let i = 0; i < rounds; i++) {
    w.btcLike.mine(3);
    last = [await a.step(), await b.step()];
    if (last.every((s) => s.do === 'wait' || s.do === 'stop')) break;
  }
  return last;
}

describe('a whole swap, on two chains', () => {
  it('swaps a GlobalBoost inscription for an Ethereum NFT, and both arrive whole', async () => {
    const w = await world();
    const nft = wordToAddress(unhex('0x' + '00'.repeat(12) + (await w.deploy(built.TestNFT.bytecode)).slice(2)));
    await w.send(w.deployer, { to: nft, value: 0n, data: callData('mint(address,uint256)', [taker.address, 42n]) });
    const INSCRIPTION = 'c'.repeat(64) + 'i0';
    const inscribed = w.coinFor(maker, 10_000, { inscriptions: [{ id: INSCRIPTION, offset: 0 }], hold: 'inscription' });
    const money = w.coinFor(maker, 500_000);
    // The index in this world: an inscription follows the first unit of the coin it sits on (first in, first out).
    const where = new Map<string, string>([[`${inscribed.txid}:${inscribed.vout}`, INSCRIPTION]]);
    const index = (txid: string, vout: number): string | null => {
      const here = where.get(`${txid}:${vout}`);
      if (here) return here;
      const firstIn = w.btcLike.firstInput(txid);
      return vout === 0 && firstIn ? index(firstIn.txid, firstIn.vout) : null;
    };

    const o = offer({ give: { kind: 'inscription', net: 'bsty', id: INSCRIPTION, coin: { txid: inscribed.txid, vout: inscribed.vout, value: inscribed.value }, reserve: 1_000 }, want: { kind: 'nft', net: 'eth', contract: nft, tokenId: 42n }, contracts: { eth: w.htlc } });
    // The offer travels as text; the taker reads it, accepts, and sends the terms back the same way.
    const t = decodeTerms(encodeTerms(acceptOffer(decodeOffer(encodeOffer(o), T0), takerParty, T0)), T0);
    expect(termsMatchOffer(t, o)).toBe(true);

    const m = new Player(w, 'maker', maker, t, [inscribed, money], index);
    const k = new Player(w, 'taker', taker, t, [], index);
    const [ms, ks] = await settle(m, k, w);
    expect(ms).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(ks).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(m.log.filter((x) => !x.startsWith('wait'))).toEqual(['lock:give', 'redeem:want', 'stop:swapped']);
    expect(k.log.filter((x) => !x.startsWith('wait') && !x.startsWith('stop'))).toEqual(['lock:want', 'redeem:give']);

    // The NFT is the maker's.
    expect(wordToAddress(abiWords(await w.evm.call(nft, erc721.ownerOf(42n)))[0])).toBe(maker.address);
    // The inscription sits on a coin of the taker's, still on the first unit, and the coin is at least as big as it was.
    const takerScript = hex.encode(parseAddress(defaultAddress(taker.key.pub, 'bsty').address, 'bsty')!.script);
    const final = w.btcLike.unspent().filter((c) => c.scriptHex === takerScript);
    expect(final).toHaveLength(1);
    expect(index(final[0].txid, final[0].vout)).toBe(INSCRIPTION);
    expect(final[0].value).toBeGreaterThanOrEqual(10_000);
  });

  it('swaps BSTY for an ERC-20 token', async () => {
    const w = await world();
    const token = wordToAddress(unhex('0x' + '00'.repeat(12) + (await w.deploy(built.SilentToken.bytecode)).slice(2)));
    await w.send(w.deployer, { to: token, value: 0n, data: callData('mint(address,uint256)', [taker.address, 5_000_000n]) });
    const t = acceptOffer(offer({ give: { kind: 'coin', net: 'bsty', amount: 1_00000000n }, want: { kind: 'token', net: 'eth', contract: token, amount: 2_500_000n }, contracts: { eth: w.htlc } }), takerParty, T0);
    const m = new Player(w, 'maker', maker, t, [w.coinFor(maker, 3_00000000)]);
    const k = new Player(w, 'taker', taker, t, []);
    const [ms, ks] = await settle(m, k, w);
    expect([ms, ks].map((s) => (s.do === 'stop' ? s.outcome : s.do))).toEqual(['swapped', 'swapped']);
    expect(wordToBig(abiWords(await w.evm.call(token, erc20.balanceOf(maker.address)))[0])).toBe(2_500_000n);
    const takerScript = hex.encode(parseAddress(defaultAddress(taker.key.pub, 'bsty').address, 'bsty')!.script);
    const got = w.btcLike.unspent().filter((c) => c.scriptHex === takerScript);
    expect(got).toHaveLength(1);
    expect(got[0].value).toBeGreaterThan(1_00000000 - 2_000);
  });

  it('gives everything back when the taker never locks', async () => {
    const w = await world();
    const t = acceptOffer(offer({ contracts: { eth: w.htlc } }), takerParty, T0);
    const m = new Player(w, 'maker', maker, t, [w.coinFor(maker, 60_00000000)]);
    expect((await m.step()).do).toBe('lock');
    w.btcLike.mine(3);
    expect((await m.step()).do).toBe('wait');
    w.tick(24 * H + 1);
    expect((await m.step()).do).toBe('refund');
    expect(await m.step()).toMatchObject({ do: 'stop', outcome: 'refunded' });
    const mine = hex.encode(parseAddress(defaultAddress(maker.key.pub, 'bsty').address, 'bsty')!.script);
    const back = w.btcLike.unspent().filter((c) => c.scriptHex === mine).reduce((n, c) => n + c.value, 0);
    expect(back).toBeGreaterThan(60_00000000 - 5_000);
  });

  it('gives everything back to both when the maker never collects', async () => {
    const w = await world();
    const t = acceptOffer(offer({ contracts: { eth: w.htlc } }), takerParty, T0);
    const m = new Player(w, 'maker', maker, t, [w.coinFor(maker, 60_00000000)]);
    const k = new Player(w, 'taker', taker, t, []);
    await m.step();
    w.btcLike.mine(3);
    expect((await k.step()).do).toBe('lock');
    const before = await w.evm.balance(taker.address);
    // The maker vanishes. The taker's refund time comes first.
    w.tick(12 * H);
    expect((await k.step()).do).toBe('refund');
    expect(await k.step()).toMatchObject({ do: 'stop', outcome: 'refunded' });
    expect((await w.evm.balance(taker.address)) - before).toBeGreaterThan(10n ** 16n - 10n ** 15n);
    // Back after their own refund time, the maker takes theirs back too, and never touches the taker's.
    w.tick(12 * H + 1);
    expect((await m.step()).do).toBe('refund');
    expect(await m.step()).toMatchObject({ do: 'stop', outcome: 'refunded' });
  });

  it('does not lock against a lock that holds less than agreed', async () => {
    const w = await world();
    const t = acceptOffer(offer({ contracts: { eth: w.htlc } }), takerParty, T0);
    // A maker running other software locks one boost less than agreed.
    const short = { ...t, give: { kind: 'coin' as const, net: 'bsty' as const, amount: 50_00000000n - 1n } };
    await new Player(w, 'maker', maker, short, [w.coinFor(maker, 60_00000000)]).step();
    w.btcLike.mine(3);
    const k = new Player(w, 'taker', taker, t, []);
    const s = await k.step();
    expect(s.do).toBe('wait');
    expect(s.text).toMatch(/not what was agreed/);
    expect(await w.evm.balance(taker.address)).toBe(10n * ETH);
  });
});
