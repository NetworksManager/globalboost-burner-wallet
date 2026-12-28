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
import { assetsOn, coinAmountProblem, formatUnits, NETS, type AssetDef, type EvmNetId } from '../core/assets';
import { abiString, abiWords, erc1155, erc20, erc721, hex0x, wordToAddress, wordToBig, type EvmTx } from '../core/evm';
import type { LockView } from '../core/swap/engine';
import { evmLockId, isBurnerHtlc, lockProblem, parseLock, readLockCall } from '../core/swap/htlc-evm';
import { evmLock, POLICY, type Side, type SwapTerms } from '../core/swap/terms';
import { link, type Activity, type Balance, type ChainAdapter, type Collectible, type FeeQuote, type Tracked, type UnsignedTx } from './adapter';
import { gatedFetch } from './gate';
import { askJson, HttpError, pool, trimSlash } from './http';

const GWEI = 1_000_000_000n;
const num = (h: string | null | undefined): bigint => (h && h !== '0x' ? BigInt(h) : 0n);
const toHex = (n: bigint | number) => '0x' + BigInt(n).toString(16);

/** Networks whose public node answers a question about an old block with the state of the newest one, without saying so. */
const NO_PAST: EvmNetId[] = ['hyper'];

/**
 * Hedera's native tokens are not contracts. The code at their address only
 * passes a call on to the network's token service at 0x167, which has no
 * safeTransferFrom: the call reports success and nothing moves.
 */
const isHederaNative = (code: string): boolean => /^0xef01000{37}167$/i.test(code) || /618dc65e/i.test(code);

