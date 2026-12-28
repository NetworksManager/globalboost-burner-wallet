/**
 * Demo data for the networks beyond GlobalBoost and Bitcoin: made-up balances
 * that go down when you send, and swap locks that live in memory. No network
 * is touched. The keys, the signing and the swap engine are the real ones.
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hex } from '@scure/base';
import { assetsOn, NETS, type AssetDef, type NetId } from '../core/assets';
import { unhex, type EvmTx } from '../core/evm';
import type { LockView } from '../core/swap/engine';
import type { HtlcCoin } from '../core/swap/htlc-utxo';
import type { Side, SwapTerms } from '../core/swap/terms';
import { link, type Balance, type ChainAdapter, type Collectible, type Intent, type Tracked } from './adapter';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a fresh demo burner holds, in whole coins. */
const START: Record<string, number> = { ltc: 1.25, doge: 420, zec: 0.8, eth: 0.42, 'usdt@eth': 250, 'usdc@eth': 120, 'pepe@eth': 4_200_000, 'link@eth': 12, bsc: 0.9, 'cake@bsc': 35, 'usdt@bsc': 80, avax: 6, 'usdc@avax': 60, hyper: 3.5, hedera: 900, tron: 1500, 'usdt@tron': 75, sol: 2.4, 'usdc@sol': 40, near: 55, sui: 120, xlm: 800, xrp: 310 };

const balances = new Map<string, bigint>();
const key = (address: string, asset: string) => `${address.toLowerCase()}|${asset}`;
function balanceOf(address: string, a: AssetDef): bigint {
  const k = key(address, a.id);
  if (!balances.has(k)) balances.set(k, BigInt(Math.round((START[a.id] ?? 0) * 1e6)) * 10n ** BigInt(a.decimals - 6 < 0 ? 0 : a.decimals - 6));
  return balances.get(k)!;
}
function move(address: string, a: AssetDef, delta: bigint): void {
  balances.set(key(address, a.id), balanceOf(address, a) + delta);
}

/** Gives a demo address something, as a counterparty in a demo swap would. */
export function demoCredit(net: NetId, address: string, assetId: string, amount: bigint): void {
  const a = assetsOn(net).find((x) => x.id === assetId);
  if (a) move(address, a, amount);
}

/* ---------------- demo NFTs ---------------- */

export const DEMO_NFT = '0x00000000000000000000000000000000000d3a01';
const nftOwners = new Map<string, string>();
const art = (n: bigint) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="hsl(${Number(n * 47n) % 360} 60% 22%)"/><circle cx="100" cy="92" r="52" fill="hsl(${Number(n * 47n + 150n) % 360} 80% 62%)"/><text x="100" y="182" font-family="monospace" font-size="18" fill="#fff" text-anchor="middle">DEMO #${n}</text></svg>`)}`;
export function demoSetNftOwner(tokenId: bigint, owner: string): void {
  nftOwners.set(tokenId.toString(), owner.toLowerCase());
}

/* ---------------- demo locks ---------------- */

const locks = new Map<string, LockView & { coin?: HtlcCoin }>();
const lockKey = (hash: string, side: Side) => `${hash}:${side}`;
/** Sets what the demo chains show for one lock of a swap. */
export function demoSetLock(hash: string, side: Side, view: LockView & { coin?: HtlcCoin }): void {
  locks.set(lockKey(hash, side), view);
}
export const demoLock = (hash: string, side: Side): LockView & { coin?: HtlcCoin } => locks.get(lockKey(hash, side)) ?? { state: 'none', ok: false, confirmations: 0 };

export function resetDemoMulti(): void {
  balances.clear();
  locks.clear();
  nftOwners.clear();
}

/* ---------------- the adapter ---------------- */

const drafts = new Map<string, { from: string; intent: Intent; maxFee: bigint }>();
let nonce = 0;

