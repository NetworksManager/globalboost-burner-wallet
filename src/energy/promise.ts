/**
 * Reading a payment somebody handed over instead of sending.
 *
 * A signed transaction is a promise the network will honour as long as the
 * coins behind it are still there. Offline nobody can check that last part, so
 * the interface calls it "in hand" until it has settled. What can be checked
 * without a network is checked here: it is a complete transaction, it is
 * signed, and it pays this burner what the message claims.
 */
import * as btc from '@scure/btc-signer';
import { addressesFor, bytesToHex, parseAddress } from '../core/keys';
import type { ChainId } from '../core/networks';

export interface HandedTx {
  txid: string;
  hex: string;
  /** What it pays to `pub`'s addresses. */
  paid: number;
  vsize: number;
}

export function readHandedTx(raw: Uint8Array, pub: Uint8Array | null, chain: ChainId): HandedTx | null {
  try {
    const tx = btc.Transaction.fromRaw(raw, { allowUnknownOutputs: true });
    if (tx.inputsLength === 0 || tx.outputsLength === 0) return null;
    for (let i = 0; i < tx.inputsLength; i++) {
      const inp = tx.getInput(i);
      if (!inp.finalScriptWitness?.length && !inp.finalScriptSig?.length) return null; // unsigned
    }
    const mine = new Set(pub ? Object.values(addressesFor(pub, chain)).map((a) => bytesToHex(parseAddress(a, chain)!.script)) : []);
    let paid = 0;
    for (let i = 0; i < tx.outputsLength; i++) {
      const o = tx.getOutput(i);
      if (o.script && mine.has(bytesToHex(o.script))) paid += Number(o.amount ?? 0n);
    }
    return { txid: tx.id, hex: bytesToHex(raw), paid, vsize: tx.vsize };
  } catch {
    return null;
  }
}
