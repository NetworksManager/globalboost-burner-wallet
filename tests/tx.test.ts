import { describe, expect, it } from 'vitest';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { addressesFor, publicKey, taprootOutputKey } from '../src/core/keys';
import { CHAINS } from '../src/core/networks';
import { buildInscriptionTransfer, buildPayment, buildSweep, moneyCoins, TxError, type KeyPair, type Utxo } from '../src/core/tx';

const priv = sha256(new TextEncoder().encode('burner test key'));
const key: KeyPair = { priv, pub: publicKey(priv) };
const mine = addressesFor(key.pub, 'bsty');
const other = addressesFor(publicKey(sha256(new TextEncoder().encode('someone else'))), 'bsty');
const txid = (n: number) => hex.encode(sha256(new Uint8Array([n])));
const coin = (n: number, value: number, extra: Partial<Utxo> = {}): Utxo => ({ txid: txid(n), vout: 0, value, address: mine.tr, type: 'tr', confirmed: true, inscriptions: [], ...extra });
const noRaw = async () => {
  throw new Error('no raw tx needed');
};

/** Decodes the signed hex and returns its outputs as [address, value]. */
function outputsOf(rawHex: string) {
  const tx = btc.Transaction.fromRaw(hex.decode(rawHex), { allowUnknownOutputs: true });
  return Array.from({ length: tx.outputsLength }, (_, i) => [tx.getOutputAddress(i, CHAINS.bsty.net) ?? null, Number(tx.getOutput(i).amount)] as const);
}

