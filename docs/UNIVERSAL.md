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
| BNB Smart Chain | BNB | send, receive, swap | contract | USDT and USDC as issued there by Binance, CAKE; ERC-721, ERC-1155 |
| Avalanche (C-Chain) | AVAX | send, receive, swap | contract | USDT, USDC; ERC-721, ERC-1155 |
| Hyperliquid (HyperEVM) | HYPE | send, receive, swap | contract | ERC-721, ERC-1155 |
| Hedera (EVM relay) | HBAR | send, receive, swap | contract | NFTs: contracts are sent and swapped; Hedera's native ones can be sent, not swapped |
| Zcash, transparent | ZEC | receive and watch | next | |
| Tron | TRX | receive and watch | next | USDT balance |
| Solana | SOL | receive and watch | next | USDT, USDC balances |
| NEAR | NEAR | receive and watch | next | |
| Sui | SUI | receive and watch | next | |
| Stellar | XLM | receive and watch | next | |
| XRP Ledger | XRP | receive and watch | next | |
| Monero | XMR | receive only | needs adaptor signatures | |

That covers every asset on the list this work started from: LTC, DOGE, BNB, USDT, ETH, SOL, TRX, XMR, ZEC, HYPE, LINK,
SUI, PEPE, UNI, USDC, NEAR, SHIB, XRP, CAKE, HBAR, XLM, AAVE and AVAX, next to BSTY and BTC. Of those twenty-five:

- **Seventeen can be sent** from this wallet. Eight can be received, and seven of those watched.
- **Four can be swapped as things stand:** BSTY, BTC, LTC and DOGE, for each other. Their lock is a script and needs
  nothing set up.
- **Thirteen more can be swapped once the lock contract is on their network** (section 9). It is on none of them yet.

"Works" in this table means: the code exists, passes its tests against chains that run in memory, and **reads the live
networks correctly**. Nothing has been sent on a live network by this layer yet: no payment, no lock, no contract.
Section 8 says exactly what was tried and what that leaves open.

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
the swap. No secret is written down before a chain has shown it to everyone, and a reload can still collect or refund.

## 3. The adapter interface

`src/chain/adapter.ts` gives every network one shape:

