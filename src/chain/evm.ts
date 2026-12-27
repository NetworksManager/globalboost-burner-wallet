/**
 * EVM networks over plain JSON-RPC: Ethereum, BNB Smart Chain, Avalanche's
 * C-Chain, HyperEVM and Hedera's relay. One public endpoint per network, no
 * key, replaceable in Settings.
 *
 * A JSON-RPC node answers "what does this address hold" and "what does this
 * contract say", but it cannot list an address's history or its NFTs: that
 * takes an index, and this wallet does not send your address to one behind your
 * back. So history is empty here, and NFTs are the ones you add, each checked
 * against the chain before it is shown.
 */
import { assetsOn, NETS, type AssetDef, type EvmNetId } from '../core/assets';
import { abiString, abiWords, erc1155, erc20, erc721, hex0x, wordToAddress, wordToBig, type EvmTx } from '../core/evm';
import type { LockView } from '../core/swap/engine';
import { evmLockId, isBurnerHtlc, lockProblem, parseLock, readLockCall } from '../core/swap/htlc-evm';
import { evmLock, POLICY, type Side, type SwapTerms } from '../core/swap/terms';
import { link, type Activity, type Balance, type ChainAdapter, type Collectible, type FeeQuote, type Tracked, type UnsignedTx } from './adapter';
import { HttpError, pool, trimSlash } from './http';

const GWEI = 1_000_000_000n;
const num = (h: string | null | undefined): bigint => (h && h !== '0x' ? BigInt(h) : 0n);
const toHex = (n: bigint | number) => '0x' + BigInt(n).toString(16);

interface RpcOptions {
  /** Where ipfs:// links are fetched from. */
  ipfsGateway?: string;
  fetchImpl?: typeof fetch;
}

