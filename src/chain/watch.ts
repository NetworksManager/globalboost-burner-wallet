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
import { assetsOn, NETS, type AssetDef, type NetId } from '../core/assets';
import { link, NotYet, type Balance, type ChainAdapter } from './adapter';
import { getJson, HttpError, trimSlash } from './http';

async function rpc<T>(url: string, method: string, params: unknown, fetchImpl: typeof fetch = fetch): Promise<{ result?: T; error?: { message?: string; cause?: { name?: string }; data?: unknown; code?: number } }> {
  let res: Response;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  } catch {
    throw new HttpError('Could not reach the server. Check your connection.', 0);
  }
  if (!res.ok) throw new HttpError(`Server error ${res.status}`, res.status);
  return (await res.json()) as { result?: T };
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
        const out = [coin(BigInt(bal.result?.value ?? 0))];
        for (const a of assets.filter((x) => x.kind === 'token')) {
          const r = await rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[] }>(url, 'getTokenAccountsByOwner', [address, { mint: a.contract }, { encoding: 'jsonParsed' }]);
          out.push({ asset: a.id, amount: (r.result?.value ?? []).reduce((n, x) => n + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n) });
        }
        return out;
      };
    case 'tron':
      return async (address, assets) => {
        const r = await getJson<{ data?: { balance?: number; trc20?: Record<string, string>[] }[] }>(`${url}/v1/accounts/${address}`);
        const acct = r.data?.[0];
        const trc20 = Object.assign({}, ...(acct?.trc20 ?? [])) as Record<string, string>;
        return [coin(BigInt(acct?.balance ?? 0)), ...assets.filter((x) => x.kind === 'token').map((a) => ({ asset: a.id, amount: BigInt(trc20[a.contract!] ?? '0') }))];
      };
    case 'near':
      return async (address) => {
        const r = await rpc<{ amount: string }>(url, 'query', { request_type: 'view_account', finality: 'final', account_id: address });
        // An implicit account does not exist until something is sent to it. That is a balance of zero, not an error.
        return [coin(r.result ? BigInt(r.result.amount) : 0n)];
      };
    case 'sui':
      return async (address) => {
        const r = await rpc<{ totalBalance: string }>(url, 'suix_getBalance', [address]);
        return [coin(BigInt(r.result?.totalBalance ?? '0'))];
      };
    case 'xlm':
      return async (address) => {
        try {
          const r = await getJson<{ balances: { asset_type: string; balance: string }[] }>(`${url}/accounts/${address}`);
          const native = r.balances.find((b) => b.asset_type === 'native')?.balance ?? '0';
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
        const r = await rpc<{ account_data?: { Balance: string }; error?: string }>(url, 'account_info', [{ account: address, ledger_index: 'validated' }]);
        return [coin(BigInt(r.result?.account_data?.Balance ?? '0'))];
      };
    case 'zec':
      return async (address) => {
        const r = await getJson<{ balance: string; unconfirmedBalance?: string }>(`${url}/api/v2/address/${address}?details=basic`);
        return [{ asset: net, amount: BigInt(r.balance) + BigInt(r.unconfirmedBalance ?? '0') }];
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
