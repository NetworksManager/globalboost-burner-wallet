/**
 * A small, strict Bitcoin script machine for tests, written from the BIPs and
 * sharing no code with the wallet: its own transaction parser, its own BIP143
 * and legacy signature hashes, and just the opcodes a swap lock uses. If the
 * wallet builds a spend that this accepts, a second, independent reading of the
 * rules agrees with it. (The same spends were also run once through
 * bitcore-lib's full interpreter; see docs/UNIVERSAL.md.)
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';

const dsha = (b: Uint8Array) => sha256(sha256(b));
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};
const le = (n: number | bigint, bytes: number) => {
  const out = new Uint8Array(bytes);
  let v = BigInt(n);
  for (let i = 0; i < bytes; i++, v >>= 8n) out[i] = Number(v & 0xffn);
  return out;
};
const varint = (n: number) => (n < 0xfd ? new Uint8Array([n]) : n <= 0xffff ? cat(new Uint8Array([0xfd]), le(n, 2)) : cat(new Uint8Array([0xfe]), le(n, 4)));
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export interface RawInput {
  txid: string;
  vout: number;
  scriptSig: Uint8Array;
  sequence: number;
  witness: Uint8Array[];
}
export interface RawOutput {
  value: bigint;
  script: Uint8Array;
}
export interface RawTx {
  version: number;
  inputs: RawInput[];
  outputs: RawOutput[];
  locktime: number;
  txid: string;
}

export function parseTx(rawHex: string): RawTx {
  const b = hex.decode(rawHex);
  let at = 0;
  const take = (n: number) => b.slice(at, (at += n));
  const u = (n: number) => Number(take(n).reduceRight((acc, x) => acc * 256n + BigInt(x), 0n));
  const u64 = () => take(8).reduceRight((acc, x) => acc * 256n + BigInt(x), 0n);
  const vi = () => {
    const first = u(1);
    return first < 0xfd ? first : first === 0xfd ? u(2) : u(4);
  };
  const version = u(4);
  const witnessed = b[at] === 0 && b[at + 1] === 1;
  if (witnessed) at += 2;
  const inputs: RawInput[] = Array.from({ length: vi() }, () => {
    const txid = hex.encode(take(32).reverse());
    const vout = u(4);
    const scriptSig = take(vi());
    return { txid, vout, scriptSig, sequence: u(4), witness: [] };
  });
  const outputs: RawOutput[] = Array.from({ length: vi() }, () => ({ value: u64(), script: take(vi()) }));
  if (witnessed) for (const i of inputs) i.witness = Array.from({ length: vi() }, () => take(vi()));
  const locktime = u(4);
  if (at !== b.length) throw new Error('trailing bytes');
  const noWitness = cat(le(version, 4), varint(inputs.length), ...inputs.map((i) => cat(hex.decode(i.txid).reverse(), le(i.vout, 4), varint(i.scriptSig.length), i.scriptSig, le(i.sequence, 4))), varint(outputs.length), ...outputs.map(serOut), le(locktime, 4));
  return { version, inputs, outputs, locktime, txid: hex.encode(dsha(noWitness).reverse()) };
}

const serOut = (o: RawOutput) => cat(le(o.value, 8), varint(o.script.length), o.script);
const outpoint = (i: RawInput) => cat(hex.decode(i.txid).reverse(), le(i.vout, 4));

/** BIP143: the hash a SegWit v0 signature commits to. */
function sighashV0(tx: RawTx, index: number, scriptCode: Uint8Array, value: bigint, type: number): Uint8Array {
  const i = tx.inputs[index];
  return dsha(cat(le(tx.version, 4), dsha(cat(...tx.inputs.map(outpoint))), dsha(cat(...tx.inputs.map((x) => le(x.sequence, 4)))), outpoint(i), varint(scriptCode.length), scriptCode, le(value, 8), le(i.sequence, 4), dsha(cat(...tx.outputs.map(serOut))), le(tx.locktime, 4), le(type, 4)));
}

/** The original signature hash, as Dogecoin still uses for every input. */
function sighashLegacy(tx: RawTx, index: number, scriptCode: Uint8Array, type: number): Uint8Array {
  const ins = tx.inputs.map((x, n) => {
    const s = n === index ? scriptCode : new Uint8Array();
    return cat(outpoint(x), varint(s.length), s, le(x.sequence, 4));
  });
  return dsha(cat(le(tx.version, 4), varint(ins.length), ...ins, varint(tx.outputs.length), ...tx.outputs.map(serOut), le(tx.locktime, 4), le(type, 4)));
}

function pushes(script: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < script.length; ) {
    const op = script[at++];
    if (op === 0) out.push(new Uint8Array());
    else if (op <= 0x4b) out.push(script.slice(at, (at += op)));
    else if (op === 0x4c) {
      const n = script[at++];
      out.push(script.slice(at, (at += n)));
    } else if (op === 0x4d) {
      const n = script[at] | (script[at + 1] << 8);
      at += 2;
      out.push(script.slice(at, (at += n)));
    } else if (op >= 0x51 && op <= 0x60) out.push(new Uint8Array([op - 0x50]));
    else throw new Error('scriptSig is not push-only');
  }
  return out;
}

