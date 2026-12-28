/**
 * Selling and buying against the explorer's own code (helpers/ordpool-market.ts):
 * every offer the wallet signs has to pass the checks the server makes, and every
 * purchase the server builds has to pass the wallet's. The second half is about
 * a server that lies.
 */
import { describe, expect, it } from 'vitest';
import * as btc from '@scure/btc-signer';
import { base64, hex } from '@scure/base';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { addressesFor, parseAddress, publicKey } from '../src/core/keys';
import { buildSpareCoins, payingAddresses, readyToBuy, SPARE_COINS } from '../src/core/market/coins';
import { draftOffer, readOffer, signOffer, unsignedOffer, whyNotSellable, type OfferedCoin } from '../src/core/market/offer';
import { checkPurchase, signPurchase, type Wanted } from '../src/core/market/purchase';
import type { KeyPair, Utxo } from '../src/core/tx';
import { buildListingPsbt, buildPurchasePsbt, MARKET_NETWORKS, signedTransactionHex, verifyListingPsbt, type Coin, type Outpoint } from './helpers/ordpool-market';

const net = MARKET_NETWORKS.main!;
const person = (seed: string): KeyPair & { at: ReturnType<typeof addressesFor> } => {
  const priv = sha256(new TextEncoder().encode(seed));
  const pub = publicKey(priv);
  return { priv, pub, at: addressesFor(pub, 'bsty') };
};
const seller = person('seller');
const buyer = person('buyer');
const stranger = person('stranger');
const COIN = 100_000_000;
const txid = (n: number) => hex.encode(sha256(new Uint8Array([n, 7])));
const ID = txid(1) + 'i0';
const scriptHex = (address: string) => hex.encode(parseAddress(address, 'bsty')!.script);
const noRaw = async () => '';

const inscribed: Utxo = { txid: txid(1), vout: 0, value: 10_000, address: seller.at.tr, type: 'tr', confirmed: true, inscriptions: [{ id: ID, number: 7, offset: 0 }], hold: 'inscription' };
const outpoint = (u: OfferedCoin): Outpoint => ({ txid: u.txid, vout: u.vout, value: u.value, scriptHex: scriptHex(u.address) });
const coin = (n: number, value: number, extra: Partial<Utxo> = {}): Utxo => ({ txid: txid(n), vout: 1, value, address: buyer.at.tr, type: 'tr', confirmed: true, inscriptions: [], ...extra });
const asServer = (u: Utxo): Coin => ({ txid: u.txid, vout: u.vout, value: u.value, scriptHex: scriptHex(u.address), type: u.type === 'tr' ? 'witness_v1_taproot' : 'witness_v0_keyhash' });

const offer = (price = 25 * COIN, payout = seller.at.tr) => signOffer(seller, draftOffer(seller.pub, inscribed, price, payout));
const purse = [coin(10, 40 * COIN), coin(11, 10_000), coin(12, 9_000), coin(13, 3 * COIN)];
const wanted = (p: Partial<Wanted> = {}): Wanted => ({ psbt: offer(), coin: draftOffer(seller.pub, inscribed, 25 * COIN, seller.at.tr).coin, inscriptions: [ID], price: 25 * COIN, payFrom: buyer.at.tr, receive: buyer.at.tr, feeRate: 2, ...p });
const serverBuilds = (w: Wanted, coins = purse) => buildPurchasePsbt({ listingPsbt: w.psbt, outpoint: outpoint(w.coin), coins: coins.map(asServer), payFrom: w.payFrom, receive: w.receive, feeRate: w.feeRate, net });