export function demoAdapter(net: NetId): ChainAdapter {
  const def = NETS[net];
  const coin = assetsOn(net).find((a) => a.kind === 'native')!;
  const evm = def.family === 'evm';
  return {
    net,
    async getBalance(address, assets = assetsOn(net)) {
      await wait(120);
      return assets.map((a): Balance => ({ asset: a.id, amount: balanceOf(address, a) }));
    },
    getHistory: async () => [],
    async getAssets(address, tracked: Tracked[] = []) {
      if (!evm) return [];
      return tracked.filter((t) => nftOwners.get(t.tokenId.toString()) === address.toLowerCase()).map((t): Collectible => ({ net, id: `${t.contract}:${t.tokenId}`, kind: 'erc721', contract: t.contract, tokenId: t.tokenId, amount: 1n, title: `Demo piece #${t.tokenId}`, image: art(t.tokenId) }));
    },
    async getAssetDetail(id) {
      const tokenId = BigInt(id.split(':')[1] ?? '0');
      return { net, id, kind: 'erc721', contract: DEMO_NFT, tokenId, amount: 1n, title: `Demo piece #${tokenId}`, image: art(tokenId) };
    },
    estimateFee: async () => ({ slow: 10n ** 9n, normal: 2n * 10n ** 9n, fast: 4n * 10n ** 9n, tip: 10n ** 9n }),
    async buildUnsignedTx(from, intent) {
      if (!evm) throw new Error(`The demo does not send on ${def.name}.`);
      await wait(150);
      const gas = intent.kind === 'coin' ? 21_000n : 90_000n;
      const price = 2n * 10n ** 9n;
      const maxFee = gas * price;
      const have = balanceOf(from, coin);
      let value = 0n;
      let to = '';
      if (intent.kind === 'coin') {
        value = intent.amount === 'max' ? have - maxFee : intent.amount;
        to = intent.to;
      } else if (intent.kind === 'call') ({ to, value } = intent.call);
      else if (intent.kind !== 'deploy') to = intent.contract;
      if (value < 0n || have < value + maxFee) throw new Error(`Not enough ${def.ticker} for this and its network fee.`);
      const tx: EvmTx = { chainId: def.chainId!, nonce: nonce++, to: to || null, value, data: intent.kind === 'call' ? intent.call.data : intent.kind === 'deploy' ? intent.data : new Uint8Array(), gas, maxFeePerGas: price, maxPriorityFeePerGas: 10n ** 9n };
      drafts.set(`${def.chainId}:${tx.nonce}`, { from, intent: intent.kind === 'coin' ? { ...intent, amount: value } : intent, maxFee });
      return { family: 'evm', tx, maxFee };
    },
    async broadcastSignedTx(raw) {
      await wait(400);
      const hash = '0x' + hex.encode(keccak_256(unhex(raw)));
      // The signed bytes are not parsed in the demo: the draft they were built from says what they do.
      const draft = [...drafts.entries()].find(([k]) => k.startsWith(`${def.chainId}:`));
      if (draft) {
        const [k, d] = draft;
        drafts.delete(k);
        move(d.from, coin, -(d.maxFee / 2n));
        if (d.intent.kind === 'coin') move(d.from, coin, -(d.intent.amount as bigint));
        else if (d.intent.kind === 'call') move(d.from, coin, -d.intent.call.value);
        else if (d.intent.kind === 'token') {
          const contract = d.intent.contract.toLowerCase();
          const token = assetsOn(net).find((a) => a.contract?.toLowerCase() === contract);
          if (token) move(d.from, token, -d.intent.amount);
        } else if (d.intent.kind === 'nft') nftOwners.set(d.intent.tokenId.toString(), d.intent.to.toLowerCase());
      }
      return hash;
    },
    async readLock(terms: SwapTerms, side: Side) {
      await wait(100);
      return demoLock(terms.hash, side);
    },
    isMined: async () => true,
    explorerTx: (id) => link(def.explorer.tx, id),
    explorerAddress: (a) => link(def.explorer.address, a),
  };
}