const truthy = (b: Uint8Array) => b.some((x, i) => x !== 0 && !(i === b.length - 1 && x === 0x80));
const scriptNum = (b: Uint8Array): number => {
  if (b.length === 0) return 0;
  if (b.length > 5) throw new Error('number too long');
  let n = 0;
  for (let i = 0; i < b.length; i++) n += (i === b.length - 1 ? b[i] & 0x7f : b[i]) * 2 ** (8 * i);
  return b[b.length - 1] & 0x80 ? -n : n;
};

function run(script: Uint8Array, stack: Uint8Array[], ctx: { tx: RawTx; index: number; digest: (type: number) => Uint8Array; minimalIf: boolean }): void {
  const exec: boolean[] = [];
  const live = () => exec.every(Boolean);
  const pop = () => {
    const v = stack.pop();
    if (!v) throw new Error('stack empty');
    return v;
  };
  for (let at = 0; at < script.length; ) {
    const op = script[at++];
    if (op >= 1 && op <= 0x4b) {
      const data = script.slice(at, (at += op));
      if (live()) stack.push(data);
      continue;
    }
    if (op === 0x63) {
      // IF
      let taken = false;
      if (live()) {
        const v = pop();
        if (ctx.minimalIf && !(v.length === 0 || (v.length === 1 && v[0] === 1))) throw new Error('IF argument is not minimal');
        taken = truthy(v);
      }
      exec.push(taken);
      continue;
    }
    if (op === 0x67) {
      if (!exec.length) throw new Error('ELSE without IF');
      exec[exec.length - 1] = !exec[exec.length - 1];
      continue;
    }
    if (op === 0x68) {
      if (!exec.length) throw new Error('ENDIF without IF');
      exec.pop();
      continue;
    }
    if (!live()) continue;
    switch (op) {
      case 0x00:
        stack.push(new Uint8Array());
        break;
      case 0x82: // SIZE
        stack.push(stack[stack.length - 1].length ? le(stack[stack.length - 1].length, 1) : new Uint8Array());
        break;
      case 0x88: {
        // EQUALVERIFY
        const [b, a] = [pop(), pop()];
        if (!eq(a, b)) throw new Error('EQUALVERIFY failed');
        break;
      }
      case 0xa8:
        stack.push(sha256(pop()));
        break;
      case 0xb1: {
        // CHECKLOCKTIMEVERIFY (BIP65)
        const want = scriptNum(stack[stack.length - 1]);
        if (want < 0) throw new Error('negative locktime');
        const isTime = (n: number) => n >= 500_000_000;
        if (isTime(want) !== isTime(ctx.tx.locktime)) throw new Error('locktime kinds differ');
        if (want > ctx.tx.locktime) throw new Error('locktime not reached');
        if (ctx.tx.inputs[ctx.index].sequence === 0xffffffff) throw new Error('input is final');
        break;
      }
      case 0x75:
        pop();
        break;
      case 0xac: {
        // CHECKSIG
        const [pub, sig] = [pop(), pop()];
        const type = sig[sig.length - 1];
        const ok = sig.length > 0 && secp256k1.verify(sig.slice(0, -1), ctx.digest(type), pub, { prehash: false, format: 'der' });
        stack.push(ok ? new Uint8Array([1]) : new Uint8Array());
        break;
      }
      default:
        throw new Error('opcode not in this machine: 0x' + op.toString(16));
    }
  }
  if (exec.length) throw new Error('unbalanced IF');
}

/**
 * Checks that input `index` of a transaction may spend a script-hash output.
 * Throws with the reason when it may not.
 */
export function verifyScriptHashSpend(tx: RawTx, index: number, prevScript: Uint8Array, prevValue: bigint): void {
  const input = tx.inputs[index];
  let stack: Uint8Array[];
  let script: Uint8Array;
  let digest: (type: number) => Uint8Array;
  let minimalIf = false;
  if (prevScript.length === 34 && prevScript[0] === 0 && prevScript[1] === 32) {
    // P2WSH
    if (input.scriptSig.length) throw new Error('P2WSH with a scriptSig');
    stack = input.witness.slice(0, -1);
    script = input.witness[input.witness.length - 1];
    if (!script || !eq(sha256(script), prevScript.slice(2))) throw new Error('witness script does not match the output');
    digest = (type) => sighashV0(tx, index, script, prevValue, type);
    minimalIf = true;
  } else if (prevScript.length === 23 && prevScript[0] === 0xa9 && prevScript[22] === 0x87) {
    // P2SH
    const items = pushes(input.scriptSig);
    script = items[items.length - 1];
    stack = items.slice(0, -1);
    if (!script || !eq(ripemd160(sha256(script)), prevScript.slice(2, 22))) throw new Error('redeem script does not match the output');
    digest = (type) => sighashLegacy(tx, index, script, type);
  } else throw new Error('not a script-hash output');
  run(script, stack, { tx, index, digest, minimalIf });
  if (stack.length !== 1 || !truthy(stack[0])) throw new Error('script did not end true');
}