describe('an offer', () => {
  it('is exactly what the explorer would have prepared, and passes its checks once signed', () => {
    const d = draftOffer(seller.pub, inscribed, 25 * COIN, seller.at.tr);
    expect(d).toMatchObject({ price: 25 * COIN, payoutMine: true, inscriptions: [ID], warnings: [] });
    expect(unsignedOffer(d)).toBe(buildListingPsbt({ outpoint: outpoint(d.coin), payout: d.payout, price: d.price, net }));
    const v = verifyListingPsbt(signOffer(seller, d), outpoint(d.coin), net);
    expect(v).toMatchObject({ price: 25 * COIN, payout: seller.at.tr });
    expect(v.signature[64]).toBe(0x83);
  });

  it('can pay any kind of GlobalBoost address, and says so when it is not this burner', () => {
    for (const to of [seller.at.wpkh, seller.at.pkh]) {
      expect(draftOffer(seller.pub, inscribed, COIN, to).payoutMine).toBe(true);
      expect(verifyListingPsbt(offer(COIN, to), outpoint(inscribed), net).payout).toBe(to);
    }
    const cold = draftOffer(seller.pub, inscribed, COIN, stranger.at.tr);
    expect(cold.payoutMine).toBe(false);
    expect(cold.warnings[0]).toMatch(/outside this burner/);
  });

  it('does not publish the key that would link the burner to its other addresses', () => {
    const raw = hex.encode(base64.decode(offer()));
    expect(raw).not.toContain(hex.encode(seller.pub.slice(1)));
    expect(btc.Transaction.fromPSBT(base64.decode(offer())).getInput(0).tapInternalKey).toBeUndefined();
  });

  it('refuses what a seller would regret', () => {
    const make = (price: number, to = seller.at.tr, u: Utxo | undefined = inscribed) => () => draftOffer(seller.pub, u, price, to);
    expect(make(0)).toThrow(/Enter a price/);
    expect(make(1.5)).toThrow(/Enter a price/);
    expect(make(545)).toThrow(/lowest price/);
    expect(make(9_999)).toThrow(/paying the buyer/);
    expect(make(Number.MAX_SAFE_INTEGER)).toThrow(/more than all/);
    expect(make(COIN, 'bc1p' + seller.at.tr.slice(4))).toThrow(/not a GlobalBoost address/);
    expect(make(COIN, seller.at.tr, { ...inscribed, type: 'wpkh', address: seller.at.wpkh })).toThrow(/Taproot/);
    expect(make(COIN, seller.at.tr, { ...inscribed, confirmed: false })).toThrow(/next block/);
    expect(make(COIN, seller.at.tr, { ...inscribed, inscriptions: [] })).toThrow(/no inscription/);
    expect(whyNotSellable(undefined)).toMatch(/not in this burner/);
    expect(() => signOffer(stranger, draftOffer(seller.pub, inscribed, COIN, seller.at.tr))).toThrow(/does not hold the key/);
  });

  it('warns when more is sold than one might think', () => {
    const two = { ...inscribed, value: 5 * COIN, inscriptions: [...inscribed.inscriptions, { id: txid(2) + 'i0', offset: 400 }] };
    const { warnings } = draftOffer(seller.pub, two, 9 * COIN, seller.at.tr);
    expect(warnings.join(' ')).toMatch(/2 inscriptions.*5 BSTY/s);
  });

  it('is read with the same eyes as the explorer reads it: any change is noticed', () => {
    const good = offer();
    const c = wanted().coin;
    expect(readOffer(good, c)).toMatchObject({ price: 25 * COIN, payout: seller.at.tr });
    expect(() => readOffer(good, { ...c, vout: 1 })).toThrow(/different coin/);
    expect(() => readOffer(good, { ...c, value: 9_999 })).toThrow(/wrongly/);
    expect(() => readOffer(good, { ...c, address: stranger.at.tr })).toThrow(/wrongly/);
    expect(() => readOffer(unsignedOffer({ coin: c, price: COIN, payout: seller.at.tr }), c)).toThrow(/not signed/);
    expect(() => readOffer('nonsense', c)).toThrow(/cannot be read/);
    // Same signature under a lower price, and under another payee.
    const signed = btc.Transaction.fromPSBT(base64.decode(good));
    for (const [to, amount] of [[seller.at.tr, 24n * BigInt(COIN)], [stranger.at.tr, 25n * BigInt(COIN)]] as const) {
      const tx = new btc.Transaction({ version: 2, lockTime: 0 });
      tx.addInput({ ...signed.getInput(0) }, true);
      tx.addOutput({ script: parseAddress(to, 'bsty')!.script, amount }, true);
      expect(() => readOffer(base64.encode(tx.toPSBT()), c)).toThrow(/not from the owner/);
      expect(() => verifyListingPsbt(base64.encode(tx.toPSBT()), outpoint(c), net)).toThrow();
    }
  });
});

