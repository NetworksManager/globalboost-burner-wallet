/**
 * Networks the burner has an address on and can show a balance for, but does
 * not send on yet: Tron, Solana, NEAR, Sui, Stellar, the XRP Ledger and
 * transparent Zcash. Each is one public, key-free endpoint and one read.
 *
 * Nothing received here is stranded: the key for each network exports in that
 * network's own wallet format (core/chainkeys.ts). Sending and swaps for these
 * come family by family; docs/UNIVERSAL.md says how each one will lock.
 *
 * Monero is not here at all. Its balances are hidden by design, and reading
 * one means scanning the chain with the view key, which this wallet does not
 * hand to anybody's server.
 */
import { parseSolanaAddress, solanaTokenAccount } from '../core/addresses';
import { assetsOn, NETS, type AssetDef, type NetId } from '../core/assets';
import { link, NotYet, type Balance, type ChainAdapter } from './adapter';
import { askJson, getJson, HttpError, trimSlash } from './http';

/** These servers are shared by everyone and often busy. A question is asked up to three times before it counts as unanswered. */
const READ = { retry: 2, timeout: 20_000 };

interface RpcAnswer<T> {
  result?: T;
  error?: { message?: string; cause?: { name?: string }; data?: unknown; code?: number };
}
const rpc = <T>(url: string, method: string, params: unknown) => askJson<RpcAnswer<T>>(url, { jsonrpc: '2.0', id: 1, method, params }, READ);

/**
 * The part of an answer that holds the balance, or an error. The difference
 * between "nothing is there" and "I could not say" is the whole point: a
 * balance of zero is something a person may act on, by burning the key.
 */
function told<T>(r: RpcAnswer<unknown>, value: T | null | undefined): T {
  if (r.error) throw new HttpError([r.error.message, r.error.data].filter((x) => typeof x === 'string').join(': ') || 'The server refused the request.', 400);
  if (value === null || value === undefined) throw new HttpError('The server gave no balance.', 502);
  return value;
}

type Reader = (address: string, assets: AssetDef[]) => Promise<Balance[]>;

