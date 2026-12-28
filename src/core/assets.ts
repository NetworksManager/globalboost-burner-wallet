/**
 * Every network and asset the burner knows, and how far it goes on each one.
 *
 * The honest part is `level` and `swap`: a network is only called 'full' when
 * this wallet can read it, send on it and lock a swap on it. Where it can only
 * show an address and a balance, it says so, and the key can always be exported
 * to that chain's own wallets (chainkeys.ts), so nothing received is stranded.
 */
import type { KeyLabel } from './derive';
import type { UtxoChainId } from './networks';

export type FamilyId = 'utxo' | 'evm' | 'tron' | 'solana' | 'near' | 'sui' | 'stellar' | 'xrp' | 'monero';
export type EvmNetId = 'eth' | 'bsc' | 'avax' | 'hyper' | 'hedera';
export type NetId = UtxoChainId | 'zec' | EvmNetId | 'tron' | 'sol' | 'near' | 'sui' | 'xlm' | 'xrp' | 'xmr';

/**
 * 'full'     balances, sending and swaps work from this wallet
 * 'watch'    the burner has an address and shows its balance; sending comes in a later version
 * 'address'  the burner has an address; the balance cannot be read without scanning the chain
 */
export type Level = 'full' | 'watch' | 'address';

/**
 * How a trustless swap locks on the network.
 * 'script'    a hash-timelock in an output script (swap/htlc-utxo.ts)
 * 'contract'  the BurnerHTLC contract (swap/htlc-evm.ts)
 * 'next'      the chain can do hash-timelocks; this wallet does not build them yet
 * 'adaptor'   the chain has no scripts at all, so it needs adaptor signatures (Monero)
 */
export type SwapPath = 'script' | 'contract' | 'next' | 'adaptor';

export interface NetDef {
  id: NetId;
  family: FamilyId;
  name: string;
  ticker: string;
  decimals: number;
  /** Which key signs here: the burner's root itself, or one derived from it (derive.ts). */
  key: 'root' | KeyLabel;
  /** EIP-155 chain id. */
  chainId?: number;
  /**
   * How many of the wallet's smallest units make up one of the chain's own,
   * where the two differ. Hedera counts HBAR in 8 decimals, and so does every
   * contract there. Its relay speaks in 18 to look like other EVM networks, and
   * drops whatever does not fit.
   */
  coinUnit?: bigint;
  level: Level;
  swap: SwapPath;
  /** One plain line about a limit worth knowing before using the network. */
  note?: string;
  /** Explorer pages; {} is replaced by the id or the address. */
  explorer: { tx: string; address: string };
}