describe('a purchase', () => {
  it('takes what the explorer builds, signs it and gives a transaction that pays exactly as shown', () => {
    const w = wanted();
    const built = serverBuilds(w);
    const plan = signPurchase(buyer, checkPurchase(built.psbt, purse, w));
    expect(plan).toMatchObject({ kind: 'purchase', sent: 25 * COIN, fee: built.plan.fee, warnings: [] });
    expect(plan.outputs.map((o) => [o.address, o.value, o.mine])).toEqual([[buyer.at.tr, 19_000, true], [buyer.at.tr, 10_000, true], [seller.at.tr, 25 * COIN, false], [buyer.at.tr, 15 * COIN - plan.fee, true]]);
    expect(plan.inputs.map((i) => !!i.foreign)).toEqual([false, false, true, false]);
    expect(plan.outputs[1].inscriptions).toEqual([ID]);
    // The explorer takes the raw transaction as it is.
    expect(signedTransactionHex(plan.hex)).toBe(plan.hex);

    // Every signature holds in the finished transaction, checked from its raw bytes.
    const tx = btc.Transaction.fromRaw(hex.decode(plan.hex), { allowUnknownOutputs: true });
    const scripts = plan.inputs.map((i) => parseAddress(i.address, 'bsty')!.script);
    const amounts = plan.inputs.map((i) => BigInt(i.value));
    for (let i = 0; i < 4; i++) {
      const sig = tx.getInput(i).finalScriptWitness![0];
      expect(sig.length).toBe(i === 2 ? 65 : 64);
      expect(schnorr.verify(sig.slice(0, 64), tx.preimageWitnessV1(i, scripts, i === 2 ? 0x83 : 0, amounts), scripts[i].slice(2))).toBe(true);
    }
    // First in, first out: what comes before the inscription going in equals what comes before it going out.
    expect(plan.inputs[0].value + plan.inputs[1].value).toBe(plan.outputs[0].value);
    expect(plan.inputs[2].value).toBe(plan.outputs[1].value);
  });

  it('works from a SegWit address, and to somewhere else', () => {
    const coins = [coin(20, 30 * COIN), coin(21, 1_000), coin(22, 2_000)].map((u) => ({ ...u, address: buyer.at.wpkh, type: 'wpkh' as const }));
    const w = wanted({ payFrom: buyer.at.wpkh, receive: stranger.at.tr });
    const plan = signPurchase(buyer, checkPurchase(serverBuilds(w, coins).psbt, coins, w));
    expect(plan.outputs[1]).toMatchObject({ address: stranger.at.tr, mine: false });
    expect(plan.sent).toBe(25 * COIN + 10_000);
    expect(plan.warnings[0]).toMatch(/outside this burner/);
    expect(btc.Transaction.fromRaw(hex.decode(plan.hex), { allowUnknownOutputs: true }).id).toBe(plan.txid);
  });

  it('leaves out the change when it would be dust', () => {
    const coins = [coin(30, 25 * COIN + 800), coin(31, 1_000), coin(32, 1_000)];
    const w = wanted({ feeRate: 1 });
    const plan = signPurchase(buyer, checkPurchase(serverBuilds(w, coins).psbt, coins, w));
    expect(plan.outputs).toHaveLength(3);
    expect(plan.fee).toBe(800);
  });
});

