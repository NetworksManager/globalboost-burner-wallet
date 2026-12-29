# Creating GlobalBoost Ordinals

The burner turns a photo, a few words or a small file into a GlobalBoost Ordinal, in the browser, with no server of its
own and nobody holding the money in between. The result is an ordinary ord inscription: Ordpool GlobalBoost, the desktop
wallet and ord-globalboost read it like any other.

<p align="center"><img src="mint.webp" width="850" alt="Choosing a photo, the preview with its size and cost, the review, and the finished inscription"></p>

1. [The flow](#1-the-flow)
2. [What happens on the chain](#2-what-happens-on-the-chain)
3. [Keys](#3-keys)
4. [Pictures](#4-pictures)
5. [When something breaks halfway](#5-when-something-breaks-halfway)
6. [Create, then sell](#6-create-then-sell)
7. [Limits](#7-limits)
8. [Where it is in the code](#8-where-it-is-in-the-code)
9. [How it was tested, and what was not](#9-how-it-was-tested-and-what-was-not)

## 1. The flow

**Ordinals, Create an inscription.** Also on the home screen, in the command palette, and under the key `C`.

| Step | What you do | What happens |
|---|---|---|
| **Create** | Take a photo, choose a picture or a file, or write something. Dropping and pasting work too. A picture goes on to the next step by itself. | Nothing leaves the device |
| **Preview** | See it as the gallery will show it. Give it a title if you like. The cost is next to the button. | Nothing leaves the device |
| **Review** | What you pay, what of that stays yours, where it goes, and anything unusual | Both transactions are built and signed. Holding the button sends exactly those |

A photo takes four touches: take it, use it, review, hold. Everything else has a default: a sensible picture size, the
fee Ordpool recommends, and this burner as the owner. Folded away for those who want it: exact size and quality, a fee
rate of your own, another address, a parent, a collection label (metaprotocol) and the content type.

## 2. What happens on the chain

An inscription appears when a coin is spent that was locked to it beforehand, so there are two transactions. The app calls
them two payments. Other tools say commit and reveal.

| | Coins in | Coins out |
|---|---|---|
| **First: set aside** | money coins of the burner | one-time address: 10,000 boosts and the fee of the second. Change |
| **Second: put on the chain** | the one-time address | the owner: 10,000 boosts, with the inscription on the first one |

**With a parent**, the child stays in front and the parent keeps its exact place on its coin:

| | Coins in | Coins out |
|---|---|---|
| **First** | money coins | one-time address: 10,000 boosts. A small coin for the second fee. Change |
| **Second** | the one-time address, the parent's coin, the small coin | the owner: 10,000 boosts. The parent, back to the burner, same value |

These are the layouts of the desktop wallet
([INSCRIBING.md](https://github.com/NetworksManager/globalboost-wallet/blob/main/docs/INSCRIBING.md)). The new inscription is
always in the first input, at its first boost, with no pointer, so ord-globalboost gives it an ordinary number.

- Only money coins pay. A coin that carries an inscription, may carry one, or is promised to a pool is never used.
- The envelope has the tags and the order ord uses, content in pieces of 520 bytes, metadata as CBOR.
- Title and description go in as `title` and `description`, where Ordpool and this wallet's gallery look for them. Together
  they fit in 520 bytes. Longer metadata would be split, and ord-globalboost counts that as a mistake.

## 3. Keys

The one-time address can be opened by two keys. One can only publish exactly this inscription. The other takes the money
back. Both are derived from the burner's own key and the name of the coin that pays (`src/core/derive.ts`), inside
`withKey()`, and wiped after signing. There is no session key to save, no recovery file, and nothing extra in a backup.

**Why not simply the burner's own key?** Publishing an inscription shows the inner key of the one-time address to everybody.
With the burner's own key there, anybody could work out every other address made from it: SegWit and Legacy on GlobalBoost
and Bitcoin, and the ones on Litecoin and Dogecoin. The Sell flow leaves that key out of its offers for the same reason.

**What this does not hide.** Creating adds no new link, but two are there anyway:

- **The Taproot addresses match.** `gb1p...` and `bc1p...` of one burner hold the same 32 bytes and differ only in the
  beginning and the check at the end. Whoever has one can write the other. That is how the burner's addresses are made,
  with or without inscriptions. The Litecoin and Dogecoin addresses this wallet shows are of another kind and cannot be
  found this way.
- **Paying from a SegWit or Legacy coin shows the key.** Any payment from such an address does, on any chain, and so does the
  first payment here. From the Taproot address, which is the one *Receive* shows first, it does not.

## 4. Pictures

Pictures are worked on in the browser. The rules are those of Ordpool's resizer: never enlarge, cap the longest side, then
lower the quality, and only then the size, until the file fits.

| Size | Longest side | At most |
|---|---|---|
| Small | 640 px | 60,000 bytes |
| **Standard** | 1200 px | 160,000 bytes |
| Large | 1800 px | 380,000 bytes |

At the lowest fee a Standard photo costs 0.0005 BSTY at most, including the 10,000 boosts that stay with it. The format is WebP where the browser can write it. Safari cannot, so there it is JPEG, or PNG when
something shows through.

**Photos are always drawn again, and that leaves out what the camera wrote next to them:** the place, the time, the phone.
On a chain that would be public for good. Drawings, SVG and animations that fit are kept to the last byte. If a file has such
notes in it and you choose *Original* anyway, the wallet says so first.

A web page is previewed without its scripts and without loading anything from elsewhere, so a draft tells nobody about itself.

## 5. When something breaks halfway

By the time the second transaction goes out, money has been set aside. So both are signed and stored on this device before
the first one leaves.

| What happens | What the wallet does |
|---|---|
| An answer gets lost | Asks the network whether it has the transaction, before saying anything |
| The connection breaks before the first arrived | Keeps the coins reserved and sends it when there is a connection |
| The connection breaks between the two | Sends the second by itself, also after the browser was closed |
| The network refuses the first | Says why. Nothing was spent |
| The network refuses the second | Says why, keeps trying, and offers the money back under **Ordinals, Not finished yet** |
| You give up | One small transaction brings the money back. The content never shows up anywhere |
| You want to burn the burner meanwhile | The burn screen says what would be lost |

A new inscription is in the gallery at once, with its picture from this device, marked *Arriving*. It gets its number with
the next block.

## 6. Create, then sell

The market only takes what is in a block. So **List it for sale** right after creating works like this: set the price and
hold, as always. The offer is agreed to, and the wallet signs and lists it by itself when the block is there and the wallet
is open with this burner in use. Until then you can stop it on the inscription's page.

## 7. Limits

- GlobalBoost only.
- Content up to 380,000 bytes, the same as Ordpool's own tool. Videos and animations are not made smaller here. The desktop
  wallet can do that.
- **An inscription cannot be taken down,** by you or by anybody else.
- One at a time, one inscription per transaction, one parent. Delegates are supported by the code in `src/core/mint`, not by
  the screens. Batches, reinscriptions and encrypted notes are in the desktop wallet.
- The fee cannot be raised after sending. If the network gets busy in the meantime, it waits.
- It needs a connection. In local mode you can do everything up to the hold.
- While a mint is halfway, the facts needed to take the money back are in this browser and not in a key backup. If the
  browser's data is deleted in exactly that moment, what was set aside is lost: 10,000 boosts and one network fee.

## 8. Where it is in the code

| File | |
|---|---|
| `src/core/mint/envelope.ts` | Writing the ord envelope and reading it back. No network, no React. |
| `src/core/mint/mint.ts` | The estimate, both transactions, the check before they leave, and the way back. |
| `src/core/mint/content.ts` | Types and limits, title and description, finding hidden notes and animations in files. |
| `src/core/mint/resize.ts` | The search for the best picture under a limit. |
| `src/ui/picture.ts` | Opening, drawing and writing pictures. |
| `src/state/mint.ts` | Planning, sending, finishing, taking back, listing afterwards. Keys only inside `withKey()`. |
| `src/state/mintbox.ts` | Where finished transactions wait: a store of their own, because a picture is too large for localStorage. |
| `src/ui/screens/Mint.tsx`, `src/ui/components/Mints.tsx` | The screens. |

It uses the Ordpool server set in Settings, through the same provider as everything else: `/api/v1/fees/recommended`,
`/api/v1/address/.../utxo`, `/api/v1/tx`.

## 9. How it was tested, and what was not

- `tests/mint.test.ts`: the envelope is byte for byte what `micro-ordinals` writes, the library behind Ordpool's inscribe
  tool. The finished transactions are read by **Ordpool's own parser** (`tests/helpers/ordpool-inscription.ts`, copied
  unchanged), which finds the same content, metadata and parent, and nothing ord would curse. Every signature is checked by an
  independent reading of BIP 340, 341 and 342 in `tests/helpers/script.ts`.
- `tests/mint-live.test.ts`: the wallet's real state layer over HTTP, with the connection breaking at every point.
- `tests/mint-wallet.test.ts`: create, price, and be listed by itself after the block.
- **On a private test chain with the real programs**, in December 2026: GlobalBoost Core 25.1.0, the Ordpool GlobalBoost backend and
  ord-globalboost, each built from its own source and unchanged, and the finished wallet in Chrome. A small proxy translated the
  address prefix, because test chain addresses start with `gbrt1`. The node applies the same rules to what it passes on as
  on mainnet. Created: text, a photo, 380,000 bytes (weight 382,736 of 400,000), a child, one paid from a SegWit coin, one
  with the connection cut between the payments and the browser closed, one with both answers lost, one taken back (it cost
  265 boosts), one priced and listed 21 seconds after its block, one priced with the browser closed and listed on opening.
  A second burner bought the first one. **Ordpool and ord-globalboost agree on the number and place of all of them, none is
  cursed**, and Ordpool's `scripts/regtest/verify.py`, which replays the chain by itself, agrees too. The burner's own public
  key is in none of the transactions paid from Taproot.
- By hand, in December 2026: 24 mints (text, one byte, a picture, the largest allowed; from Taproot, SegWit and Legacy coins;
  with and without a parent) and their refunds. **Bitcoin Core's own consensus code** (libbitcoinkernel) accepted all 96
  inputs, and `ordpool-parser` read all 24 as intended. In Chrome, the finished build against a stand-in server: a photo with
  a place and a phone model in it, the connection cut between the two transactions, the browser closed and opened again.

- **On mainnet**, on 28 December 2026 (block 614,540): a photo, 900 x 1200, 152,224 bytes of WebP, right way up and without
  camera notes. [Inscription 10715](https://ordpool.globalboost.ai/inscription/66c687c3e5e40463eb3a3cf4a866829a9d76d080b9cefbef0fff0433e3d1993ci0)
  on Ordpool and on a separate ord server alike, not cursed. Both payments were in the same block at 1 boost/vB, 38,565
  boosts together. The burner was swept before that block came, and the inscription kept its place on the way. None of the
  public keys these payments show leads back to the burner's address.

**Not tested: listing on the mainnet market after creating, a parent on mainnet, and a real iPhone.**
