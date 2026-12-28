/**
 * A real EVM in memory (ethereumjs), for tests. Transactions arrive as the raw
 * signed bytes the wallet would broadcast, so signatures, nonces, gas and the
 * contract's own code are all checked by an implementation that is not ours.
 */
import { createBlock } from '@ethereumjs/block';
import { createCustomCommon, Hardfork, Mainnet } from '@ethereumjs/common';
import { createTxFromRLP } from '@ethereumjs/tx';
import { createAccount, createAddressFromString, hexToBytes } from '@ethereumjs/util';
import { createVM, runTx, type VM } from '@ethereumjs/vm';

export interface Receipt {
  ok: boolean;
  gasUsed: bigint;
  /** Set when the transaction created a contract. */
  created: string | null;
  /** Why it failed, when the contract said so. */
  reason: string | null;
}

const toHex = (b: Uint8Array) => '0x' + Buffer.from(b).toString('hex');

export class EvmChain {
  /** Unix seconds: the timestamp of the next block. */
  now = 1_800_000_000;
  private constructor(
    private vm: VM,
    readonly chainId: number,
  ) {}

  static async start(chainId = 1): Promise<EvmChain> {
    // "Paris": the rules after the Merge and before any newer opcode, like the contract's compile target.
    const common = createCustomCommon({ chainId }, Mainnet, { hardfork: Hardfork.Paris });
    return new EvmChain(await createVM({ common }), chainId);
  }

  private block() {
    return createBlock({ header: { timestamp: BigInt(this.now), baseFeePerGas: 1_000_000_000n, gasLimit: 30_000_000n, number: 100n } }, { common: this.vm.common });
  }

  /** One thing at a time: a read at an older block winds the state back, and nothing else may run meanwhile. */
  private line: Promise<unknown> = Promise.resolve();
  private inLine<T>(job: () => Promise<T>): Promise<T> {
    const next = this.line.then(job, job);
    this.line = next.catch(() => undefined);
    return next;
  }

  fund(address: string, wei: bigint): Promise<void> {
    return this.inLine(async () => {
      const a = createAddressFromString(address);
      const account = (await this.vm.stateManager.getAccount(a)) ?? createAccount({});
      account.balance += wei;
      await this.vm.stateManager.putAccount(a, account);
    });
  }

  async balance(address: string): Promise<bigint> {
    return (await this.vm.stateManager.getAccount(createAddressFromString(address)))?.balance ?? 0n;
  }

  async nonce(address: string): Promise<number> {
    return Number((await this.vm.stateManager.getAccount(createAddressFromString(address)))?.nonce ?? 0n);
  }

  async code(address: string): Promise<string> {
    return toHex(await this.vm.stateManager.getCode(createAddressFromString(address)));
  }

  /** Runs a signed transaction in its own block. Throws when the chain would not even accept it. */
  send(rawHex: string): Promise<Receipt> {
    return this.inLine(() => this.include(rawHex));
  }

  private async include(rawHex: string): Promise<Receipt> {
    const tx = createTxFromRLP(hexToBytes(rawHex as `0x${string}`), { common: this.vm.common });
    const r = await runTx(this.vm, { tx, block: this.block() });
    this.blockNumber += 1;
    this.roots.set(this.blockNumber, await this.vm.stateManager.getStateRoot());
    const err = r.execResult.exceptionError;
    let reason: string | null = null;
    const ret = r.execResult.returnValue;
    // Error(string): 0x08c379a0, offset, length, text
    if (err && ret.length >= 68 && toHex(ret.slice(0, 4)) === '0x08c379a0') reason = Buffer.from(ret.slice(68, 68 + Number(BigInt(toHex(ret.slice(36, 68)))))).toString('utf8');
    return { ok: !err, gasUsed: r.totalGasSpent, created: r.createdAddress ? r.createdAddress.toString() : null, reason: reason ?? (err ? err.error : null) };
  }

  /** Blocks so far: one per transaction. */
  blockNumber = 100;
  private receipts = new Map<string, Receipt>();
  /** The state after each block, so a read can be asked "as of" an earlier one. */
  private roots = new Map<number, Uint8Array>();

  /**
   * A stand-in for `fetch` that answers JSON-RPC from this chain, so the
   * wallet's EVM adapter can be pointed at it unchanged.
   */
  fetch: typeof fetch = async (_url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const hexOf = (n: bigint | number) => '0x' + BigInt(n).toString(16);
    const answer = async (): Promise<unknown> => {
      switch (method) {
        case 'eth_getBalance':
          return hexOf(await this.balance(params[0] as string));
        case 'eth_getTransactionCount':
          return hexOf(await this.nonce(params[0] as string));
        case 'eth_getCode':
          return this.code(params[0] as string);
        case 'eth_blockNumber':
          return hexOf(this.blockNumber);
        case 'eth_gasPrice':
          return hexOf(2_000_000_000n);
        case 'eth_maxPriorityFeePerGas':
          return hexOf(1_000_000_000n);
        case 'eth_getBlockByNumber':
          return { baseFeePerGas: hexOf(1_000_000_000n) };
        case 'eth_estimateGas':
          return hexOf(250_000n);
        case 'eth_call': {
          const c = params[0] as { to: string; data: string };
          const tag = params[1] as string | undefined;
          const data = hexToBytes(c.data as `0x${string}`);
          if (!tag || tag === 'latest') return this.call(c.to, data);
          // A read at an older block: wind the state back, read, and put it forward again.
          const now = await this.vm.stateManager.getStateRoot();
          const then = this.roots.get(Number(BigInt(tag)));
          if (!then) throw new Error('no state for that block');
          await this.vm.stateManager.setStateRoot(then);
          try {
            return await this.call(c.to, data);
          } finally {
            await this.vm.stateManager.setStateRoot(now);
          }
        }
        case 'eth_sendRawTransaction': {
          const raw = params[0] as string;
          const r = await this.include(raw);
          const hash = '0x' + Buffer.from(createTxFromRLP(hexToBytes(raw as `0x${string}`), { common: this.vm.common }).hash()).toString('hex');
          this.receipts.set(hash, r);
          return hash;
        }
        case 'eth_getTransactionReceipt': {
          const r = this.receipts.get(params[0] as string);
          return r ? { status: r.ok ? '0x1' : '0x0', blockNumber: hexOf(this.blockNumber) } : null;
        }
        default:
          throw new Error('method not in this test chain: ' + method);
      }
    };
    let body: unknown;
    try {
      body = { jsonrpc: '2.0', id, result: await this.inLine(answer) };
    } catch (e) {
      body = { jsonrpc: '2.0', id, error: { code: -32000, message: (e as Error).message } };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  /** A read-only call, like eth_call. Returns the result as 0x hex. */
  async call(to: string, data: Uint8Array, from = '0x0000000000000000000000000000000000000001'): Promise<string> {
    const r = await this.vm.evm.runCall({ to: createAddressFromString(to), caller: createAddressFromString(from), data, block: this.block(), gasLimit: 5_000_000n, skipBalance: true, isStatic: true });
    if (r.execResult.exceptionError) throw new Error('call reverted');
    return toHex(r.execResult.returnValue);
  }
}