export const NETS: Record<NetId, NetDef> = {
  bsty: { id: 'bsty', family: 'utxo', name: 'GlobalBoost', ticker: 'BSTY', decimals: 8, key: 'root', level: 'full', swap: 'script', explorer: { tx: 'https://ordpool.globalboost.ai/tx/{}', address: 'https://ordpool.globalboost.ai/address/{}' } },
  btc: { id: 'btc', family: 'utxo', name: 'Bitcoin', ticker: 'BTC', decimals: 8, key: 'root', level: 'full', swap: 'script', explorer: { tx: 'https://mempool.space/tx/{}', address: 'https://mempool.space/address/{}' } },
  ltc: { id: 'ltc', family: 'utxo', name: 'Litecoin', ticker: 'LTC', decimals: 8, key: 'root', level: 'full', swap: 'script', explorer: { tx: 'https://litecoinspace.org/tx/{}', address: 'https://litecoinspace.org/address/{}' } },
  doge: { id: 'doge', family: 'utxo', name: 'Dogecoin', ticker: 'DOGE', decimals: 8, key: 'root', level: 'full', swap: 'script', note: 'Dogecoin has no SegWit, so swaps lock into an older script address (P2SH).', explorer: { tx: 'https://dogechain.info/tx/{}', address: 'https://dogechain.info/address/{}' } },
  zec: { id: 'zec', family: 'utxo', name: 'Zcash', ticker: 'ZEC', decimals: 8, key: 'root', level: 'watch', swap: 'next', note: 'Transparent address only. Shielded Zcash has no scripts, so it cannot take part in a trustless swap without first moving to a transparent address, which is public.', explorer: { tx: 'https://blockchair.com/zcash/transaction/{}', address: 'https://blockchair.com/zcash/address/{}' } },
  eth: { id: 'eth', family: 'evm', name: 'Ethereum', ticker: 'ETH', decimals: 18, key: 'evm', chainId: 1, level: 'full', swap: 'contract', explorer: { tx: 'https://etherscan.io/tx/{}', address: 'https://etherscan.io/address/{}' } },
  bsc: { id: 'bsc', family: 'evm', name: 'BNB Smart Chain', ticker: 'BNB', decimals: 18, key: 'evm', chainId: 56, level: 'full', swap: 'contract', explorer: { tx: 'https://bscscan.com/tx/{}', address: 'https://bscscan.com/address/{}' } },
  avax: { id: 'avax', family: 'evm', name: 'Avalanche', ticker: 'AVAX', decimals: 18, key: 'evm', chainId: 43114, level: 'full', swap: 'contract', note: 'The C-Chain, where Avalanche tokens and NFTs live.', explorer: { tx: 'https://snowtrace.io/tx/{}', address: 'https://snowtrace.io/address/{}' } },
  hyper: { id: 'hyper', family: 'evm', name: 'Hyperliquid', ticker: 'HYPE', decimals: 18, key: 'evm', chainId: 999, level: 'full', swap: 'contract', note: 'HYPE on HyperEVM. Balances on the Hyperliquid exchange itself (HyperCore) are not shown and cannot be swapped trustlessly.', explorer: { tx: 'https://hyperevmscan.io/tx/{}', address: 'https://hyperevmscan.io/address/{}' } },
  hedera: { id: 'hedera', family: 'evm', name: 'Hedera', ticker: 'HBAR', decimals: 18, coinUnit: 10n ** 10n, key: 'evm', chainId: 295, level: 'full', swap: 'contract', note: "Through Hedera's EVM relay. The address becomes an account with its first deposit, and some exchanges only pay to 0.0.x account numbers.", explorer: { tx: 'https://hashscan.io/mainnet/transaction/{}', address: 'https://hashscan.io/mainnet/account/{}' } },
  tron: { id: 'tron', family: 'tron', name: 'Tron', ticker: 'TRX', decimals: 6, key: 'tron', level: 'watch', swap: 'next', explorer: { tx: 'https://tronscan.org/#/transaction/{}', address: 'https://tronscan.org/#/address/{}' } },
  sol: { id: 'sol', family: 'solana', name: 'Solana', ticker: 'SOL', decimals: 9, key: 'sol', level: 'watch', swap: 'next', explorer: { tx: 'https://solscan.io/tx/{}', address: 'https://solscan.io/account/{}' } },
  near: { id: 'near', family: 'near', name: 'NEAR', ticker: 'NEAR', decimals: 24, key: 'near', level: 'watch', swap: 'next', note: 'An implicit account: 64 hex characters. It exists once something is sent to it.', explorer: { tx: 'https://nearblocks.io/txns/{}', address: 'https://nearblocks.io/address/{}' } },
  sui: { id: 'sui', family: 'sui', name: 'Sui', ticker: 'SUI', decimals: 9, key: 'sui', level: 'watch', swap: 'next', explorer: { tx: 'https://suiscan.xyz/mainnet/tx/{}', address: 'https://suiscan.xyz/mainnet/account/{}' } },
  xlm: { id: 'xlm', family: 'stellar', name: 'Stellar', ticker: 'XLM', decimals: 7, key: 'xlm', level: 'watch', swap: 'next', note: 'A Stellar account opens with a first deposit of at least 1 XLM.', explorer: { tx: 'https://stellar.expert/explorer/public/tx/{}', address: 'https://stellar.expert/explorer/public/account/{}' } },
  xrp: { id: 'xrp', family: 'xrp', name: 'XRP Ledger', ticker: 'XRP', decimals: 6, key: 'xrp', level: 'watch', swap: 'next', note: 'An XRP Ledger account opens with a first deposit that covers the ledger reserve, which stays locked in the account.', explorer: { tx: 'https://xrpscan.com/tx/{}', address: 'https://xrpscan.com/account/{}' } },
  xmr: { id: 'xmr', family: 'monero', name: 'Monero', ticker: 'XMR', decimals: 12, key: 'xmr', level: 'address', swap: 'adaptor', note: 'Receive only. Monero hides balances by design: seeing or spending them takes a Monero wallet, which the exported keys open.', explorer: { tx: 'https://blockchair.com/monero/transaction/{}', address: 'https://blockchair.com/monero' } },
};