describe('an explorer that lies', () => {
  const w = wanted();
  /** Takes the honest proposal apart and puts it back together with something changed. */
  const forge = (change: (p: { inputs: Record<string, unknown>[]; outputs: { script: Uint8Array; amount: bigint }[] }) => void, want = w, coins = purse) => {
    const tx = btc.Transaction.fromPSBT(base64.decode(serverBuilds(want, coins).psbt));
    const parts = {
      inputs: Array.from({ length: tx.inputsLength }, (_, i) => ({ ...tx.getInput(i) }) as Record<string, unknown>),
      outputs: Array.from({ length: tx.outputsLength }, (_, i) => ({ script: tx.getOutput(i).script!, amount: tx.getOutput(i).amount! })),
    };
    change(parts);
    const out = new btc.Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
    for (const i of parts.inputs) out.addInput(i as never, true);
    for (const o of parts.outputs) out.addOutput(o, true);
    return base64.encode(out.toPSBT());
  };
  const script = (a: string) => parseAddress(a, 'bsty')!.script;
  const check = (psbt: string, want = w, coins = purse) => () => signPurchase(buyer, checkPurchase(psbt, coins, want));

  it('cannot redirect the change, the inscription, or what comes back', () => {
    for (const n of [0, 1, 3]) expect(check(forge((p) => (p.outputs[n].script = script(stranger.at.tr))))).toThrow(/another address/);
  });

  it('cannot raise the price or the fee', () => {
    expect(check(forge((p) => ((p.outputs[2].amount += 1n), (p.outputs[3].amount -= 1n))))).toThrow(/another amount/);
    expect(check(forge((p) => (p.outputs[3].amount -= BigInt(COIN))))).toThrow(/network fee would be 1/);
    expect(check(forge((p) => (p.outputs[3].amount += BigInt(COIN))))).toThrow(/do not add up/);
    // A page that shows one price while the seller signed for another.
    expect(check(serverBuilds(w).psbt, { ...w, price: 20 * COIN })).toThrow(/signed for 25 BSTY, not 20/);
  });

  it('cannot shift the inscription off its place', () => {
    expect(check(forge((p) => ((p.outputs[0].amount += 500n), (p.outputs[3].amount -= 500n))))).toThrow(/another amount/);
    expect(check(forge((p) => p.inputs.splice(0, 1)))).toThrow(/shape of a purchase/);
    expect(check(forge((p) => p.inputs.splice(1, 0, p.inputs.pop()!)))).toThrow(/different coin/);
  });

  it('cannot add an output, swap the coin on sale, or use a coin twice', () => {
    expect(check(forge((p) => p.outputs.push({ script: script(stranger.at.tr), amount: 1000n })))).toThrow(/shape/);
    expect(check(forge((p) => (p.inputs[2].index = 5)))).toThrow(/different coin/);
    expect(check(forge((p) => (p.inputs[2].txid = hex.decode(txid(99)))))).toThrow(/different coin/);
    expect(check(forge((p) => (p.inputs[1] = { ...p.inputs[0] })))).toThrow(/twice/);
  });

  it('cannot make the wallet spend an inscription, a pledge or a stranger coin', () => {
    const with_ = (hold: Utxo['hold']) => purse.map((u, i) => (i === 1 ? { ...u, hold } : u));
    expect(check(serverBuilds(w).psbt, w, with_('inscription'))).toThrow(/one of your own inscriptions/);
    expect(check(serverBuilds(w).psbt, w, with_('pledged'))).toThrow(/promised to a pool/);
    expect(check(serverBuilds(w).psbt, w, purse.slice(1))).toThrow(/does not know/);
    expect(check(serverBuilds(w).psbt, w, purse.map((u) => ({ ...u, confirmed: false })))).toThrow(/waiting for a block/);
  });

  it('cannot lie about a coin to hide a fee, or smuggle in a weaker signature type', () => {
    // It says our 40 BSTY coin holds 39. The wallet uses its own numbers, so the "fee" comes out at a full coin.
    const lied = forge((p) => {
      p.inputs[3] = { ...p.inputs[3], witnessUtxo: { script: script(buyer.at.tr), amount: BigInt(39 * COIN) } };
      p.outputs[3].amount -= BigInt(COIN);
    });
    expect(check(lied)).toThrow(/network fee/);
    // NONE would let anybody rewrite the outputs. Nothing of the proposal reaches the signer, so it signs everything as always.
    const plan = check(forge((p) => (p.inputs[0].sighashType = btc.SigHash.NONE)))();
    const tx = btc.Transaction.fromRaw(hex.decode(plan.hex), { allowUnknownOutputs: true });
    expect(tx.getInput(0).finalScriptWitness![0].length).toBe(64);
  });

  it('cannot sell a burner its own inscription', () => {
    expect(() => checkPurchase(serverBuilds(w).psbt, [...purse, inscribed], w)).toThrow(/your own offer/);
  });
});