/** One reader per network. Each returns the coin first, then the tokens it was asked about. */
export function watchReader(net: NetId, endpoint: string): Reader {
  const url = trimSlash(endpoint);
  const coin = (amount: bigint): Balance => ({ asset: net, amount });
  switch (net) {
    case 'sol':
      return async (address, assets) => {
        const bal = await rpc<{ value: number }>(url, 'getBalance', [address]);
        const out = [coin(BigInt(told(bal, bal.result?.value)))];
        const tokens = assets.filter((x) => x.kind === 'token');
        if (tokens.length === 0) return out;
        // Public nodes no longer list an owner's token accounts. Every wallet pays into the one account whose address
        // follows from the owner and the token, so its address is worked out here and the account is read directly.
        const owner = parseSolanaAddress(address);
        if (!owner) throw new Error('That is not a Solana address.');
        type TokenAccount = { data: { parsed?: { info: { mint: string; owner: string; tokenAmount: { amount: string } } } } } | null;
        const r = await rpc<{ value: TokenAccount[] }>(url, 'getMultipleAccounts', [tokens.map((a) => solanaTokenAccount(owner, parseSolanaAddress(a.contract!)!)), { encoding: 'jsonParsed' }]);
        const accounts = told(r, r.result?.value);
        tokens.forEach((a, i) => {
          if (accounts[i] === undefined) throw new HttpError('The server gave no balance.', 502);
          const info = accounts[i]?.data.parsed?.info;
          // No account yet means none of that token. An account that belongs to somebody else is not this burner's money.
          if (accounts[i] && !info) throw new HttpError('The server answered with something the wallet cannot read.', 502);
          out.push({ asset: a.id, amount: info && info.owner === address && info.mint === a.contract ? BigInt(info.tokenAmount.amount) : 0n });
        });
        return out;
      };
    case 'tron':
      return async (address, assets) => {
        const r = await getJson<{ success?: boolean; data?: { balance?: number; trc20?: Record<string, string>[] }[] }>(`${url}/v1/accounts/${address}`, READ);
        // An empty list is an address nothing was ever sent to. No list at all is not an answer.
        if (!Array.isArray(r.data) || r.success === false) throw new HttpError('The server gave no balance.', 502);
        const acct = r.data[0];
        const trc20 = Object.assign({}, ...(acct?.trc20 ?? [])) as Record<string, string>;
        return [coin(BigInt(acct?.balance ?? 0)), ...assets.filter((x) => x.kind === 'token').map((a) => ({ asset: a.id, amount: BigInt(trc20[a.contract!] ?? '0') }))];
      };
    case 'near':
      return async (address) => {
        const r = await rpc<{ amount: string }>(url, 'query', { request_type: 'view_account', finality: 'final', account_id: address });
        // An implicit account does not exist until something is sent to it. That is a balance of zero, not an error.
        if (r.error?.cause?.name === 'UNKNOWN_ACCOUNT') return [coin(0n)];
        return [coin(BigInt(told(r, r.result?.amount)))];
      };
    case 'sui':
      return async (address) => {
        // GraphQL: the JSON-RPC interface of Sui's public servers has been switched off.
        const query = 'query($owner:SuiAddress!){address(address:$owner){balance(coinType:"0x2::sui::SUI"){totalBalance}}}';
        const r = await askJson<{ data?: { address?: { balance?: { totalBalance?: string } | null } | null } | null; errors?: { message?: string }[] }>(url, { query, variables: { owner: address } }, READ);
        if (r.errors?.length) throw new HttpError(r.errors[0].message ?? 'The server refused the request.', 400);
        return [coin(BigInt(told({}, r.data?.address?.balance?.totalBalance)))];
      };
    case 'xlm':
      return async (address) => {
        try {
          const r = await getJson<{ balances: { asset_type: string; balance: string }[] }>(`${url}/accounts/${address}`, READ);
          const native = told({}, r.balances?.find((b) => b.asset_type === 'native')?.balance);
          // Horizon writes lumens with seven decimals.
          const [whole, frac = ''] = native.split('.');
          return [coin(BigInt(whole + frac.padEnd(7, '0').slice(0, 7)))];
        } catch (e) {
          if (e instanceof HttpError && e.status === 404) return [coin(0n)]; // not opened yet
          throw e;
        }
      };
    case 'xrp':
      return async (address) => {
        const r = await rpc<{ account_data?: { Balance: string }; error?: string; error_message?: string }>(url, 'account_info', [{ account: address, ledger_index: 'validated' }]);
        if (r.result?.error === 'actNotFound') return [coin(0n)]; // not opened yet
        if (r.result?.error) throw new HttpError(r.result.error_message ?? r.result.error, 400);
        return [coin(BigInt(told(r, r.result?.account_data?.Balance)))];
      };
    case 'zec':
      return async (address) => {
        // An address that ends in /api or /api/v1 is one of the Zcash explorers. Anything else is a Blockbook server.
        if (/\/api(\/v\d+)?$/.test(url)) {
          const r = await getJson<{ balance_zat?: number | string; balanceZat?: number | string }>(`${url}/address/${address}`, READ);
          return [coin(BigInt(told({}, r.balance_zat ?? r.balanceZat)))];
        }
        const r = await getJson<{ balance: string; unconfirmedBalance?: string }>(`${url}/api/v2/address/${address}?details=basic`, READ);
        return [coin(BigInt(told({}, r.balance)) + BigInt(r.unconfirmedBalance ?? '0'))];
      };
    default:
      throw new Error(`${NETS[net].name} has no balance reader.`);
  }
}

/** A network this wallet can show but not act on, behind the shared interface. Everything except reading says so plainly. */
export function watchAdapter(net: NetId, endpoint: string): ChainAdapter {
  const def = NETS[net];
  const read = def.level === 'watch' ? watchReader(net, endpoint) : null;
  const notYet = (what: string) => async (): Promise<never> => {
    throw new NotYet(`${what} on ${def.name} is not built into this wallet yet. The key can be exported and used in a ${def.name} wallet at any time.`);
  };
  return {
    net,
    async getBalance(address, assets = assetsOn(net)) {
      if (!read) throw new NotYet(def.note ?? `${def.name} balances cannot be read from here.`);
      return read(address, assets);
    },
    getHistory: async () => [],
    getAssets: async () => [],
    getAssetDetail: notYet('Collectibles'),
    estimateFee: notYet('Sending'),
    buildUnsignedTx: notYet('Sending'),
    broadcastSignedTx: notYet('Sending'),
    readLock: notYet('Swapping'),
    isMined: notYet('Sending'),
    explorerTx: (id) => link(def.explorer.tx, id),
    explorerAddress: (a) => link(def.explorer.address, a),
  };
}
