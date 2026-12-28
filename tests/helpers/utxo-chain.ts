/**
 * A Bitcoin-style ledger in memory, for tests. It keeps coins, refuses double
 * spends and transactions whose lock time has not come, and runs every spend of
 * a script-hash or Taproot output through the independent machine in script.ts.
 * Spends of older key outputs are accepted as they are: tests/tx.test.ts covers
 * those.
 */
import { hex } from '@scure/base';
import { parseTx, verifyScriptHashSpend, verifyTaprootSpend, type RawTx } from './script';

interface Coin {
  script: Uint8Array;
  value: bigint;
  /** Height it was mined at. Infinity while it waits. */
  height: number;
}

export class UtxoChain {
  /** Unix seconds: the clock the network compares lock times with. */
  now = 1_800_000_000;
  height = 100;
  /** A block for every transaction, as it arrives. Set to false to leave them waiting until mine(). */
  automine = true;
  private coins = new Map<string, Coin>();
  private txs = new Map<string, string>();
  private spentBy = new Map<string, string>();
  private made = 0;
  private minedAt = new Map<string, number>();

  /**
   * Makes a coin out of nothing, as a block reward would: a real transaction
   * with no parent, so wallets that sign over the previous transaction (every
   * Dogecoin input) can load it.
   */
  fund(script: Uint8Array, value: number): { txid: string; vout: number } {
    const n = ++this.made;
    const le = (v: number | bigint, bytes: number) => Array.from({ length: bytes }, (_, i) => Number((BigInt(v) >> BigInt(8 * i)) & 0xffn));
    const raw = hex.encode(new Uint8Array([...le(1, 4), 1, ...new Array<number>(32).fill(0), ...le(0xffffffff, 4), 4, ...le(n, 4), ...le(0xffffffff, 4), 1, ...le(value, 8), script.length, ...script, ...le(0, 4)]));
    const txid = parseTx(raw).txid;
    this.txs.set(txid, raw);
    this.minedAt.set(txid, this.height);
    this.coins.set(`${txid}:0`, { script, value: BigInt(value), height: this.height });
    return { txid, vout: 0 };
  }

  mine(blocks = 1): void {
    if (blocks < 1) return;
    for (const txid of this.txs.keys()) if (!this.minedAt.has(txid)) this.settle(txid, this.height + 1);
    this.height += blocks;
  }

  private settle(txid: string, height: number): void {
    this.minedAt.set(txid, height);
    for (const [key, c] of this.coins) if (key.startsWith(txid + ':')) c.height = height;
  }

  /** Forgets a waiting transaction, as a node with a full waiting list does. What it spent is unspent again. */
  drop(txid: string): void {
    if (this.minedAt.has(txid)) throw new Error('that one is in a block');
    const tx = parseTx(this.txs.get(txid)!);
    this.txs.delete(txid);
    tx.outputs.forEach((_, vout) => this.coins.delete(`${txid}:${vout}`));
    for (const i of tx.inputs) {
      const o = parseTx(this.txs.get(i.txid)!).outputs[i.vout];
      this.spentBy.delete(`${i.txid}:${i.vout}`);
      this.coins.set(`${i.txid}:${i.vout}`, { script: o.script, value: o.value, height: this.minedAt.get(i.txid) ?? Infinity });
    }
  }

  broadcast(rawHex: string): string {
    const tx: RawTx = parseTx(rawHex);
    if (this.txs.has(tx.txid)) return tx.txid;
    const final = tx.locktime === 0 || tx.inputs.every((i) => i.sequence === 0xffffffff) || tx.locktime < this.now;
    if (!final) throw new Error('non-final: the lock time has not passed');
    let inSum = 0n;
    const coins = tx.inputs.map((input) => {
      const key = `${input.txid}:${input.vout}`;
      const coin = this.coins.get(key);
      if (!coin) throw new Error(this.spentBy.has(key) ? 'already spent' : 'missing input');
      return coin;
    });
    coins.forEach((coin, index) => {
      const scriptHash = (coin.script.length === 34 && coin.script[0] === 0 && coin.script[1] === 32) || (coin.script.length === 23 && coin.script[0] === 0xa9);
      if (scriptHash) verifyScriptHashSpend(tx, index, coin.script, coin.value);
      if (coin.script.length === 34 && coin.script[0] === 0x51) verifyTaprootSpend(tx, index, coins);
      inSum += coin.value;
    });
    const outSum = tx.outputs.reduce((n, o) => n + o.value, 0n);
    if (outSum > inSum) throw new Error('pays out more than comes in');
    for (const input of tx.inputs) {
      const key = `${input.txid}:${input.vout}`;
      this.coins.delete(key);
      this.spentBy.set(key, tx.txid);
    }
    tx.outputs.forEach((o, vout) => this.coins.set(`${tx.txid}:${vout}`, { script: o.script, value: o.value, height: Infinity }));
    this.txs.set(tx.txid, rawHex);
    if (this.automine) this.mine();
    return tx.txid;
  }

  getRawTx(txid: string): string {
    const raw = this.txs.get(txid);
    if (!raw) throw new Error('unknown transaction');
    return raw;
  }

  /** The transaction that spent a coin, or null while it is unspent. */
  outspend(txid: string, vout: number): string | null {
    return this.spentBy.get(`${txid}:${vout}`) ?? null;
  }

  /** The block a transaction is in, or null while it waits (or is not known at all). */
  minedIn(txid: string): number | null {
    return this.minedAt.get(txid) ?? null;
  }

  knows(txid: string): boolean {
    return this.txs.has(txid);
  }

  /** Every transaction that paid a script or spent a coin of it, newest first: the order in which explorers list them for an address. */
  touching(script: Uint8Array): string[] {
    const want = hex.encode(script);
    const paid = new Set<string>();
    const out: string[] = [];
    for (const [txid, raw] of this.txs) {
      const tx = parseTx(raw);
      const pays = tx.outputs.some((o) => hex.encode(o.script) === want);
      const spends = tx.inputs.some((i) => paid.has(`${i.txid}:${i.vout}`));
      if (pays) tx.outputs.forEach((o, vout) => hex.encode(o.script) === want && paid.add(`${txid}:${vout}`));
      if (pays || spends) out.push(txid);
    }
    return out.reverse();
  }

  /** The block a transaction was mined in. */
  heightOf(txid: string): number {
    return this.minedAt.get(txid) ?? this.height;
  }

  /** The coin a transaction's first input spent. */
  firstInput(txid: string): { txid: string; vout: number } | null {
    const raw = this.txs.get(txid);
    if (!raw) return null;
    const first = parseTx(raw).inputs[0];
    return /^0+$/.test(first.txid) ? null : { txid: first.txid, vout: first.vout };
  }

  unspent(): { txid: string; vout: number; scriptHex: string; value: number; height: number }[] {
    return [...this.coins].map(([key, c]) => ({ txid: key.split(':')[0], vout: Number(key.split(':')[1]), scriptHex: hex.encode(c.script), value: Number(c.value), height: c.height }));
  }

  coin(txid: string, vout: number): { scriptHex: string; value: number; confirmations: number } | null {
    const c = this.coins.get(`${txid}:${vout}`);
    return c ? { scriptHex: hex.encode(c.script), value: Number(c.value), confirmations: Math.max(0, this.height - c.height + 1) } : null;
  }
}