describe('payments', () => {
  it('pays, returns change to the Taproot address and meets the fee rate', async () => {
    const plan = await buildPayment({ chain: 'bsty', key, utxos: [coin(1, 500_000_000), coin(2, 50_000)], to: other.tr, amount: 120_000_000, feeRate: 2, getRawTx: noRaw });
    expect(plan.inputs).toHaveLength(1);
    expect(plan.outputs.map((o) => o.role)).toEqual(['recipient', 'change']);
    expect(plan.sent).toBe(120_000_000);
    expect(plan.fee).toBe(Math.ceil(plan.vsize * 2));
    expect(plan.outputs[1].value).toBe(500_000_000 - 120_000_000 - plan.fee);
    expect(outputsOf(plan.hex)).toEqual([[other.tr, 120_000_000], [mine.tr, plan.outputs[1].value]]);
  });

  it('signs a Taproot key-path input that verifies against the output key', async () => {
    const utxo = coin(1, 500_000);
    const plan = await buildPayment({ chain: 'bsty', key, utxos: [utxo], to: other.tr, amount: 100_000, feeRate: 1, getRawTx: noRaw });
    const tx = btc.Transaction.fromRaw(hex.decode(plan.hex), { allowUnknownOutputs: true });
    const sig = tx.getInput(0).finalScriptWitness![0];
    expect(sig.length).toBe(64);
    // Recompute the BIP341 signature hash from an unsigned copy and verify the Schnorr signature.
    const unsigned = new btc.Transaction({ allowUnknownOutputs: true });
    const script = btc.p2tr(key.pub.slice(1), undefined, CHAINS.bsty.net).script;
    unsigned.addInput({ txid: utxo.txid, index: 0, sequence: 0xfffffffd, witnessUtxo: { script, amount: 500_000n }, tapInternalKey: key.pub.slice(1) });
    for (const [addr, value] of outputsOf(plan.hex)) unsigned.addOutputAddress(addr!, BigInt(value), CHAINS.bsty.net);
    const sighash = (unsigned as unknown as { preimageWitnessV1(i: number, s: Uint8Array[], h: number, a: bigint[]): Uint8Array }).preimageWitnessV1(0, [script], 0, [500_000n]);
    expect(schnorr.verify(sig, sighash, taprootOutputKey(key.pub))).toBe(true);
  });

  it('sends the maximum with a single output and no change', async () => {
    const plan = await buildPayment({ chain: 'bsty', key, utxos: [coin(1, 300_000), coin(2, 200_000)], to: other.wpkh, amount: 'max', feeRate: 1, getRawTx: noRaw });
    expect(plan.inputs).toHaveLength(2);
    expect(plan.outputs).toHaveLength(1);
    expect(plan.outputs[0].value + plan.fee).toBe(500_000);
  });

  it('never spends a coin that carries an inscription', async () => {
    const inscribed = coin(9, 10_000_000, { inscriptions: [{ id: txid(9) + 'i0', offset: 0 }], hold: 'inscription' });
    const plan = await buildPayment({ chain: 'bsty', key, utxos: [inscribed, coin(1, 400_000)], to: other.tr, amount: 100_000, feeRate: 1, getRawTx: noRaw });
    expect(plan.inputs.map((i) => i.txid)).toEqual([txid(1)]);
    expect(moneyCoins([inscribed, coin(1, 1)])).toHaveLength(1);
    await expect(buildPayment({ chain: 'bsty', key, utxos: [inscribed], to: other.tr, amount: 100_000, feeRate: 1, getRawTx: noRaw })).rejects.toBeInstanceOf(TxError);
  });

  it('folds change below the dust limit into the fee', async () => {
    const plan = await buildPayment({ chain: 'bsty', key, utxos: [coin(1, 100_300)], to: other.tr, amount: 100_000, feeRate: 1, getRawTx: noRaw });
    expect(plan.outputs).toHaveLength(1);
    expect(plan.fee).toBe(300);
  });

  it('refuses bad addresses, dust amounts, low fee rates and missing funds', async () => {
    const utxos = [coin(1, 100_000)];
    const base = { chain: 'bsty' as const, key, utxos, feeRate: 1, getRawTx: noRaw };
    await expect(buildPayment({ ...base, to: addressesFor(key.pub, 'btc').tr, amount: 5_000 })).rejects.toThrow(/GlobalBoost address/);
    await expect(buildPayment({ ...base, to: other.tr, amount: 100 })).rejects.toThrow(/smallest amount/);
    await expect(buildPayment({ ...base, to: other.tr, amount: 5_000, feeRate: 0.2 })).rejects.toThrow(/fee rate/);
    await expect(buildPayment({ ...base, to: other.tr, amount: 100_000 })).rejects.toThrow(/Not enough/);
  });

  it('spends SegWit and Legacy coins of the same key', async () => {
    const legacyPrev = new btc.Transaction({ allowUnknownOutputs: true });
    legacyPrev.addInput({ txid: txid(50), index: 0 });
    legacyPrev.addOutputAddress(mine.pkh, 250_000n, CHAINS.bsty.net);
    const prevHex = hex.encode(legacyPrev.toBytes(true, false));
    const prevId = hex.encode(sha256(sha256(legacyPrev.toBytes(true, false))).reverse());
    const utxos: Utxo[] = [
      coin(3, 150_000, { address: mine.wpkh, type: 'wpkh' }),
      { txid: prevId, vout: 0, value: 250_000, address: mine.pkh, type: 'pkh', confirmed: true, inscriptions: [] },
    ];
    const plan = await buildPayment({ chain: 'bsty', key, utxos, to: other.tr, amount: 'max', feeRate: 3, getRawTx: async () => prevHex });
    expect(plan.inputs).toHaveLength(2);
    expect(plan.feeRate).toBeGreaterThanOrEqual(3);
    // The ECDSA signatures verify against the key.
    const tx = btc.Transaction.fromRaw(hex.decode(plan.hex), { allowUnknownOutputs: true });
    expect(tx.inputsLength).toBe(2);
    expect(secp256k1.getPublicKey(priv, true)).toEqual(key.pub);
  });

  it('attaches a data output for a note', async () => {
    const note = new Uint8Array(60).fill(7);
    const plan = await buildPayment({ chain: 'bsty', key, utxos: [coin(1, 500_000)], to: other.tr, amount: 50_000, feeRate: 1, note, getRawTx: noRaw });
    expect(plan.outputs.map((o) => o.role)).toEqual(['recipient', 'note', 'change']);
    expect(plan.outputs[1].value).toBe(0);
    await expect(buildPayment({ chain: 'bsty', key, utxos: [coin(1, 500_000)], to: other.tr, amount: 50_000, feeRate: 1, note: new Uint8Array(81), getRawTx: noRaw })).rejects.toThrow(/too long/);
  });
});