export const NET_IDS = Object.keys(NETS) as NetId[];
export const EVM_NET_IDS: EvmNetId[] = ['eth', 'bsc', 'avax', 'hyper', 'hedera'];
export const isEvm = (net: NetId): net is EvmNetId => NETS[net].family === 'evm';
export const isUtxo = (net: NetId): net is UtxoChainId => net === 'bsty' || net === 'btc' || net === 'ltc' || net === 'doge';

export interface AssetDef {
  /** 'eth', or 'usdt@eth' for a token. */
  id: string;
  net: NetId;
  ticker: string;
  name: string;
  decimals: number;
  kind: 'native' | 'token';
  /** The token's contract (EVM, Tron) or mint (Solana). */
  contract?: string;
}

const native = (net: NetId): AssetDef => ({ id: net, net, ticker: NETS[net].ticker, name: NETS[net].name, decimals: NETS[net].decimals, kind: 'native' });
const token = (ticker: string, name: string, net: NetId, contract: string, decimals: number): AssetDef => ({ id: `${ticker.toLowerCase()}@${net}`, net, ticker, name, decimals, kind: 'token', contract });

/**
 * Tokens on the chains they mainly live on. Tests check that every address is
 * well formed (EIP-55 checksum, Base58Check, key length). That shows an address
 * was typed correctly, not whose it is: docs/UNIVERSAL.md says which ones were
 * also confirmed against public sources, and which still should be.
 */
export const ASSETS: AssetDef[] = [
  ...NET_IDS.map(native),
  token('USDT', 'Tether', 'eth', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 6),
  token('USDC', 'USD Coin', 'eth', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6),
  token('LINK', 'Chainlink', 'eth', '0x514910771AF9Ca656af840dff83E8264EcF986CA', 18),
  token('UNI', 'Uniswap', 'eth', '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', 18),
  token('AAVE', 'Aave', 'eth', '0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9', 18),
  token('PEPE', 'Pepe', 'eth', '0x6982508145454Ce325dDbE47a25d4ec3d2311933', 18),
  token('SHIB', 'Shiba Inu', 'eth', '0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE', 18),
  token('USDT', 'Tether, Binance-Peg', 'bsc', '0x55d398326f99059fF775485246999027B3197955', 18),
  token('USDC', 'USD Coin, Binance-Peg', 'bsc', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 18),
  token('CAKE', 'PancakeSwap', 'bsc', '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82', 18),
  token('USDT', 'Tether', 'avax', '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', 6),
  token('USDC', 'USD Coin', 'avax', '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', 6),
  token('USDT', 'Tether', 'tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 6),
  token('USDT', 'Tether', 'sol', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 6),
  token('USDC', 'USD Coin', 'sol', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6),
];

const byId = new Map(ASSETS.map((a) => [a.id, a]));
export const asset = (id: string): AssetDef | undefined => byId.get(id);
export const assetsOn = (net: NetId): AssetDef[] => ASSETS.filter((a) => a.net === net);

/* ---------------- amounts ---------------- */

/**
 * Amounts outside the Bitcoin family are bigints of the smallest unit: an
 * 18-decimal token does not fit a JavaScript number.
 */
export function formatUnits(amount: bigint, decimals: number, maxDecimals = decimals): string {
  const neg = amount < 0n;
  const s = (neg ? -amount : amount).toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = s.slice(s.length - decimals).slice(0, maxDecimals).replace(/0+$/, '');
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
}

/** Why an amount of a network's own coin cannot exist there, or null. */
export function coinAmountProblem(net: NetId, amount: bigint): string | null {
  const { coinUnit, ticker, decimals } = NETS[net];
  return coinUnit && amount % coinUnit !== 0n ? `${ticker} has ${decimals - (coinUnit.toString().length - 1)} decimal places. That amount has more.` : null;
}

/** Reads what a person typed. Returns null for anything that is not a plain positive amount with at most `decimals` places. */
export function parseUnits(text: string, decimals: number): bigint | null {
  const t = text.trim().replace(/,/g, '');
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (!m[1] && !m[2])) return null;
  const frac = m[2] ?? '';
  if (frac.length > decimals) return null;
  return BigInt((m[1] || '0') + frac.padEnd(decimals, '0'));
}