```ts
interface ChainAdapter {
  getBalance(address, assets, missed) // coin and tokens; `missed` is told what could not be read
  getHistory(address)                 // empty where the network has no public index
  getAssets(address, tracked?)        // inscriptions, NFTs
  getAssetDetail(id)
  estimateFee()
  buildUnsignedTx(from, intent)       // coins, nonce, fees: what a signer needs, nothing signed
  broadcastSignedTx(raw)              // relays bytes, returns the id
  readLock(terms, side, known?)       // what the chain shows about one lock of a swap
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
| `watch.ts` | Zcash, Tron, Solana, NEAR, Sui, Stellar, XRP Ledger | one public read each: an explorer API, TronGrid, JSON-RPC, GraphQL (Sui), Horizon |
| `demo-multi.ts` | all of them, in demo mode | none |

Every endpoint is public, needs no key, and can be replaced in Settings. The defaults are in `src/chain/endpoints.ts`.
Litecoin and Dogecoin take an Esplora server when its address ends in `/api` and a Blockbook server otherwise; Zcash
takes an explorer when its address ends in `/api` or `/api/v1`. An answer that does not fit says which ending to try.

**A failed read is never a zero.** An account that does not exist yet reads as empty, because the network says so in its
own words. Everything else that is not a balance is an error, and the interface shows it as one. A busy server is asked
again after a pause; a broadcast is never repeated. On an EVM network one unreadable token is named and the rest shown.

What one server does differently, and what the wallet does about it:

| Server | Its habit | What the wallet does |
|---|---|---|
| Ordpool (GlobalBoost) | The height is JSON at `/blocks/tip`. The Esplora route `/blocks/tip/height` does not exist. | Reads the first. |
| ordinals.com | `/output` and `/address` answer 406 about every fourth time; `/r/utxo` does not. | Asks `/r/utxo` first. A coin nobody could check is held back, whatever its size. |
| Blockbook (Dogecoin) | Fee estimates stop at 25 blocks. A missing transaction is a 400. A waiting spend is not marked on the coin. | Asks for 25 at most, reads that 400 as "not found", and looks for waiting spends at the address. |
| Hashio (Hedera) | The relay counts HBAR in 18 decimals, contracts there in 8. Its operator calls it meant for development and testing. | Converts between the two, and refuses amounts finer than 8 decimals. Set a relay of your own for real use. |
| HyperEVM | Answers a question about an old block with the newest state. | Counts confirmations from the block in which this wallet first saw the lock. |
| Solana (publicnode) | Does not list an owner's token accounts. | Works out the address of the one account wallets pay into, and reads that. Tokens in any other account are not shown. |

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
nothing about what the chains say, and the wallet picks up from there. While it is open and unlocked it looks after
every swap that has something locked, whichever screen is showing.

On a Bitcoin-style chain anybody can send small change to a lock's address, as often as they like. So the lock is not
looked for among recent transactions: only a coin that holds what was agreed counts, and its raw transaction is checked.
Once found, that coin is noted with the swap and followed directly. The signed transaction that made this wallet's own
lock is noted too; if the network drops it, the same one is sent again, never a second one.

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
6. A chain that cannot be read is unknown, not empty. Each side is judged by itself: trouble on one chain never delays a
   collect or refund the other already allows, never starts a lock, and is shown by name.

Confirmations before the other side is trusted: 3 on GlobalBoost, 1 on Bitcoin, 2 on Litecoin, 6 on Dogecoin, 3 on
Ethereum, 10 on BNB Smart Chain, 2 on Avalanche and HyperEVM, 1 on Hedera. On HyperEVM, and on any EVM node that keeps no
history, they are counted from the block in which this wallet first saw the lock.

Before either side locks, the terms are checked (`termsProblem`), and the maker checks that the answer is its own offer
with nothing changed but the taker's keys and the times (`termsMatchOffer`).

### Offers that wait for a taker

A link is fine when you know who to send it to. To be found by somebody you do not know, an offer hangs on the **swap
board of Ordpool** (`ordpool.globalboost.ai/swap`), which lists BSTY against LTC, DOGE and BTC. Anybody can look there,
in the wallet (*Swap*, *Find one on the Ordpool board*) or on the website, and take one. There are two kinds:

| | Open offer | Offer with coins set aside |
|---|---|---|
| **Before anybody takes it** | Nothing is on a chain. | The maker's coins sit in an output of their own, made for this offer. Anybody can check that they are there. |
| **What the maker does** | Creates it. Sends it as a link, or taps *List it on Ordpool*. When it is taken: reviews the lock and holds. | One hold: *set aside and list*. When it is taken, the wallet locks by itself. |
| **When nobody takes it** | It runs out. | The coins come back by themselves when it runs out, or whenever the maker wants them. |
| **Badge** | *Open offer* | *Coins set aside*, in green |

```
  maker                                       Ordpool board                                taker
    │  one hold: sets GIVE aside on chain A        │                                          │
    ├── offer, with the coin it names ────────────►│                                          │
    │                                              │◄──────────────── browses ────────────────┤
    │                                              │       checks that coin on chain A itself  │
    │                                              │◄──────────── answer: their keys ─────────┤
    ├── reads the answers with its manage code ───►│                                          │
    │  checks that the taker holds WANT            │                                          │
    │  moves the set-aside coin into the lock: "to this taker with s, or back to me after T2" │
    │                                              │            from here on, a swap as above: │
    │                                              │            lock seen, confirmed, then theirs
