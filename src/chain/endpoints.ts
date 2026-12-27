/**
 * Default public servers for the networks beyond GlobalBoost and Bitcoin (those
 * two keep theirs in core/networks.ts). All are key-free, and every one can be
 * replaced in Settings by a server of your own.
 *
 * They were chosen from each project's own documentation. None could be
 * exercised from where this code was written, so treat the list as a starting
 * point and see docs/UNIVERSAL.md for what has and has not been tried live.
 */
import type { EvmNetId, NetId } from '../core/assets';

export type EndpointKey = Exclude<NetId, 'bsty' | 'btc' | 'xmr'> | 'ipfs';

export const NET_ENDPOINTS: Record<EndpointKey, string> = {
  /** Esplora-compatible (a mempool fork). A URL that does not end in /api is read as a Blockbook server. */
  ltc: 'https://litecoinspace.org/api',
  /** Blockbook. */
  doge: 'https://doge1.trezor.io',
  zec: 'https://zec1.trezor.io',
  eth: 'https://ethereum-rpc.publicnode.com',
  bsc: 'https://bsc-dataseed.bnbchain.org',
  avax: 'https://api.avax.network/ext/bc/C/rpc',
  hyper: 'https://rpc.hyperliquid.xyz/evm',
  hedera: 'https://mainnet.hashio.io/api',
  tron: 'https://api.trongrid.io',
  sol: 'https://api.mainnet-beta.solana.com',
  near: 'https://rpc.mainnet.near.org',
  sui: 'https://fullnode.mainnet.sui.io',
  xlm: 'https://horizon.stellar.org',
  xrp: 'https://xrplcluster.com',
  /** Where ipfs:// pictures and metadata of NFTs are fetched from. */
  ipfs: 'https://ipfs.io/ipfs/',
};

export const ENDPOINT_LABEL: Record<EndpointKey, string> = {
  ltc: 'Litecoin: Esplora API or Blockbook',
  doge: 'Dogecoin: Blockbook or Esplora API',
  zec: 'Zcash: Blockbook',
  eth: 'Ethereum: JSON-RPC',
  bsc: 'BNB Smart Chain: JSON-RPC',
  avax: 'Avalanche C-Chain: JSON-RPC',
  hyper: 'HyperEVM: JSON-RPC',
  hedera: 'Hedera: JSON-RPC relay',
  tron: 'Tron: TronGrid API',
  sol: 'Solana: JSON-RPC',
  near: 'NEAR: JSON-RPC',
  sui: 'Sui: JSON-RPC',
  xlm: 'Stellar: Horizon',
  xrp: 'XRP Ledger: JSON-RPC',
  ipfs: 'IPFS gateway for NFT pictures',
};

/**
 * Where the BurnerHTLC lock contract lives on each EVM network. Empty until it
 * has been deployed there: anybody can deploy it from the Swap screen, it has
 * no owner, and every wallet checks the code at the address before trusting a
 * lock in it. Addresses put here ship as the defaults for everyone.
 */
export const SWAP_CONTRACTS: Partial<Record<EvmNetId, string>> = {};
