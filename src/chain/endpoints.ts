/**
 * Default public servers for the networks beyond GlobalBoost and Bitcoin (those
 * two keep theirs in core/networks.ts). All are key-free, and every one can be
 * replaced in Settings by a server of your own.
 *
 * Each was tried live, from a web page like this one, in December 2026
 * (docs/UNIVERSAL.md has the details). Public servers change hands and rules,
 * so a name that stops answering is a matter of when: the wallet says which one
 * failed and never shows a failed read as an empty balance.
 */
import type { EvmNetId, NetId } from '../core/assets';

export type EndpointKey = Exclude<NetId, 'bsty' | 'btc' | 'xmr'> | 'ipfs';

export const NET_ENDPOINTS: Record<EndpointKey, string> = {
  /** Esplora-compatible (a mempool fork). A URL that does not end in /api is read as a Blockbook server. */
  ltc: 'https://litecoinspace.org/api',
  /** Blockbook. Trezor's own servers turn web pages away; this one does not. */
  doge: 'https://blockbookdogecoin.app.runonflux.io',
  /** A Zcash explorer's API. An address that does not end in /api or /api/v1 is read as a Blockbook server. */
  zec: 'https://mainnet.zcashexplorer.app/api/v1',
  eth: 'https://ethereum-rpc.publicnode.com',
  bsc: 'https://bsc-dataseed.bnbchain.org',
  avax: 'https://api.avax.network/ext/bc/C/rpc',
  hyper: 'https://rpc.hyperliquid.xyz/evm',
  /** Hashio's operator describes it as meant for development and testing. For real use, set a relay of your own here. */
  hedera: 'https://mainnet.hashio.io/api',
  tron: 'https://api.trongrid.io',
  sol: 'https://solana.publicnode.com',
  /** If this one stops answering, https://near.drpc.org speaks the same language. */
  near: 'https://free.rpc.fastnear.com',
  /** GraphQL. The JSON-RPC servers are gone. */
  sui: 'https://graphql.mainnet.sui.io/graphql',
  xlm: 'https://horizon.stellar.org',
  xrp: 'https://xrplcluster.com',
  /** Where ipfs:// pictures and metadata of NFTs are fetched from. */
  ipfs: 'https://ipfs.filebase.io/ipfs/',
};

export const ENDPOINT_LABEL: Record<EndpointKey, string> = {
  ltc: 'Litecoin: Esplora (ends in /api) or Blockbook (no /api)',
  doge: 'Dogecoin: Blockbook (no /api) or Esplora (ends in /api)',
  zec: 'Zcash: explorer (ends in /api or /api/v1) or Blockbook',
  eth: 'Ethereum: JSON-RPC',
  bsc: 'BNB Smart Chain: JSON-RPC',
  avax: 'Avalanche C-Chain: JSON-RPC',
  hyper: 'HyperEVM: JSON-RPC',
  hedera: 'Hedera: JSON-RPC relay',
  tron: 'Tron: TronGrid API',
  sol: 'Solana: JSON-RPC',
  near: 'NEAR: JSON-RPC',
  sui: 'Sui: GraphQL',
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