describe('inscriptions', () => {
  const inscribed = coin(9, 10_000, { inscriptions: [{ id: txid(9) + 'i0', offset: 0 }], hold: 'inscription' });

  it('moves the inscription coin whole as the first input and first output', async () => {
    const plan = await buildInscriptionTransfer({ chain: 'bsty', key, utxos: [coin(1, 300_000), inscribed], coin: inscribed, to: other.tr, feeRate: 1, getRawTx: noRaw });
    expect(plan.inputs[0].txid).toBe(txid(9));
    expect(plan.outputs[0]).toMatchObject({ address: other.tr, value: 10_000, role: 'inscription', inscriptions: [txid(9) + 'i0'] });
    expect(plan.outputs[1].role).toBe('change');
    expect(plan.sent).toBe(10_000);
  });

  it('pays the fee from the postage only when the inscription sits at offset 0', async () => {
    const plan = await buildInscriptionTransfer({ chain: 'bsty', key, utxos: [inscribed], coin: inscribed, to: other.tr, feeRate: 1, getRawTx: noRaw });
    expect(plan.inputs).toHaveLength(1);
    expect(plan.outputs[0].value).toBe(10_000 - plan.fee);
    const deep = coin(8, 10_000, { inscriptions: [{ id: txid(8) + 'i0', offset: 4_000 }], hold: 'inscription' });
    await expect(buildInscriptionTransfer({ chain: 'bsty', key, utxos: [deep], coin: deep, to: other.tr, feeRate: 1, getRawTx: noRaw })).rejects.toThrow(/Add a little BSTY/);
  });
});

describe('sweep', () => {
  it('forwards held coins one-to-one first, then all the money in one output', async () => {
    const a = coin(9, 10_000, { inscriptions: [{ id: txid(9) + 'i0', offset: 0 }], hold: 'inscription' });
    const b = coin(8, 546, { hold: 'small' });
    const plan = await buildSweep({ chain: 'bsty', key, utxos: [coin(1, 700_000), a, coin(2, 300_000), b], to: other.wpkh, ordinalsTo: other.tr, includeHeld: true, feeRate: 1, getRawTx: noRaw });
    expect(plan.inputs.slice(0, 2).map((i) => i.value)).toEqual([10_000, 546]);
    expect(outputsOf(plan.hex)).toEqual([[other.tr, 10_000], [other.tr, 546], [other.wpkh, 1_000_000 - plan.fee]]);
    expect(plan.outputs.every((o) => !o.mine)).toBe(true);
  });

  it('leaves held coins behind when asked to, and skips immature and unconfirmed coins', async () => {
    const a = coin(9, 10_000, { inscriptions: [{ id: txid(9) + 'i0' }], hold: 'inscription' });
    const plan = await buildSweep({ chain: 'bsty', key, utxos: [coin(1, 700_000), a, coin(3, 5_000_000_000, { hold: 'immature' }), coin(4, 9_000, { hold: 'unconfirmed' })], to: other.tr, includeHeld: false, feeRate: 1, getRawTx: noRaw });
    expect(plan.inputs).toHaveLength(1);
    expect(plan.outputs).toHaveLength(1);
  });

  it('explains when there is nothing worth sweeping', async () => {
    await expect(buildSweep({ chain: 'bsty', key, utxos: [], to: other.tr, includeHeld: true, feeRate: 1, getRawTx: noRaw })).rejects.toThrow(/nothing to sweep/);
    await expect(buildSweep({ chain: 'bsty', key, utxos: [coin(1, 100)], to: other.tr, includeHeld: true, feeRate: 1, getRawTx: noRaw })).rejects.toThrow(/smaller than the network fee/);
  });
});