describe('the coins a purchase needs', () => {
  it('says what is missing, and builds the payment that fixes it', async () => {
    const one = [coin(40, 100 * COIN)];
    expect(readyToBuy(one, 25 * COIN, 1)).toMatchObject({ ok: false, why: 'coins' });
    expect(readyToBuy(one, 100 * COIN, 1)).toMatchObject({ ok: false, why: 'funds' });
    const plan = await buildSpareCoins({ key: buyer, utxos: one, feeRate: 1, getRawTx: noRaw });
    expect(plan).toMatchObject({ kind: 'split', sent: 0 });
    expect(plan.outputs).toHaveLength(SPARE_COINS + 1);
    expect(plan.outputs.every((o) => o.mine)).toBe(true);
    const made = plan.outputs.map((o, vout): Utxo => ({ txid: plan.txid, vout, value: o.value, address: o.address!, type: 'tr', confirmed: false, inscriptions: [] }));
    expect(readyToBuy(made, 25 * COIN, 1)).toMatchObject({ ok: false, why: 'waiting' });
    let coins = made.map((u) => ({ ...u, confirmed: true }));
    // Good for several purchases in a row, each one checked end to end against the explorer.
    for (let n = 0; n < SPARE_COINS - 1; n++) {
      expect(readyToBuy(coins, 25 * COIN, 1)).toEqual({ ok: true, address: buyer.at.tr });
      const mine: Utxo = { ...inscribed, txid: txid(50 + n) };
      const d = draftOffer(seller.pub, mine, 25 * COIN, seller.at.tr);
      const w = wanted({ psbt: signOffer(seller, d), coin: d.coin, feeRate: 1 });
      const bought = signPurchase(buyer, checkPurchase(serverBuilds(w, coins).psbt, coins, w));
      const spent = new Set(bought.inputs.map((i) => `${i.txid}:${i.vout}`));
      coins = [...coins.filter((u) => !spent.has(`${u.txid}:${u.vout}`)), ...bought.outputs.flatMap((o, vout) => (o.mine && !o.inscriptions.length ? [{ txid: bought.txid, vout, value: o.value, address: o.address!, type: 'tr' as const, confirmed: true, inscriptions: [] }] : []))];
    }
    expect(readyToBuy(coins, 5 * COIN, 1)).toMatchObject({ ok: false });
  });

  it('never counts held coins, legacy coins or dust', () => {
    const [a] = payingAddresses([coin(1, 5 * COIN), coin(2, 545), coin(3, COIN, { hold: 'pledged' }), coin(4, COIN, { type: 'pkh', address: buyer.at.pkh }), coin(5, COIN, { confirmed: false })]);
    expect(a.total).toBe(5 * COIN);
    expect(a.coins).toHaveLength(1);
  });

  it('knows that enough money in the wrong pieces is not enough', () => {
    // The two smallest coins line things up, so only the third pays.
    const three = [coin(1, 40 * COIN), coin(2, 30 * COIN), coin(3, 30 * COIN)];
    expect(readyToBuy(three, 60 * COIN, 1)).toMatchObject({ ok: false, why: 'coins' });
    expect(readyToBuy(three, 39 * COIN, 1).ok).toBe(true);
    expect(() => serverBuilds(wanted({ price: 60 * COIN, psbt: offer(60 * COIN) }), three)).toThrow(/Not enough/);
  });
});
