# Every network, and swaps between them

This document covers what was added on top of the GlobalBoost and Bitcoin wallet: an address and a key on seventeen
networks, one adapter interface for all of them, and trustless swaps between two people across chains, inscriptions and
NFTs included. It says how each part works, what was checked and how, and where the limits are. The wallet underneath is
described in [README.md](../README.md), the mesh in [ARCHITECTURE.md](../ARCHITECTURE.md).

1. [What works today, per network](#1-what-works-today-per-network)
2. [One secret, many chains](#2-one-secret-many-chains)
3. [The adapter interface](#3-the-adapter-interface)
4. [Swaps](#4-swaps)
5. [Inscriptions and NFTs in a swap](#5-inscriptions-and-nfts-in-a-swap)
6. [Privacy and security](#6-privacy-and-security)
7. [Limits, said plainly](#7-limits-said-plainly)
8. [How it was tested, and what was not](#8-how-it-was-tested-and-what-was-not)
9. [Before real use](#9-before-real-use)
10. [What comes next, family by family](#10-what-comes-next-family-by-family)
11. [Has this been done before?](#11-has-this-been-done-before)

## 1. What works today, per network

Three levels, and the interface shows the same words:

- **Send, receive and swap.** The wallet reads the network, builds and signs transactions for it, and can lock a swap on it.
- **Receive and watch.** The burner has an address and shows its balance. Sending is not built yet.
- **Receive only.** The burner has an address. The balance cannot be read from a browser.

Whatever the level, the key for each network can be shown in the form that network's own wallets import, so nothing a
burner receives depends on this page.

| Network | Coin | Level | Swap lock | Tokens and collectibles |
|---|---|---|---|---|
| GlobalBoost | BSTY | send, receive, swap | script (P2WSH) | GlobalBoost Ordinals, as before |
| Bitcoin | BTC | send, receive, swap | script (P2WSH) | Bitcoin Ordinals, as before |
| Litecoin | LTC | send, receive, swap | script (P2WSH) | none shown; small coins are held back |
| Dogecoin | DOGE | send, receive, swap | script (P2SH) | none shown; small coins are held back |
| Ethereum | ETH | send, receive, swap | contract | USDT, USDC, LINK, UNI, AAVE, PEPE, SHIB; ERC-721, ERC-1155 |
| BNB Smart Chain | BNB | send, receive, swap | contract | USDT, USDC, CAKE; ERC-721, ERC-1155 |
| Avalanche (C-Chain) | AVAX | send, receive, swap | contract | USDT, USDC; ERC-721, ERC-1155 |
| Hyperliquid (HyperEVM) | HYPE | send, receive, swap | contract | ERC-721, ERC-1155 |
| Hedera (EVM relay) | HBAR | send, receive, swap | contract | NFTs that Hedera exposes as ERC-721 |
| Zcash, transparent | ZEC | receive and watch | next | |
| Tron | TRX | receive and watch | next | USDT balance |
| Solana | SOL | receive and watch | next | USDT, USDC balances |
| NEAR | NEAR | receive and watch | next | |
| Sui | SUI | receive and watch | next | |
| Stellar | XLM | receive and watch | next | |
| XRP Ledger | XRP | receive and watch | next | |
| Monero | XMR | receive only | needs adaptor signatures | |

That covers every asset on the list this work started from: LTC, DOGE, BNB, USDT, ETH, SOL, TRX, XMR, ZEC, HYPE, LINK,
SUI, PEPE, UNI, USDC, NEAR, SHIB, XRP, CAKE, HBAR, XLM, AAVE and AVAX, next to BSTY and BTC. Seventeen of the
twenty-five can be sent and swapped from this wallet; eight can be received, and seven of those watched.

"Works" in this table means: the code exists and passes its tests against chains that run in memory. **None of it has
touched a live network yet.** Section 8 says exactly what that leaves open.

## 2. One secret, many chains

A burner is still one random 32-byte secret made by the browser, encrypted at rest with the device key and the optional
PIN. There is no seed phrase, and the vault did not change. `src/core/derive.ts` turns that secret into a key for each
family:

```
Bitcoin family (GlobalBoost, Bitcoin, Litecoin, Dogecoin, transparent Zcash)
    the secret itself is the private key, as it always was here

everything else
    okm = HKDF-SHA256(ikm = secret, salt = "GlobalBoost Burner/derive v1", info = label)

    label "evm", "tron"                secp256k1   key = (first 48 bytes of okm as a number mod (n - 1)) + 1
    label "sol", "near", "sui", "xlm"  ed25519     seed = first 32 bytes of okm
    label "xrp"                        ed25519     a 16-byte family seed; key = first half of SHA-512(seed)
    label "xmr"                        Monero      spend = 32 bytes of okm, little-endian, mod l
                                                   view  = Keccak-256(spend) mod l
```

One `evm` key serves Ethereum, BNB Smart Chain, Avalanche, HyperEVM and Hedera, so the address is the same on all five.

**Why derive.** A derived key cannot be linked to another one or to the secret by anybody who sees it, and a leak or a
signing bug on one family says nothing about the rest. HKDF runs one way: a derived key that leaks does not expose the
burner's secret or its GlobalBoost and Bitcoin coins.

**Why the Bitcoin family shares the secret.** GlobalBoost and Bitcoin already did, and changing that would change
addresses people hold coins at. The cost is that the same public key hash appears on each of those chains, so a
burner's Litecoin and Bitcoin addresses can be matched to each other by anyone who looks.

**Backups** are unchanged. The secret restores everything, on any device, with this file. The export screen of each
network shows that network's own format: WIF for the Bitcoin family, a hex key for EVM and Tron, a Base58 secret key for
Solana, `ed25519:` for NEAR, `suiprivkey` for Sui, an `S...` seed for Stellar, an `sEd...` family seed for the XRP
Ledger, and address, spend key and view key for Monero.

The swap secret of an offer is derived the same way, from the burner's secret and a random nonce that is stored with
the swap. No secret is ever written down, and a reload can still collect or refund.

## 3. The adapter interface

`src/chain/adapter.ts` gives every network one shape:

```ts
interface ChainAdapter {
  getBalance(address, assets)         // coin and tokens
  getHistory(address)                 // empty where the network has no public index
  getAssets(address, tracked?)        // inscriptions, NFTs
  getAssetDetail(id)
  estimateFee()
  buildUnsignedTx(from, intent)       // coins, nonce, fees: what a signer needs, nothing signed
  broadcastSignedTx(raw)              // relays bytes, returns the id
  readLock(terms, side)               // what the chain shows about one lock of a swap
  isMined(txid)
}
```

An adapter never sees a key and never decides what a transaction does. `buildUnsignedTx` gathers facts from the network,
`src/core` builds and signs from them, the result is shown in full, and only then `broadcastSignedTx` is called with
exactly those bytes. This is the rule the wallet already had, extended.

| File | Networks | Server it speaks to |
|---|---|---|
| `utxo.ts` | GlobalBoost, Bitcoin (through the providers they always had), Litecoin, Dogecoin | Ordpool, Esplora, Blockbook |
| `evm.ts` | Ethereum, BNB Smart Chain, Avalanche, HyperEVM, Hedera | plain JSON-RPC |
| `watch.ts` | Zcash, Tron, Solana, NEAR, Sui, Stellar, XRP Ledger | one public read each |
| `demo-multi.ts` | all of them, in demo mode | none |

Every endpoint is public, needs no key, and can be replaced in Settings. The defaults are in `src/chain/endpoints.ts`.

Two things a plain JSON-RPC node cannot do are left undone on purpose rather than handed to an indexing service behind
your back: listing an address's history, and listing its NFTs. EVM history is empty, and NFTs are the ones you add by
contract and token id, each checked on chain (`ownerOf`, `balanceOf`) before it is shown.

## 4. Swaps

Two people, two chains, no one in between. The mechanism is the classic hash-timelock, chosen because every chain that
can run a script or a contract can check a SHA-256 hash and a clock.

```
  maker (has a secret s, publishes h = SHA-256(s))                 taker
    │  offer: what I give, what I want, my keys, h                   │
    ├───────────────────────────────────────────────────────────────►│
    │                    answer: the taker's keys, the two refund times
    │◄───────────────────────────────────────────────────────────────┤
    │  locks GIVE on chain A: "to the taker with s, or back to me after T2"
    │                                                                │  sees that lock on chain A,
    │                                                                │  checks it against the terms,
    │                                                                │  waits for confirmations
    │              locks WANT on chain B: "to the maker with s, or back to me after T1"
    │  collects WANT with s. Now s is public on chain B.             │
    │                                                                │  reads s from chain B,
    │                                                                │  collects GIVE with it
```

`T1` (the taker's refund) comes first, `T2` (the maker's) at least six hours later. By default each is twelve hours
after the one before.

After the two messages at the top, nothing else has to be delivered. Each wallet finds the other's lock by computing
its address or id from the terms and asking the chain. A closed tab, a lost connection or a week of silence change
nothing about what the chains say, and the wallet picks up from there.

### The rules that make it atomic

They live in one pure function, `nextStep()` in `src/core/swap/engine.ts`: terms, role, what both chains show and the
clock go in, one step comes out.

1. The taker locks only after seeing the maker's lock on chain, exactly as agreed, with enough confirmations.
2. The maker shows the secret only while the taker's lock still has two hours to run. Later, the taker could refund
   and then use the secret anyway.
3. The maker's refund time is at least six hours after the taker's, so the taker has that long to collect once the
   secret is out.
4. A side that has been paid never takes its own lock back.
5. Whoever sees the secret on one chain uses it on the other at once.

Before either side locks, the terms are checked (`termsProblem`), and the maker checks that the answer is its own offer
with nothing changed but the taker's keys and the times (`termsMatchOffer`).

### The lock on Bitcoin-style chains

`src/core/swap/htlc-utxo.ts`. One output script:

```
OP_IF
  OP_SIZE 32 OP_EQUALVERIFY OP_SHA256 <h> OP_EQUALVERIFY <recipient key>
OP_ELSE
  <refund time> OP_CHECKLOCKTIMEVERIFY OP_DROP <sender key>
OP_ENDIF
OP_CHECKSIG
```

P2WSH on GlobalBoost, Bitcoin and Litecoin; P2SH on Dogecoin, which has no SegWit. The secret must be exactly 32 bytes,
so a secret cannot be made too large for the other chain to accept. It uses only rules these chains have enforced for
years.

### The lock on EVM chains

`contracts/BurnerHTLC.sol`, about 160 lines, and `src/core/swap/htlc-evm.ts`. One contract per network holds coins,
ERC-20 amounts, ERC-721 tokens and ERC-1155 tokens. It has no owner, no fee, no upgrade and no pause. An asset can only
leave to the recipient named in the lock (with the secret, before the time) or back to the sender (after it).

- **Anyone may send the redeem or the refund.** The caller decides nothing. That matters because fees on an EVM chain
  are paid in its coin: a person who receives USDT into a burner with no ETH can still be paid, if the other side or a
  neighbour sends the transaction.
- **The id of a lock is a hash of its terms**, chain id and contract address included. Both sides compute it without
  reading events, and a lock that differs in any field is a different lock.
- **The wallet trusts a lock only inside this exact contract.** Before reading or making a lock it hashes the code at
  the address and compares it with the hash of the compiled source (`HTLC_CODE_HASH`). The offer names the address;
  the code decides.
- Tokens that return nothing (USDT on Ethereum) and tokens that refuse to change a non-zero approval are handled.
  Tokens that take a fee on transfer are refused, because the lock would not hold what the terms say.
- It is compiled for the EVM as of the Merge ("paris"), so the same bytes run on every network above.

## 5. Inscriptions and NFTs in a swap

**An inscription** is a position inside a coin. The lock must not move it.

- `buildLock` in `src/core/tx.ts` puts the inscribed coin in as the first input and the lock out as the first output,
  worth the whole coin plus a reserve. Units flow first in, first out, so the inscription sits at the same offset in
  the lock as it did in the owner's coin, and the reserve sits behind it.
- Collecting or refunding spends that one output into one output and takes the fee from the end. `keep` is the size of
  the original coin; the builders refuse to cut into it.
- The other side checks the lock twice before acting on it: the raw lock transaction has that shape (first input is the
  coin named in the terms, lock is the first output, value as agreed), and the inscription index says the inscription
  is in the lock now, inside the part that is never spent on fees.
- An inscribed coin is still never spent as money. The lock builder only takes it when it is named as the carried coin.

**An NFT** is locked with one transaction and no approval: the owner calls the token's own `safeTransferFrom` to the
lock contract and passes the terms as data; the token contract tells the lock contract, which records them. The other
side checks the lock's id and also asks the token contract who holds the token.

Put together, a GlobalBoost or Bitcoin inscription can be swapped for an ERC-721 on Ethereum, BNB Smart Chain,
Avalanche, HyperEVM or Hedera, and the test suite does exactly that from offer to both arrivals.

## 6. Privacy and security

What did not change: keys are encrypted at rest, only `withKey()` sees them, every transaction is signed first and shown
in full, inscriptions are never spent as money, and there is no server of ours.

| Topic | What is done | What remains |
|---|---|---|
| Linking a burner's addresses | Each family outside Bitcoin's has its own derived key. | Inside the Bitcoin family the key is shared (section 2). |
| The servers | Public, key-free, replaceable one by one, including by a proxy or an onion gateway of your own. | Each default server sees the address it is asked about, and your IP address. |
| Indexers | None is asked about your NFTs or your EVM history. | You add NFTs by hand. |
| The two halves of a swap | | **Both locks carry the same hash**, so anyone can match them across the two chains. This is how hash-timelocks work. Swaps that leave no such link need adaptor signatures (section 10). |
| A lock contract that lies | The code at the address is hashed and compared before any lock is trusted or made. | The contract has not had an outside review (section 9). |
| An offer that was tampered with on the way | Fund safety does not depend on the offer being authentic: each side builds both locks itself from the terms and checks the other lock on chain. A changed address makes the swap fail and refund, not pay a thief. | Offers are not signed yet, so an offer does not prove which burner made it. |
| Heat | Sends and swap steps on every network warm the burner, and so does a balance over the safe-to-leave line you set for any asset. | There is no price feed, so each asset has its own line rather than one total. |
| Burning | The burn screen says what the burner still holds on other networks and refuses to be casual about a swap with something locked. | Sweeping the other networks is done by hand, one send each. |

## 7. Limits, said plainly

- **Being away can cost the taker.** Once the maker has collected, the taker has until the maker's refund time (six
  hours at the least, twelve by default) to collect. A taker who stays offline past that can lose their side while the
  maker takes theirs back. A browser has no server to press the button for it. The wallet says this before a lock is
  made, shows the time to be back by, and collects by itself whenever it is open.
- **The maker can walk away for free.** Between the taker's lock and the taker's refund time, the maker may collect or
  not, depending on where prices went. The taker gets everything back, but was tied up. Short windows shrink this; it
  cannot be removed from a two-lock swap.
- **Fees.** Four transactions in all, two on each chain, and whoever collects on an EVM chain needs a little of its
  coin unless somebody else sends the transaction for them.
- **Nothing here has run on a live network** (section 8), and **the lock contract is not deployed anywhere yet**
  (section 9).
- **Offers travel as a link or a QR code** in this version, and the answer the same way. They can be pasted into a
  conversation with a person, which is sealed. Carrying them over the mesh and Nostr by themselves is next.
- **Monero and shielded Zcash cannot take part in a hash-timelock swap.** Neither has scripts. Monero needs a different
  protocol (adaptor signatures, with a Monero wallet in the browser); shielded Zcash would first have to move to a
  transparent address, which is public. Section 10.
- **Tip mode, session keys and encrypted notes** still work on GlobalBoost and Bitcoin only.
- **Hyperliquid** means HYPE on HyperEVM. Balances on the exchange itself (HyperCore) are not read and cannot be locked.
- **Hedera** is reached through its EVM relay. A new address becomes an account with its first deposit, and services
  that only pay to `0.0.x` account numbers cannot pay it before that.
- **Litecoin and Dogecoin inscriptions** are not shown. With no index to ask, coins small enough to carry one
  (10,000 litoshis, 0.01 DOGE) are held back and never spent as money.

## 8. How it was tested, and what was not

`npm test` runs 208 tests. The 110 that existed before all still pass unchanged. The 98 new ones:

| File | What it proves |
|---|---|
| `tests/chainkeys.test.ts` | Derivation, every address format, every export format, the asset registry. |
| `tests/evm.test.ts` | RLP, EIP-1559 and legacy signing, ABI encoding: byte for byte what ethers 6 produces. |
| `tests/swap-evm.test.ts` | The contract in a real EVM (ethereumjs): coins, ERC-20 (including a USDT-like and a fee-taking token), ERC-721, ERC-1155, wrong secret, early refund, late redeem, reentrancy, a forged NFT hook. Also that the shipped bytecode is exactly what the source compiles to. |
| `tests/swap-utxo.test.ts` | The lock script on all four Bitcoin-style chains: lock, collect, refund, forgeries, and an inscription going through whole. |
| `tests/swap.test.ts` | Offers, terms, every branch of the decision engine, and whole swaps on two chains at once: inscription for NFT, BSTY for a token, and both refund paths. |
| `tests/adapters.test.ts` | Esplora, Blockbook and the watch readers against canned answers; the EVM adapter against the real EVM; the Bitcoin-style adapter reading a lock, its confirmations, its inscription and its secret. |
| `tests/swap-wallet.test.ts` | The wallet's own state layer in demo mode: vault, derivation, signing, a swap from offer to collected. |

**Independent second opinions.** A test that only compares code with itself proves little, so:

- Every address and exported key in `chainkeys.test.ts` was first computed with that chain's reference software (ethers,
  @solana/web3.js, @stellar/stellar-base, ripple-keypairs, @mysten/sui, the Python monero library, and a separate
  Base58Check and BIP173 implementation), and only then written into the test.
- Every spend of a lock script is accepted or refused in the tests by `tests/helpers/script.ts`, a script machine
  written from the BIPs that shares no code with the wallet. The same redeem and refund transactions, on all four
  chains, were additionally run once through bitcore-lib's full interpreter with strict flags, and accepted.
- The demo was driven in a real browser (headless Chrome): an offer, the lock preview, the hold, and the swap to its
  end, with no console errors.

The reference-software and bitcore runs were done once while writing this. They are not part of `npm test`.

**Token contracts.** All fifteen addresses in `src/core/assets.ts` pass their format check in the tests (EIP-55
checksum, Tron Base58Check, a 32-byte Solana key). Five were confirmed against public sources while writing this: PEPE
on Ethereum, USDC and USDT on Avalanche, USDT and USDC on Solana. Confirm the other ten against the issuers' own pages
before real use; a checksum shows an address was typed correctly, not whose it is.

**Not checked. Read this as a list of things that may still be wrong:**

- **No live network at all.** Not one default server in `src/chain/endpoints.ts` was called. Whether each allows
  requests from a browser page, and whether Blockbook and TronGrid answer exactly as their documentation says, is
  unknown. Each is one line to replace.
- No real transaction on Litecoin, Dogecoin or any EVM chain. Fee handling on Dogecoin follows Dogecoin Core's
  documented defaults (0.01 DOGE per kilobyte, 0.01 DOGE dust limit).
- Hedera's relay and HyperEVM are assumed to behave like any EVM JSON-RPC endpoint. That is their stated design, and
  it is untested here.
- The contract has had no outside review.
- No iPhone, no Safari, no Firefox for the new screens.

## 9. Before real use

In this order:

1. **Try the read paths live.** Open *All networks* with demo data off and see which servers answer from a browser.
2. **Have the contract reviewed** by someone who did not write it. It is small on purpose.
3. **Deploy it** on each EVM network, from the Swap screen (*Set it up*) or with any tool from `contracts/BurnerHTLC.json`.
   It has no owner and no constructor arguments, so it does not matter who deploys it. Put the addresses into
   `SWAP_CONTRACTS` in `src/chain/endpoints.ts` so every user gets them; wallets check the code at each address anyway.
4. **Swap pocket amounts** on test networks first, then on the real ones, both roles, including one swap that is left
   to refund on purpose.

`npm run contracts` recompiles the contract and rewrites the artifact. A test fails when the two drift apart.

## 10. What comes next, family by family

Each of these chains can check a SHA-256 hash and a time, so each can join the same swaps without changing the engine:
a family needs its transactions built and signed in `src/core`, a `readLock` in its adapter, and tests.

| Family | How it would lock |
|---|---|
| Tron | The same Solidity contract, compiled for Tron's virtual machine. |
| XRP Ledger | The ledger's own escrow, which takes a SHA-256 condition and a cancel time. No contract needed. |
| Stellar | A hash signer and time bounds on a holding account, both built into the ledger. |
| Solana, Sui, NEAR | A small program on each, with the same three entry points as the contract. |
| Zcash, transparent | The same script as Bitcoin in a P2SH address; Zcash's own transaction format has to be written first. Shielded funds would have to be unshielded before a swap and can be shielded again after, and the hop in between is public. |
| Monero | No scripts, so no hash-timelock. The known way is the adaptor-signature protocol used by Bitcoin and Monero swap tools: a shared Monero key split between the two sides, and signatures on the other chain that reveal one half. It needs a Monero wallet running in the browser (a large WebAssembly module) and a proof across two curves. It also only pairs Monero with a chain that has scripts. |

After the families: offers over the mesh and Nostr, signed by the burner; swaps that leave no shared hash on chain
(adaptor signatures on the Bitcoin family, which has Taproot); a neighbour who collects for you when you are away.

## 11. Has this been done before?

Trustless swaps in a browser are not new, and the README does not claim they are. Komodo ran atomic swaps in a web
browser in 2019 ([Decrypt](https://decrypt.co/12783/komodo-makes-big-upgrade-to-its-atomic-swap-technology)), Liquality
shipped a browser wallet built on hash-timelocks in 2020
([CoinDesk](https://www.coindesk.com/consensys-liquality-atomic-swap-wallet-defi/)), and Stacks publishes a contract
that swaps Ordinals for STX ([Stacks docs](https://docs.stacks.co/cookbook/clarity/example-contracts/ordinals-swap)).

What a short search did not turn up is this combination: a wallet with no seed phrase and no installation, whose key
never leaves the browser, swapping an inscription on Bitcoin or GlobalBoost for an NFT on another chain by
hash-timelock, with the inscription's position preserved through the lock. The README says "to our knowledge" for that
reason, and the line should be corrected the day someone shows an earlier one.