/** Turns the places NFT metadata lives into something a browser can load, or null when it should not be loaded. */
export function resolveUri(uri: string, gateway = 'https://ipfs.io/ipfs/'): string | null {
  const u = uri.trim();
  if (u.startsWith('ipfs://')) return gateway.replace(/\/?$/, '/') + u.slice(7).replace(/^ipfs\//, '');
  if (u.startsWith('ar://')) return 'https://arweave.net/' + u.slice(5);
  if (u.startsWith('https://') || u.startsWith('data:image/') || u.startsWith('data:application/json')) return u;
  return null;
}

export function evmAdapter(net: EvmNetId, rpcUrl: string, opts: RpcOptions = {}): ChainAdapter & { call(to: string, data: Uint8Array, block?: string): Promise<string>; rpc<T>(method: string, params: unknown[]): Promise<T> } {
  const url = trimSlash(rpcUrl);
  const def = NETS[net];
  const doFetch = opts.fetchImpl ?? fetch;
  let id = 0;

  async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    let res: Response;
    try {
      res = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    } catch {
      throw new HttpError(`Could not reach the ${def.name} server. Check your connection.`, 0);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new HttpError(`The ${def.name} server answered with error ${res.status}.`, res.status);
    const body = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
    if (body.error) throw new HttpError(body.error.message || `The ${def.name} server refused the request.`, 400);
    return body.result as T;
  }

  const call = (to: string, data: Uint8Array, block = 'latest') => rpc<string>('eth_call', [{ to, data: hex0x(data) }, block]);

  async function fees(): Promise<FeeQuote> {
    const [gasPrice, block, tip] = await Promise.all([
      rpc<string>('eth_gasPrice', []),
      rpc<{ baseFeePerGas?: string } | null>('eth_getBlockByNumber', ['latest', false]).catch(() => null),
      rpc<string>('eth_maxPriorityFeePerGas', []).catch(() => null),
    ]);
    const price = num(gasPrice);
    const base = block?.baseFeePerGas ? num(block.baseFeePerGas) : null;
    if (base === null) return { slow: price, normal: (price * 11n) / 10n, fast: (price * 3n) / 2n };
    // Twice the base fee leaves room for six full blocks in a row; the tip is what the network suggests.
    const t = tip ? num(tip) : price > base ? price - base : GWEI;
    return { slow: base + t, normal: base * 2n + t, fast: base * 3n + t * 2n, tip: t };
  }

  async function tokenUriJson(uri: string): Promise<{ name?: string; image?: string; description?: string } | null> {
    const where = resolveUri(uri, opts.ipfsGateway);
    if (!where) return null;
    try {
      if (where.startsWith('data:application/json')) {
        const comma = where.indexOf(',');
        const body = where.slice(comma + 1);
        return JSON.parse(where.slice(0, comma).endsWith(';base64') ? atob(body) : decodeURIComponent(body)) as { name?: string };
      }
      const res = await doFetch(where, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) return null;
      const text = await res.text();
      return text.length > 200_000 ? null : (JSON.parse(text) as { name?: string });
    } catch {
      return null;
    }
  }

  async function collectible(t: Tracked, owner?: string): Promise<Collectible | null> {
    const idText = `${t.contract}:${t.tokenId}`;
    let amount = 1n;
    if (t.kind === 'erc721') {
      const holder = wordToAddress(abiWords(await call(t.contract, erc721.ownerOf(t.tokenId)))[0]);
      if (owner && holder.toLowerCase() !== owner.toLowerCase()) return null;
    } else if (owner) {
      amount = wordToBig(abiWords(await call(t.contract, erc1155.balanceOf(owner, t.tokenId)))[0]);
      if (amount === 0n) return null;
    }
    let uri = '';
    try {
      uri = abiString(await call(t.contract, t.kind === 'erc721' ? erc721.tokenURI(t.tokenId) : erc1155.uri(t.tokenId)));
    } catch {
      /* no metadata: still a token */
    }
    // ERC-1155 metadata links carry {id}: the token id as 64 hex characters.
    const meta = uri ? await tokenUriJson(uri.replace('{id}', t.tokenId.toString(16).padStart(64, '0'))) : null;
    return { net, id: idText, kind: t.kind, contract: t.contract, tokenId: t.tokenId, amount, title: typeof meta?.name === 'string' ? meta.name.slice(0, 120) : null, image: typeof meta?.image === 'string' ? resolveUri(meta.image, opts.ipfsGateway) : null, description: typeof meta?.description === 'string' ? meta.description.slice(0, 2000) : null };
  }

  return {
    net,
    rpc,
    call,

    async getBalance(address, assets = assetsOn(net)) {
      return pool(assets, 4, async (a: AssetDef): Promise<Balance> => {
        if (a.kind === 'native') return { asset: a.id, amount: num(await rpc<string>('eth_getBalance', [address, 'latest'])) };
        return { asset: a.id, amount: wordToBig(abiWords(await call(a.contract!, erc20.balanceOf(address)))[0] ?? new Uint8Array(32)) };
      });
    },

    getHistory: async (): Promise<Activity[]> => [],

    async getAssets(address, tracked = []) {
      const found = await pool(tracked, 3, (t) => collectible(t, address).catch(() => null));
      return found.filter((c): c is Collectible => c !== null);
    },

    async getAssetDetail(idText) {
      const [contract, tokenId] = idText.split(':');
      // Ask as ERC-721 first; a contract that has no ownerOf is treated as ERC-1155.
      const c = (await collectible({ kind: 'erc721', contract, tokenId: BigInt(tokenId) }).catch(() => null)) ?? (await collectible({ kind: 'erc1155', contract, tokenId: BigInt(tokenId) }));
      if (!c) throw new Error('That token could not be read.');
      return c;
    },

    estimateFee: fees,

    async buildUnsignedTx(from, intent): Promise<UnsignedTx> {
      const [nonceHex, fee, balance] = await Promise.all([rpc<string>('eth_getTransactionCount', [from, 'pending']), fees(), rpc<string>('eth_getBalance', [from, 'latest'])]);
      let to: string | null;
      let value = 0n;
      let data: Uint8Array = new Uint8Array();
      if (intent.kind === 'coin') {
        to = intent.to;
        value = intent.amount === 'max' ? 0n : intent.amount;
      } else if (intent.kind === 'token') {
        to = intent.contract;
        data = erc20.transfer(intent.to, intent.amount);
      } else if (intent.kind === 'nft') {
        to = intent.contract;
        data = erc721.safeTransferFrom(from, intent.to, intent.tokenId);
      } else if (intent.kind === 'multi') {
        to = intent.contract;
        data = erc1155.safeTransferFrom(from, intent.to, intent.tokenId, intent.amount);
      } else if (intent.kind === 'deploy') {
        to = null;
        data = intent.data;
      } else {
        ({ to, value, data } = intent.call);
      }
      // What the node estimates, with a quarter on top: an estimate that is exactly right one block can be short the next.
      const estimate = num(await rpc<string>('eth_estimateGas', [{ from, ...(to ? { to } : {}), value: toHex(intent.kind === 'coin' && intent.amount === 'max' ? 1n : value), data: hex0x(data) }]));
      const gas = (estimate * 5n) / 4n;
      const price = fee.normal;
      const maxFee = gas * price;
      if (intent.kind === 'coin' && intent.amount === 'max') {
        value = num(balance) - maxFee;
        if (value <= 0n) throw new Error(`The balance is too small to cover the network fee on ${def.name}.`);
      } else if (num(balance) < value + maxFee) {
        throw new Error(`Not enough ${def.ticker} for this and its network fee. On ${def.name}, fees are paid in ${def.ticker}.`);
      }
      const tx: EvmTx = { chainId: def.chainId!, nonce: Number(num(nonceHex)), to, value, data, gas, ...(fee.tip !== undefined ? { maxFeePerGas: price, maxPriorityFeePerGas: fee.tip < price ? fee.tip : price } : { gasPrice: price }) };
      return { family: 'evm', tx, maxFee };
    },

    broadcastSignedTx: (raw) => rpc<string>('eth_sendRawTransaction', [raw]),

    async readLock(terms: SwapTerms, side: Side): Promise<LockView> {
      const lock = evmLock(terms, side);
      // A lock is only worth anything inside the reviewed contract. The code at the address is hashed and compared first.
      if (!isBurnerHtlc(await rpc<string>('eth_getCode', [lock.contract, 'latest']))) return { state: 'open', ok: false, problem: 'the lock contract at that address is not the reviewed one', confirmations: 0 };
      const read = async (block: string) => parseLock(await call(lock.contract, readLockCall(evmLockId(lock)), block));
      const now = await read('latest');
      if (now.state === 'none') return { state: 'none', ok: false, confirmations: 0 };
      if (now.state !== 'open') return { state: now.state, ok: true, confirmations: 1, ...(now.secret ? { secret: now.secret } : {}) };
      let problem = lockProblem(now, lock);
      if (!problem && lock.kind === 'erc721') {
        // The contract says it holds the token. Ask the token contract too.
        const holder = wordToAddress(abiWords(await call(lock.token, erc721.ownerOf(lock.tokenId)))[0]);
        if (holder.toLowerCase() !== lock.contract.toLowerCase()) problem = 'the token is not in the lock contract';
      }
      // Confirmations without knowing the transaction: was the lock already there this many blocks ago?
      const need = POLICY.confirmations[net] ?? 6;
      let confirmations = 1;
      try {
        const tip = Number(num(await rpc<string>('eth_blockNumber', [])));
        if ((await read(toHex(Math.max(0, tip - need + 1)))).state === 'open') confirmations = need;
      } catch {
        /* a node without recent history: count it as freshly mined */
      }
      return { state: 'open', ok: !problem, ...(problem ? { problem } : {}), confirmations };
    },

    async isMined(txid) {
      const r = await rpc<{ status?: string; blockNumber?: string } | null>('eth_getTransactionReceipt', [txid]);
      return r?.blockNumber ? r.status !== '0x0' : null;
    },

    explorerTx: (hash) => link(def.explorer.tx, hash),
    explorerAddress: (a) => link(def.explorer.address, a),
  };
}

/** The asset a token contract is known as on a network, if it is one from the registry. */
export const knownToken = (net: EvmNetId, contract: string): AssetDef | undefined => assetsOn(net).find((a) => a.contract?.toLowerCase() === contract.toLowerCase());