/** The ways nodes say that an address cannot pay. Hedera's relay sends the bare name of an EVM halt. */
const CANNOT_PAY = /insufficient funds|out ?of ?funds|gas required exceeds allowance|insufficient[_ ]payer[_ ]balance|insufficient balance for transfer/i;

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
  const doFetch: typeof fetch = opts.fetchImpl ?? ((u, i) => gatedFetch(String(u), i));
  let id = 0;

  /** The first block in which this wallet saw a lock open, by lock id. */
  const firstSeen = new Map<string, number>();

  async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    let body: { result?: T; error?: { message?: string; code?: number } };
    try {
      // A broadcast goes out once. Everything else is a question, and can be asked again.
      body = await askJson(url, { jsonrpc: '2.0', id: ++id, method, params }, { timeout: 20_000, retry: method === 'eth_sendRawTransaction' ? 0 : 1, fetchImpl: doFetch });
    } catch (e) {
      const { status, message } = e as HttpError;
      throw new HttpError(status === 0 ? `Could not reach the ${def.name} server. Check your connection.` : `The ${def.name} server answered with an error: ${message}`, status);
    }
    if (body.error) throw new HttpError(body.error.message?.replace(/^\[Request ID: [^\]]*\]\s*/, '') || `The ${def.name} server refused the request.`, 400);
    if (!('result' in body)) throw new HttpError(`The ${def.name} server answered with something the wallet cannot read.`, 502);
    return body.result as T;
  }

  /** A number the wallet is about to rely on. An answer that is not one is an error, not a zero. */
  async function quantity(method: string, params: unknown[]): Promise<bigint> {
    const h = await rpc<string>(method, params);
    if (typeof h !== 'string' || !/^0x[0-9a-f]+$/i.test(h)) throw new HttpError(`The ${def.name} server answered with something the wallet cannot read.`, 502);
    return BigInt(h);
  }
  const coins = (address: string) => quantity('eth_getBalance', [address, 'latest']);

  const codeAt = (address: string) => rpc<string>('eth_getCode', [address, 'latest']);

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

    async getBalance(address, assets = assetsOn(net), missed) {
      const rows = await pool(assets, 4, async (a: AssetDef): Promise<Balance | null> => {
        if (a.kind === 'native') return { asset: a.id, amount: await coins(address) };
        try {
          const [word] = abiWords(await call(a.contract!, erc20.balanceOf(address)));
          if (!word) throw new HttpError(`The ${a.ticker} contract gave no answer.`, 502);
          return { asset: a.id, amount: wordToBig(word) };
        } catch (e) {
          if (!missed) throw e;
          missed(a.id, (e as Error).message);
          return null;
        }
      });
      return rows.filter((r): r is Balance => r !== null);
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
      const [nonceHex, fee, balance] = await Promise.all([rpc<string>('eth_getTransactionCount', [from, 'pending']), fees(), coins(from)]);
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
        data = net === 'hedera' && isHederaNative(await codeAt(to)) ? erc721.transferFrom(from, intent.to, intent.tokenId) : erc721.safeTransferFrom(from, intent.to, intent.tokenId);
      } else if (intent.kind === 'multi') {
        to = intent.contract;
        data = erc1155.safeTransferFrom(from, intent.to, intent.tokenId, intent.amount);
      } else if (intent.kind === 'deploy') {
        to = null;
        data = intent.data;
      } else {
        ({ to, value, data } = intent.call);
      }
      const all = intent.kind === 'coin' && intent.amount === 'max';
      const uneven = coinAmountProblem(net, value);
      if (uneven) throw new Error(uneven);
      const short = all ? `The balance is too small to cover the network fee on ${def.name}.` : `Not enough ${def.ticker} for this and its network fee. On ${def.name}, fees are paid in ${def.ticker}.`;
      // Asked before the node is: every node has its own words for an address that cannot pay, and few of them help.
      if (balance === 0n || balance < value) throw new Error(short);
      const coinUnit = def.coinUnit ?? 1n;
      // What the node estimates, with a quarter on top: an estimate that is exactly right one block can be short the next.
      const estimate = num(
        await rpc<string>('eth_estimateGas', [{ from, ...(to ? { to } : {}), value: toHex(all ? coinUnit : value), data: hex0x(data) }]).catch((e: Error) => {
          throw CANNOT_PAY.test(e.message) ? new Error(short) : e;
        }),
      );
      const gas = (estimate * 5n) / 4n;
      const price = fee.normal;
      const maxFee = gas * price;
      if (all) {
        value = balance - maxFee;
        value -= value > 0n ? value % coinUnit : 0n;
        if (value <= 0n) throw new Error(short);
      } else if (balance < value + maxFee) {
        throw new Error(`${short} It can cost up to ${formatUnits(maxFee, def.decimals, 6)} ${def.ticker} in fees.`);
      }
      const tx: EvmTx = { chainId: def.chainId!, nonce: Number(num(nonceHex)), to, value, data, gas, ...(fee.tip !== undefined ? { maxFeePerGas: price, maxPriorityFeePerGas: fee.tip < price ? fee.tip : price } : { gasPrice: price }) };
      return { family: 'evm', tx, maxFee };
    },

    broadcastSignedTx: (raw) => rpc<string>('eth_sendRawTransaction', [raw]),

    async readLock(terms: SwapTerms, side: Side): Promise<LockView> {
      const lock = evmLock(terms, side);
      // A lock is only worth anything inside the reviewed contract. The code at the address is hashed and compared first.
      if (!isBurnerHtlc(await codeAt(lock.contract))) return { state: 'open', ok: false, problem: 'the lock contract at that address is not the reviewed one', confirmations: 0 };
      const id = evmLockId(lock);
      const read = async (block: string) => parseLock(await call(lock.contract, readLockCall(id), block));
      const now = await read('latest');
      if (now.state !== 'open') firstSeen.delete(id);
      if (now.state === 'none') return { state: 'none', ok: false, confirmations: 0 };
      if (now.state !== 'open') return { state: now.state, ok: true, confirmations: 1, ...(now.secret ? { secret: now.secret } : {}) };
      let problem = lockProblem(now, lock);
      if (!problem && lock.kind === 'erc721') {
        // The contract says it holds the token. Ask the token contract too.
        const holder = wordToAddress(abiWords(await call(lock.token, erc721.ownerOf(lock.tokenId)))[0]);
        if (holder.toLowerCase() !== lock.contract.toLowerCase()) problem = 'the token is not in the lock contract';
      }
      // Confirmations without knowing the transaction. This wallet's own count starts at the block in which it first saw
      // the lock, so it can only be too low, never too high.
      const need = POLICY.confirmations[net] ?? 6;
      const tip = Number(await quantity('eth_blockNumber', []));
      firstSeen.set(id, Math.min(firstSeen.get(id) ?? tip, tip));
      let confirmations = Math.min(need, tip - firstSeen.get(id)! + 1);
      // Where the node remembers, ask instead: was the lock already there this many blocks ago?
      if (confirmations < need && !NO_PAST.includes(net)) {
        try {
          if ((await read(toHex(Math.max(0, tip - need + 1)))).state === 'open') confirmations = need;
        } catch {
          /* a node without recent history: the count above goes on */
        }
      }
      return { state: 'open', ok: !problem, ...(problem ? { problem } : {}), confirmations };
    },

    async whyNotLockable(contract) {
      if (net !== 'hedera' || !isHederaNative(await codeAt(contract))) return null;
      return 'That is one of Hedera\'s native tokens. The swap lock is a contract, and native tokens cannot be sent into it the way a lock needs. Tokens that are contracts themselves work.';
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
