# The market: selling and buying GlobalBoost Ordinals

The burner can put a GlobalBoost Ordinal up for sale and buy one from somebody else, wallet to wallet. It speaks the
marketplace protocol of Ordpool GlobalBoost
([MARKETPLACE.md](https://github.com/NetworksManager/ordpool-globalboost/blob/main/docs/MARKETPLACE.md)) and changes
nothing about it. There is no custodian and no server of the wallet's own.

1. [Selling](#1-selling)
2. [Buying](#2-buying)
3. [Who has to be trusted, and for what](#3-who-has-to-be-trusted-and-for-what)
4. [What the wallet does so mistakes stay small](#4-what-the-wallet-does-so-mistakes-stay-small)
5. [Limits](#5-limits)
6. [Where it is in the code](#6-where-it-is-in-the-code)
7. [How it was tested, and what was not](#7-how-it-was-tested-and-what-was-not)

## 1. Selling

Open one of your GlobalBoost Ordinals and tap **Sell**.

| Step | What you see | What happens |
|---|---|---|
| **What** | The picture, its number, the coin it sits on, and anything else on that coin | Nothing |
| **Price** | One field. Paid to this burner, or to your cold wallet with one tap | Nothing |
| **Review** | The whole offer: your coin in, your payment out | Holding the button signs it and puts it on the market |

Something you created here a moment ago can be priced before its first block. The wallet then signs and lists the offer by
itself when the block is there: see [MINTING.md](MINTING.md#6-create-then-sell).

Everything before the hold runs on the device. No request is made until then, and the line above the button says that
the next step goes online.

What is signed is a partially signed transaction with one input (the Taproot coin that holds the inscription) and one
output (the price, paid to you), signature type `SINGLE|ANYONECANPAY`. It says: this coin of mine may be spent by any
transaction that pays me this much, here. Nobody can change the price or the address. The coin stays in the burner until
somebody pays.

**Taking it down** hides the listing on the market with the manage code, which the wallet keeps for you.
**Cancelling for good** moves the inscription to a new coin of yours. Only that makes a signed offer worthless, because
anybody may have kept a copy.

When somebody buys, the wallet notices on the chain, marks the inscription *Being bought* and then says *Sold*. You do
not have to be there.

## 2. Buying

**Ordinals, Market.** The first time in a visit the wallet says what the market will see and asks before it goes there.

On a listing, tap **Buy**. The wallet picks the address it pays from and where the inscription goes. **Review** asks the
market for the transaction, checks every line of it, and shows it in full. Holding the button signs and sends it.

| Coins in | | Coins out | |
|---|---|---|---|
| 0 | yours, lines it up | 0 | coins 0 and 1 together, back to you |
| 1 | yours, lines it up | 1 | the inscription, to you |
| 2 | the seller's coin with the inscription | 2 | the price, to the seller |
| 3 and up | yours, pays | 3 | change, back to you |

Boosts flow from inputs to outputs in order. The first two coins fill output 0 exactly, so the seller's coin lands whole
in output 1 and the inscription keeps its place.

**Three coins.** A purchase needs three separate coins at one address: two small ones and one that pays. A burner that
was filled once has a single coin. The wallet then says so and offers **Make small coins**: one payment to yourself that
sets four small coins aside. It costs only the network fee, needs one block, and is good for three purchases.

## 3. Who has to be trusted, and for what

The explorer never holds a key, a coin or an inscription. It is a notice board that helps a buyer put a transaction
together.

| Could the explorer... | |
|---|---|
| take an inscription or money? | No. It has no key. A seller's signature only allows a sale at the signed price to the signed address. |
| build a purchase that pays somebody else, or too much? | It can try. The wallet compares every input and output with what you agreed to, and refuses. Then it builds the transaction again from the checked numbers, so nothing hidden in the proposal reaches a key. |
| show a picture that is not on the coin for sale? | **Yes. This is the one thing you trust it for.** The offer proves who owns the coin, not what is on it. That comes from the explorer's index. For anything valuable, look the inscription up on a second one. |
| hide a listing, or be down? | Yes. A signed offer stays yours and stays valid. |
| see who you are? | It sees your internet address, like any website, together with the addresses and listings you ask about. |

An offer is public. It names the burner's address, and with it everything that address has done and holds.

## 4. What the wallet does so mistakes stay small

- **An inscription is never spent as money.** Neither by the wallet nor by a purchase the market proposes. The same goes
  for coins promised to a pool.
- **The price cannot be raised over an old offer.** A cheaper offer you signed earlier would still be good. The wallet
  remembers it and asks you to move the inscription first.
- **A burner with an open offer is not burned by accident.** If the money would arrive at a key that is about to be
  destroyed, the burn screen says so.
- **An offer below the value of its own coin is refused.** You would be paying the buyer.
- **The offer does not give away your other addresses.** Wallets usually put their untweaked public key into a partially
  signed transaction. This one leaves it out, because the burner uses the same key on Bitcoin, Litecoin and Dogecoin,
  and anybody could work those addresses out from it.
- **A connection that breaks while listing** leaves an offer that may or may not be out there. The wallet keeps it, says
  that it does not know, and lets you ask again or cancel for good.
- **Two buyers at once:** one transaction wins, the other is simply invalid. The slower buyer loses nothing.
- **Local mode** (see [PRIVACY.md](PRIVACY.md)) stops all of this. You can work out an offer in local mode, and you
  cannot put it online.

## 5. Limits

- GlobalBoost only. Bitcoin Ordinals can be sent and swapped, not listed.
- Only inscriptions on a Taproot address can be sold. For one on an older address the wallet offers to move it first.
- The market chooses the buyer's coins: the two smallest and then the largest. If one of them is promised to a pool, the
  wallet refuses. Buy with another burner in that case.
- The explorer does not know about runes on a coin. Pay from a burner that holds plain coins.
- The manage code is kept with the wallet's other public data in this browser. Whoever has it can take the listing down,
  and nothing else. It is not part of a key backup.
- No bids and no collection pages. The protocol has none yet.

## 6. Where it is in the code

| File | |
|---|---|
| `src/core/market/offer.ts` | Working out, signing and reading an offer. No network, no React. |
| `src/core/market/purchase.ts` | Checking a proposed purchase line by line, building it again, signing it. |
| `src/core/market/coins.ts` | Whether a burner has the coins a purchase needs, and the payment that makes them. |
| `src/chain/market.ts` | The routes under `/api/v1/market` on the Ordpool server set in Settings. |
| `src/chain/demo-market.ts` | The demo's market: made-up people, real signatures. |
| `src/state/market.ts` | Listing, taking down, buying, and following your own offers. Keys only inside `withKey()`. |
| `src/ui/components/SellSheet.tsx`, `src/ui/screens/Market.tsx` | The screens. |

A purchase is an ordinary `TxPlan` of kind `purchase`, so the preview, the activity list and the balance treat it like
any other transaction.

## 7. How it was tested, and what was not

- `tests/market.test.ts` runs offers and purchases against **the explorer's own code** (`tests/helpers/ordpool-market.ts`,
  copied unchanged). The unsigned offer is byte for byte what the explorer prepares. A second half plays an explorer that
  lies: redirected change, a raised price, a swallowed fee, a shifted inscription, a coin used twice, a weaker signature
  type.
- `tests/market-wallet.test.ts` buys and sells through the whole wallet in the demo.
- `tests/market-live.test.ts` does it over HTTP and breaks the connection at the worst moments.
- By hand, in December 2026: a complete sale between two burners in Chrome, against the real Ordpool GlobalBoost 1.2.0
  backend with its indexer and PostgreSQL. The node was a stand-in, and every signature it accepted was checked by
  Bitcoin Core's consensus library (libbitcoinkernel). The indexer found the inscription on output 1, offset 0, at the
  buyer's address.
- In December 2026 also **with a real GlobalBoost Core 25.1.0** on a private test chain: one burner created and listed an
  inscription through the wallet's screens, another bought it for 25 BSTY, and it arrived on output 1 at the same offset.
  See [MINTING.md, section 9](MINTING.md#9-how-it-was-tested-and-what-was-not).

**Not tested: mainnet.** Before telling people about it, list something small, buy it with a
second burner, and check on an independent ord index that it arrived. That is the first market item on the
[roadmap](../ROADMAP.md).