```

**Why the coins are set aside and not locked.** The obvious wish is to lock first and find a taker later. It cannot be
done safely, here or with any two-lock swap. A lock names who may open it with the secret, and before somebody has taken
the offer there is nobody to name. A lock without a name, or with the maker's own, opens with the secret alone, and the
maker is the one who knows the secret: they could collect the taker's coins and then their own back again, hours before
any refund time. A taker who checks the hash, the amount, the time and the confirmations would find everything in order
and lose everything. `tests/swap-listing.test.ts` plays that theft through, step by step. The contract on EVM networks
refuses a lock without a recipient as well. What would change this is a chain that can restrict where a coin
goes next (a covenant), which none of these four can.

So the wallet does what can be done and calls it what it is. Set-aside coins show that the maker has them, in full, for
this offer and no other. They do not show that the maker will stay. **Rule 1 stands unchanged:** a taker locks only after
seeing a lock made for them, exactly as agreed, with enough confirmations.

**The script.** `src/core/swap/setaside.ts`:

```
<offer hash> OP_DROP <maker key> OP_CHECKSIG
```

P2WSH on GlobalBoost, Bitcoin and Litecoin, P2SH on Dogecoin. The hash and the key are both in the offer. The coin holds
the amount offered plus a reserve for the fee of the lock: three times the fee of the day, and never less than a floor.
What the fee does not use comes back with the lock. Should fees climb past the reserve, the lock goes out with all of it,
says that it may take a while, and still holds exactly what was agreed.

**What keeps this safe for the maker:**

- The hold covers two things, and the preview says so: setting the coins aside now, and locking them, as shown, for
  whoever takes the offer. The wallet checks the answer as it always did (`termsMatchOffer`), asks the engine as it always
  did (`nextStep`), and refuses to send a lock that is made from anything but the coin that was set aside. There is one
  coin, so there can never be two locks.
- It locks only for a taker whose key holds what they are to pay, and only when both chains answer. Otherwise anybody
  could tie up every offer on the board for a day, at no cost, by answering with an empty wallet. Somebody who does hold
  the coins can still take an offer and walk away. Then the lock comes back after 24 hours, as in any swap.
- The record is written down before the transaction leaves. If the network drops it, the same one is sent again. If the
  browser forgets everything, *Swap*, *Imported this burner, or cleared this browser?* finds the coins from the key and the
  chains alone: the offer's secret is named after the coin that paid first.
- What to do next with a waiting offer is one pure function as well, `nextOfferStep()` in `src/core/swap/listing.ts`.

**The maker has to come back.** An answer is good for nine hours (the taker's twelve-hour window, less the three the
engine needs). A maker whose wallet stays closed longer than that misses it. Nobody loses anything; the offer waits for
the next one. A wallet with a PIN has to be unlocked as well.

### For the board, and for anybody else who reads offers

An offer is still the text of `encodeOffer`: `o` and base64url of a JSON with its keys in order. One with coins set aside
has one more field:

```json
"setAside": { "txid": "<64 hex>", "vout": 0, "value": 25000001900 }
```

Nothing else changed, and the version is still 1. Older wallets and the board as it is today (ordpool-globalboost 1.3.0)
keep the field and hand it on unread, and an answer must repeat it like the rest of the offer. The board needs no change
for any of this to work. To show on the website that an offer's coins are there, it would:

1. Build the script above from `hash` and `maker.give`, and its P2WSH (P2SH for `doge`) output script.
2. Load transaction `setAside.txid` from the chain of `give`, and check that output `setAside.vout` has exactly that
   script, at least `setAside.value`, and that this is at least the amount in `give`.
3. Check that the output is unspent and in a block.

Example. Hash `f9e8a93f118e6392ddd318b5fdd1e0dc8484f7c7b8f296483a08a24b9dbf500a` and key
`0207c81dc2cd0ff38cc15e688ccca3d8b8766f4d2fb01cf5747ddd3b9a6ebd8b69` give the script `20f9e8…500a 75 210207c8…8b69 ac`, the
output script `002097ba93b09f67675b0c811eb0e233c8aa96b972f8a919fe930d45487f84bbf819`, and on GlobalBoost the address
`gb1qj7af8vylvan4krypr6cwyv7g42ttjuhc4yvlaycdg4y8lp9mlqvs809q7k`.

Please say *set aside* or *funded* there, and not *locked*: a visitor who reads *locked* would think the maker can no
longer take the coins back.

**What the wallet does with the board** (`src/chain/board.ts`, `src/state/offers.ts`): it puts an offer up and keeps the
manage code with it, reads the answers with that code while the offer is up, hands a taker's answer in, and takes the offer
down once the lock is out or the coins are back. It uses only the offer's own text and never the summary next to it. When
the board cannot be reached, is full, is switched off or refuses an offer, the reason is shown in words and kept with the
offer, and one tap tries again. The coins are set aside either way, and the offer still works as a link.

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
- On Hedera the contract sees HBAR in units of 0.00000001. The lock's id and amount use that unit, and the transaction
  carries the same amount in the relay's 18 decimals.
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
- The reserve is three times the fee on the day of the offer and never less than a floor (3,750 sats on Bitcoin, 1,500 on
  GlobalBoost). If fees climb past it, the spend goes out at the rate the reserve can still pay and the wallet says it
  may take a while. An offer whose reserve could trap the inscription is refused.
- The other side checks the lock twice before acting on it: the raw lock transaction has that shape (first input is the
  coin named in the terms, lock is the first output, value as agreed), and the inscription index says the inscription
  is in the lock now, inside the part that is never spent on fees.
- An inscribed coin is still never spent as money. The lock builder only takes it when it is named as the carried coin.

**An NFT** is locked with one transaction and no approval: the owner calls the token's own `safeTransferFrom` to the
lock contract and passes the terms as data; the token contract tells the lock contract, which records them. The other
side checks the lock's id and also asks the token contract who holds the token.

**Hedera's native NFTs are the exception.** They are not contracts, and their `safeTransferFrom` reports success while
nothing moves. The wallet recognises them by the code at their address, sends them with `transferFrom`, which works, and
refuses them in a swap. The same goes for Hedera's native fungible tokens in a swap.

Put together, a GlobalBoost or Bitcoin inscription can be swapped for an ERC-721 on Ethereum, BNB Smart Chain,
Avalanche, HyperEVM or (when the NFT is a contract) Hedera, and the test suite does exactly that from offer to both
arrivals.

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
| The board | It is asked nothing until you open it, or have an offer of your own on it. Each visit starts with what it gets to see. | It sees your internet address, the offers you put up, and your answers. An offer on it is public, and the key in it shows the burner's addresses on the Bitcoin family. |
| Coins set aside | Anybody can check them, from the offer and the chain. | They tie the offer to the coins that paid for them, in public and for good. |
| Heat | Sends and swap steps on every network warm the burner, and so does a balance over the safe-to-leave line you set for any asset. | There is no price feed, so each asset has its own line rather than one total. |
| Burning | The burn screen reads every network when it opens, says what the burner still holds, lists the networks it could not read, and asks for the burner's name every time: Monero can never be read, so no burner is ever known to be empty. | Sweeping the other networks is done by hand, one send each. |

## 7. Limits, said plainly

- **Being away can cost the taker.** Once the maker has collected, the taker has until the maker's refund time (six
  hours at the least, twelve by default) to collect. A taker who stays offline past that can lose their side while the
  maker takes theirs back. A browser has no server to press the button for it. The wallet says this before a lock is
  made, shows the time to be back by, and collects by itself whenever it is open and unlocked.
- **A silent server can cost the taker too.** If the chain a side has to collect on cannot be reached until the refund
  time, nothing can be collected there. The wallet names the server that failed; Settings can point it at another.
- **A refund can come up to an hour late** on Bitcoin-style chains, which compare the refund time with the middle of
  their last eleven blocks. The wallet keeps trying.
- **The maker can walk away for free.** Between the taker's lock and the taker's refund time, the maker may collect or
  not, depending on where prices went. The taker gets everything back, but was tied up. Short windows shrink this; it
  cannot be removed from a two-lock swap.
- **Fees.** Four transactions in all, two on each chain, and whoever collects on an EVM chain needs a little of its
  coin unless somebody else sends the transaction for them.
- **Nothing has been sent on a live network by this layer** (section 8), and **the lock contract is not deployed
  anywhere yet** (section 9).
- **Offers travel as a link, a QR code or over the Ordpool board**, and the answer the same way. They can be pasted into a
  conversation with a person, which is sealed. Carrying them over the mesh and Nostr by themselves is next.
- **Coins set aside are not a promise.** The maker can take them back until somebody's lock is made. The taker has locked
  nothing by then, so what it costs them is the wait, and the wallet says so as soon as the coins have gone elsewhere.
- **Setting coins aside costs one more transaction** for the maker, and one to bring them back when nobody takes the offer.
- **A listed offer needs a maker who looks in** at least every nine hours, with the wallet unlocked. There is no server to
  lock for somebody who is away.
- **Only coins are set aside**, and only on GlobalBoost, Bitcoin, Litecoin and Dogecoin. Inscriptions, NFTs and EVM coins go
  into a lock straight from the burner, as before.
- **Monero and shielded Zcash cannot take part in a hash-timelock swap.** Neither has scripts. Monero needs a different
  protocol (adaptor signatures, with a Monero wallet in the browser); shielded Zcash would first have to move to a
  transparent address, which is public. Section 10.
- **Tip mode, session keys and encrypted notes** still work on GlobalBoost and Bitcoin only.
- **Hyperliquid** means HYPE on HyperEVM. Balances on the exchange itself (HyperCore) are not read and cannot be locked.
- **Hedera** is reached through its EVM relay. A new address becomes an account with its first deposit, and services
  that only pay to `0.0.x` account numbers cannot pay it before that. Its native tokens cannot go into a swap (section 5).
- **Bitcoin needs the Ordinals server to spend.** While it does not answer, coins it has not checked are held back.
- **A stuck EVM transaction is not replaced.** A collect or refund that waits longer than fifteen minutes is sent again
  as a new transaction. The contract pays out once, so the worst case is a second fee.
- **Litecoin and Dogecoin inscriptions** are not shown. With no index to ask, coins small enough to carry one
  (10,000 litoshis, 0.01 DOGE) are held back and never spent as money.

## 8. How it was tested, and what was not

`npm test` runs 397 tests. 110 belong to the wallet underneath, 41 to the market and local mode, 35 to creating
inscriptions, and 211 to this layer:

| File | What it proves |
|---|---|
| `tests/chainkeys.test.ts` | Derivation, every address format, every export format, the asset registry. |
| `tests/evm.test.ts` | RLP, EIP-1559 and legacy signing, ABI encoding: byte for byte what ethers 6 produces. |
| `tests/swap-evm.test.ts` | The contract in a real EVM (ethereumjs): coins, ERC-20 (including a USDT-like and a fee-taking token), ERC-721, ERC-1155, wrong secret, early refund, late redeem, reentrancy, a forged NFT hook. Also that the shipped bytecode is exactly what the source compiles to. |
| `tests/swap-utxo.test.ts` | The lock script on all four Bitcoin-style chains: lock, collect, refund, forgeries, and an inscription going through whole. |
| `tests/swap.test.ts` | Offers, terms, every branch of the decision engine, and whole swaps on two chains at once: inscription for NFT, BSTY for a token, and both refund paths. |
| `tests/adapters.test.ts` | Esplora, Blockbook and the watch readers against canned answers; the EVM adapter against the real EVM; the Bitcoin-style adapter reading a lock, its confirmations, its inscription and its secret. |
| `tests/swap-wallet.test.ts` | The wallet's own state layer in demo mode: vault, derivation, signing, a swap from offer to collected. |
| `tests/swap-live.test.ts` | The same with demo mode off, against stand-ins that have only the routes and habits of the real servers (`tests/helpers/servers.ts`): BSTY for LTC, BTC, DOGE and ETH, as maker and as taker, under a flood of small payments; refunds with the other chain silent; a dropped lock; a lost answer; a GlobalBoost inscription after fees rose two hundredfold; what the burn screen may call empty. |
| `tests/swap-listing.test.ts` | Why a lock cannot be made before its taker is known, played through as a theft. Coins set aside on all four chains: into one taker's lock, back to the maker, to nobody else, and past their reserve. What an offer says about them, and every branch of the decision for an offer that waits. |
| `tests/swap-board-live.test.ts` | Listing, being taken, locking by itself and the swap to its end, for BSTY, LTC, DOGE and BTC, with demo mode off and a stand-in for the board that has its rules. Empty wallets that answer, reloads, two tabs, silent chains, a board that fails in seven ways, a lost answer, a dropped transaction, offers that name somebody else's coin, coins that went to another taker, and coins this browser has forgotten. |
| `tests/live-review.test.ts` | One test or more for each finding of the December 2026 review below. |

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

**The board, January 2027.** The wallet was also run against the board's real code (ordpool-globalboost 1.3.0, its own
routes and a PostgreSQL database), with chains in memory. Offers from all four chains with coins set aside were listed,
answered, locked, swapped and taken down, and the board refused an answer that left the set-aside coin out. Then the
production build did the same in Chrome, through the screens: one hold, a reload halfway, and a lock that went out from
the home screen. **The live board was only read:** it answered in the shape the wallet expects, and was empty. Nothing was
posted there, and nothing was set aside or locked on a live chain.

**Token contracts.** All fifteen addresses in `src/core/assets.ts` pass their format check in the tests (EIP-55
checksum, Tron Base58Check, a 32-byte Solana key). Live, all twelve EVM contracts answered with the expected symbol,
decimals and a realistic supply. USDC on Ethereum, Avalanche and Solana matches Circle's own list, and USDT on Tron
matches TRON's page. USDT and USDC on BNB Smart Chain are Binance's pegged versions, and are labelled so. A checksum shows
an address was typed correctly, not whose it is: confirm the rest against the issuers' own pages before real use.

**Tried live, in December 2026, reading only.** The wallet's own code was loaded into a real Chrome page on another
website and pointed at the default servers. What that review found is fixed, and the fixed code was run the same way:

- A burner made on the spot, with an address nobody has ever used, read as zero on all sixteen networks that can be read,
  every token included, without one error. Funded accounts on Solana, Tron, NEAR, Sui, Stellar and Hedera read as funded.
- On GlobalBoost, Bitcoin, Litecoin and Dogecoin: height, fees, raw transactions, the unspent list of an address, and the
  transaction that spent a given coin all came back right. A lock that does not exist was looked for and correctly not
  found.
- Bitcoin coins that carry inscriptions were recognised and held, on an address with 610 coins among others.
- Payments on the five EVM networks were built from live data, unsigned.

**Not checked. Read this as a list of things that may still be wrong:**

- **Nothing was broadcast.** No payment, no lock, no collect, no refund, and no contract was deployed, on any network,
  test networks included.
- A lock has never been found on a live chain, because none has been made there. The search was tried on real addresses
  and the rest in memory.
- HBAR locks follow what Hedera's contracts were seen to receive in a read-only call. No contract of ours has run there.
- Sending a native Hedera NFT was simulated by the live relay, for real owners, and accepted. None was sent.
- The live checks came from one address in the United States and from another website than the wallet's. A server that
  treats home users or `burner.globalboost.ai` differently would not have shown.
- The contract has had no outside review.
- No iPhone, no Safari, no Firefox for the new screens.

## 9. Before real use

In this order:

1. **Send one small payment** on each network that says "send", in and out.
2. **Swap pocket amounts of BSTY, BTC, LTC and DOGE** for each other: both roles, one inscription, and one swap that is
   left to refund on purpose. These need no contract, and **they are open to anybody the moment this is published**.
3. **List one pocket-sized offer on the live board**, BSTY for LTC, between two burners on two devices:
   1. Burner A holds a little BSTY and burner B a little LTC (and each a little more for fees).
   2. A: *Swap*, *Make an offer*, small amounts, *Set aside and list*, hold. The page says *Set aside and listed*.
   3. Look at `ordpool.globalboost.ai/swap`: the offer is there. On the explorer, the transaction under *Set aside* has an
      output of the amount plus the reserve.
   4. B: *Swap*, *Find one on the Ordpool board*, *I want BSTY*. The offer carries *Coins set aside*. Take it.
   5. A, open on any screen, locks within a minute of the next GlobalBoost block. The offer leaves the board.
   6. B: after three confirmations, *Review your lock*, hold. A collects after two Litecoin confirmations, and B right after.
   7. Then once more for each of these: A takes the coins back untaken; B tries with an empty burner and is told why not; A
      closes the wallet in step 5 and opens it an hour later.
4. **Have the contract reviewed** by someone who did not write it. It is small on purpose.
5. **Deploy it** on each EVM network, test networks first, from the Swap screen (*Set it up*) or with any tool from `contracts/BurnerHTLC.json`.
   It has no owner and no constructor arguments, so it does not matter who deploys it. Put the addresses into
   `SWAP_CONTRACTS` in `src/chain/endpoints.ts` so every user gets them; wallets check the code at each address anyway.
   A browser saves only the addresses its owner chose, so a changed default reaches everybody else with the next visit.
   Swaps already agreed keep the contract named in their terms.
6. **Swap pocket amounts** there too, the same way as in step 2.
7. **Run servers of your own** for the networks that matter to you. The defaults are free and shared, and promise nothing.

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
