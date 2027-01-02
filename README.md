<p align="center">
  <img src="public/brand/globalboost-icon.png" width="96" height="96" alt="GlobalBoost">
</p>

<h1 align="center">GlobalBoost Burner</h1>

<p align="center">
  Hand money, words and help to the people around you, the way you would hand over cash.<br>
  With or without internet. Nothing to install, no account, nobody in the middle.
</p>

<p align="center"><a href="https://burner.globalboost.ai"><strong>burner.globalboost.ai</strong></a></p>

<p align="center">
  <img src="docs/screens.webp" width="780" alt="Pouring 8 BSTY to somebody across the room, giving without internet, and a conversation with an open tab">
</p>

Open the page and you have a wallet. Open **Nearby** and you see the people around you who have one too. Press and hold
somebody, and coins pour toward them for as long as you hold. Let go, and it is theirs.

It is made for events, markets, festivals, buskers and bars, and for places where the network is down: a signed payment
passes from phone to phone over Bluetooth and settles when anybody in the chain gets a connection.

It holds **GlobalBoost (BSTY)**, **Bitcoin**, **GlobalBoost Ordinals** and **Bitcoin Ordinals**. The key is made in your
browser, stays there encrypted, and can be swept and destroyed when you are done with it.

It can also **create GlobalBoost Ordinals** from a photo or a few words, and **buy and sell** them, straight from the
wallet. **Local mode** cuts every connection to a server with one switch. See
[Creating inscriptions](#creating-inscriptions), [The market](#the-market) and [Private by default](#private-by-default).

The same burner has an address on fifteen more networks, and can **swap with one other person across chains with
nobody in the middle**: coins, tokens, inscriptions and NFTs. See [Every network, one burner](#every-network-one-burner).

## With the people around you

| | |
|---|---|
| **Give** | Press and hold a person. The longer you hold, the more it is. Slide away to change your mind. You see exactly what leaves before it does. |
| **Ask** | Ask somebody for an amount, with a few words. They see it at once, and give or pass. |
| **Without internet** | The other person gets your signed payment right away. It says *in hand, not settled yet* until it reaches the network, and neighbours who are willing carry a copy, so whoever gets online first settles it. |
| **Open a tab** | Like at a bar. What that person asks for is paid without a prompt, inside limits you set, and only while they are around. |
| **Pools** | Collect for something together: fuel, a round of pizza, water for a shelter. Everybody's coins stay in their own wallet until the goal is reached, and then all go in one payment. Nobody holds the money, and you can take yours back any time before. |
| **Write** | One private conversation per person, words and payments together. Near: over the mesh. Away: as a sealed link, or through public relays if you switch that on. |
| **People on Bitchat** | You also see people who run the Bitchat app without a wallet. Write to them, or send a gift: a link that opens as a small wallet with money in it. |
| **Warmth** | People who give and receive glow. Others see one of four steps, never a number, and you can switch it off. |
| **Go dark** | You are invisible until you say otherwise, and again after an hour without a touch. Every visit uses a new radio identity. |

### How to get into the room

| You have | Do this |
|---|---|
| Android or a computer, with Chrome or Edge | **Join over Bluetooth**, and pick a phone nearby that runs [Bitchat](https://github.com/permissionlesstech/bitchat). One such phone in the room connects everybody who can reach it. |
| An iPhone, Safari or Firefox | **Pair with someone**: scan each other's codes on the same Wi-Fi or a phone's hotspot. The hotspot needs no internet. |
| Just curiosity | `npm run dev:demo` and **Walk into the demo room**. The people are made up, the protocol is real. |

Browsers can join a Bluetooth mesh but cannot announce themselves on one. That is why two browsers need a Bitchat phone
between them, or a code. A small companion app that removes this limit is on the [roadmap](ROADMAP.md).

### Good to know

- **In hand is not settled.** Without internet nobody can check that the coins behind a payment were not spent twice. Take
  offline payments from people you can see, in amounts you could lose.
- **Burners you meet learn your address**, and with it what this burner holds, because every chain is public. Go as a fresh
  burner to an event and sweep it afterwards. The Nearby screen offers that with one tap.
- **Your burner's name is visible to everybody in radio range.** Do not put your real name in it.

## Creating inscriptions

Take a photo or write a few words, look at it, and hold. A moment later it is a GlobalBoost Ordinal in your gallery, and you
can put a price on it right away.

<p align="center"><img src="docs/mint.webp" width="850" alt="Choosing a photo, the preview with its size and cost, the review, and the finished inscription"></p>

| | |
|---|---|
| **Three steps** | What, how it looks and what it costs, and one hold. A photo takes four touches. |
| **Made small on your device** | A photo of several megabytes becomes a file of 160 kB at most, and what the camera wrote into it (place, time, phone) is left out. |
| **An ordinary ord inscription** | The same envelope Ordpool and the desktop wallet write. Titles, descriptions, parents and collection labels included. |
| **Finishes by itself** | If the connection breaks halfway, the wallet carries on when it can, also after a restart, or gives the money back. |

How it works, what it costs and what was tested: **[docs/MINTING.md](docs/MINTING.md)**.

## The market

Open one of your GlobalBoost Ordinals, tap **Sell**, type a price, and hold. That is all. When somebody buys it, the money
arrives by itself and the wallet tells you. Or open **Ordinals, Market** and buy one.

| | |
|---|---|
| **Wallet to wallet** | You sign an offer: this inscription, for this price, paid here. The coin stays in your burner until somebody pays exactly that. The market takes nothing and holds nothing. |
| **Checked before signing** | A purchase is compared line by line with what you agreed to, then built again from the checked numbers. An explorer that lies about the price, the fee or where something goes gets no signature. |
| **Inscriptions stay whole** | They keep their exact place on the coin, and are never spent as money. |
| **Hard to get wrong** | The wallet remembers offers you signed. It will not let an old, cheaper one undercut a new one, and warns before you burn a burner that is waiting to be paid. |

It runs on [Ordpool GlobalBoost](https://ordpool.globalboost.ai) and follows its protocol exactly. How it works, what you
trust and what was tested: **[docs/MARKET.md](docs/MARKET.md)**. No sale has been made on a live network yet.

## Private by default

| | |
|---|---|
| **Local mode** | One switch, and nothing in the wallet talks to a server until you switch it off. Giving, asking and writing nearby go on. It holds for every screen, also after a restart. |
| **Who can see what** | One line on the home screen says how things stand. Tap it to see who can see something right now. |
| **In hand, going online, settled** | Every payment says how far it has got, and every button says whether it goes online before you hold it. |
| **Appear as someone new** | A fresh name, address and radio identity in one tap. |

The ideas come from Mullvad VPN. What was taken, what is still open to others, and what comes next:
**[docs/PRIVACY.md](docs/PRIVACY.md)**.

## Every network, one burner

One key in the browser, an address everywhere. Each network says how far the wallet goes on it, in the same words the
app uses.

| | Networks | What the wallet does there |
|---|---|---|
| **Send, receive and swap** | GlobalBoost, Bitcoin, Litecoin, Dogecoin, Ethereum, BNB Smart Chain, Avalanche, Hyperliquid (HyperEVM), Hedera | Balances, sending with a full preview, and swaps. On the EVM networks also USDT, USDC, LINK, UNI, AAVE, PEPE, SHIB, CAKE and NFTs (ERC-721, ERC-1155). |
| **Receive and watch** | Solana, Tron, XRP Ledger, Stellar, NEAR, Sui, Zcash (transparent) | An address and a live balance, USDT and USDC included where they live. Sending is not built yet. |
| **Receive only** | Monero | An address. Monero hides balances by design. |

On every one of them the key can be shown in the form that network's own wallets import, so nothing you receive
depends on this page.

There is still no seed phrase. GlobalBoost, Bitcoin, Litecoin and Dogecoin use the burner's key itself; every other
family gets a key derived from it, separate from the rest. Backups did not change.

### Swaps with nobody in the middle

| | |
|---|---|
| **What** | Trade with one other person across two chains: BSTY for ETH, Dogecoin for USDT, a GlobalBoost inscription for an Ethereum NFT. |
| **How** | You each lock your side on your own chain. One secret opens both locks. Either both sides get what they agreed, or both get their own back after a set time. No custodian, no order book, no server. |
| **Making one** | Create an offer and send it as a link or a QR code. The other person takes it and sends an answer back. From then on everything is read from the two chains: a closed tab loses nothing. |
| **Finding somebody** | For BSTY against LTC, DOGE or BTC, hold once to **set your coins aside and list the offer** on the [Ordpool board](https://ordpool.globalboost.ai/swap). Anybody can check that the coins are there. When somebody takes it, your wallet locks for them by itself while it is open. Untaken, the coins come back. Offers of others are in the wallet too, to take in one tap. |
| **Preview first** | Your lock is built and signed, then shown in full next to both sides of the swap and both refund times. Holding the button sends exactly that. |
| **Inscriptions stay whole** | An inscription goes into the lock first in and first out, with a reserve behind it that pays for moving it on. It keeps its position from your coin, through the lock, to whoever ends up with it. |
| **NFTs** | Locked in one transaction, with no approval left behind. |
| **The lock contract** | On EVM networks a small contract with no owner, no fee and no upgrade holds each side. The wallet checks the code at its address before trusting it. |

To our knowledge this is the first browser burner wallet, with no seed phrase and nothing to install, that swaps
inscriptions for NFTs on another chain by hash-timelock. Trustless swaps in a browser are older than that: Komodo and
Liquality did them years ago, and the design here stands on theirs.

**Read this before you use it:**

- **Nothing has been swapped on a live network yet.** Everything above passes its tests against chains that run in
  memory, and the wallet reads the live networks correctly, but no lock has ever been made on one. The lock contract has
  not been deployed or reviewed by anyone outside. Treat it as a preview until
  [the list in docs/UNIVERSAL.md](docs/UNIVERSAL.md#9-before-real-use) is done.
- **Being away can cost you.** If you took an offer and the other side has collected, your wallet must be opened again
  before their refund time (twelve hours by default) to collect yours. The app shows the time. Nothing can press the
  button for a browser that is closed.
- **Set aside is not locked.** A lock has to name the person who may open it, so it can only be made once somebody has
  taken the offer. Until then the maker can take the coins back. Nobody has to trust that: a taker's coins move only after a
  real lock, made for them, is on the chain and confirmed.
  [Why it cannot be otherwise](docs/UNIVERSAL.md#offers-that-wait-for-a-taker).
- **A listed offer needs you to look in** at least every nine hours, or whoever took it gives up waiting.
- **Both locks carry the same hash**, so anybody can match the two halves of a swap across the two chains.
- **Monero and shielded Zcash cannot be swapped this way.** They have no scripts. What it would take is written down
  in the same document.

Everything about how it works, what was checked and what was not: **[docs/UNIVERSAL.md](docs/UNIVERSAL.md)**.

## The wallet underneath

| | |
|---|---|
| **Instant burner** | A key is made with the browser's cryptographic random source on first visit. One key gives a BSTY address and a BTC address (Taproot by default, SegWit and Legacy on request). |
| **Kept encrypted** | Keys are stored in IndexedDB and mirrored to localStorage, always encrypted with a device key that scripts cannot export. An optional 6 digit PIN adds a lock screen and a second layer of encryption. |
| **Send and receive** | Animated QR codes, payment requests with amount and memo as a link or QR, paste or scan anything (address, request, shared burner, private key). |
| **Preview before signing** | Every transaction is built and signed first, then shown in full: each coin in, each output, the fee, where any inscription lands. Holding the button broadcasts exactly that transaction. |
| **GlobalBoost Ordinals** | Create them, and see them in a dedicated gallery with previews, search over titles, traits and metadata, type filters, full details (number, type, size, boost number, traits, charms, history) and one-tap send. |
| **Bitcoin Ordinals** | Their own gallery and details beside it, visually distinct. |
| **Ordinals-safe by construction** | Coins that carry inscriptions or runes are never spent as money. They only move through the inscription and sweep flows, which keep the inscribed unit in place. |
| **Safe to leave** | You set how much you are comfortable keeping in a browser. The home screen shows each balance against that line and offers to move the rest out. |
| **Heat** | One number for how exposed a burner is, from how recently and how often it was used and how far it is over the line. Hot burners glow; the app suggests rotating to a fresh one. |
| **Tip mode** | Preset BSTY amounts and one hold to send, for people who are not nearby. A tip session makes taps pay at once. |
| **Session keys** | Time-limited, amount-limited, address-limited permission to pay without a prompt, for games and apps (Burner Connect) or for rapid tipping. |
| **Encrypted notes** | Messages encrypted with the wallet keys themselves, as a link or attached to a payment. They appear in the same conversation as everything else. |
| **Share a burner** | Make a fresh burner for someone else, put a little in it, hand it over as a link or QR, optionally passphrase-protected. |
| **Sweep and burn** | Send everything to a cold wallet in one transaction, then destroy the key, with a burn animation worth watching. |
| **Several burners** | As many as you like in one browser, each with its own name, coin, balance and heat. |
| **Power use** | Command palette (Ctrl K), keyboard shortcuts, privacy mode, dark and light themes. |
| **Installable** | A PWA: installs to the home screen and opens offline (balances need a connection). |

## Quick start

```sh
npm install
npm run dev          # http://localhost:5173, live servers
npm run dev:demo     # made-up balances, inscriptions and people, no network
npm test             # unit tests
npm run build        # type check, then a static build in dist/
npm run contracts    # recompile the swap lock contract and rewrite its artifact
```

Node.js 20 or newer.

## Deploying

`npm run build` writes plain static files to `dist/`. Upload that folder anywhere: shared hosting, GitHub Pages, your own
server. The build uses relative paths and hash routes, so it works from the root of a domain or from any sub-folder
without configuration.

Serve it over **HTTPS**. Browsers only allow Bluetooth, the camera (QR scanning), the clipboard, the service worker and
non-exportable keys on secure origins.

`npm run build:demo` produces a build that always uses demo data. It is what the hosted preview runs.

### GitHub Pages

`.github/workflows/pages.yml` tests, builds and publishes the wallet on every push to `main`. This repository publishes
to **https://burner.globalboost.ai**.

To publish your own copy:

1. In the repository's **Settings > Pages**, set **Source** to **GitHub Actions**. The site then lives at
   `https://<owner>.github.io/<repository>/`.
2. For a domain of your own, enter it under **Custom domain** on the same page and save. Because the site is published
   by a workflow, the domain is kept in that setting; a `CNAME` file in the repository would be ignored.
3. At your DNS provider, add a `CNAME` record for the subdomain that points to `<owner>.github.io`.
4. When GitHub has checked the record and issued the certificate, tick **Enforce HTTPS**.

Add the domain on GitHub before you create the DNS record, and remove the DNS record if you ever take the site down. A
record that points at GitHub Pages while no site claims the name can be claimed by someone else.

**Give the wallet its own domain for real use.** Every project site of one GitHub account is served from the same
origin, `https://<owner>.github.io`, and browser storage belongs to the origin. Another Pages site of the same account
could therefore read this wallet's stored keys. The `github.io` address is fine for testing; for anything more, use a
domain or subdomain that serves only the wallet.

**Burners stay with the address they were made at.** Storage does not follow the wallet to a new address, and once a
custom domain is set the `github.io` address redirects to it. Sweep or back up your burners before you change the
address.

The wallet reads GlobalBoost data from your Ordpool server in the browser, so that server's `CORS_ORIGINS` has to allow
the address the wallet is served from (the default `*` does).

## Architecture

Everything is client-side. There is no backend in this repository and none is needed. This section covers the wallet; the
mesh, the protocol, pools and the threat model are explained in **[ARCHITECTURE.md](ARCHITECTURE.md)**.

```
                         your browser
┌───────────────────────────────────────────────────────────────────────┐
│  src/ui            React screens and components                       │
│     │                                                                 │
│  src/state         store.ts    app state (no secrets), persistence    │
│     │              actions.ts  the only code that touches the vault   │
│     │              nearby.ts   who is around, how a message travels   │
│     │              energy.ts   gives, asks, tabs, held payments, pools│
│     │              sync.ts     polling, new-block socket, auto-lock   │
│     │              connect.ts  session requests from other pages      │
│     │              market.ts   offers, purchases, own listings        │
│     │                                                                 │
│  src/energy        cards, pools, handed-over payments, sealed mail    │
│  src/mesh          Bitchat's protocol over Bluetooth, WebRTC, app     │
│     │                                                                 │
│  src/core          keys.ts       key generation, addresses, WIF       │
│     │              derive.ts     one secret, a key per chain family   │
│     │              swap/         offers, the two locks, what is next  │
│     │              vault.ts      encrypted storage, PIN, backups      │
│     │              tx.ts         build, sign, preview (TxPlan)        │
│     │              market/       offers and purchases, checked        │
│     │              privacy.ts    who can see what, in words           │
│     │              messaging.ts  encrypted notes                      │
│     │              sessions.ts   session rules                        │
│     │              heat.ts, uri.ts, format.ts, cbor.ts, ...           │
│     │                                                                 │
│  src/chain         gate.ts      local mode: the only way out          │
│                    ordpool.ts   GlobalBoost  (Ordpool GlobalBoost)    │
│                    market.ts    its marketplace                       │
│                    bitcoin.ts   Bitcoin      (Esplora + ord server)   │
│                    demo.ts      demo data, no network                 │
│                    adapter.ts   one interface for every network       │
│                    utxo.ts, evm.ts, watch.ts   the other networks     │
└────────────────────────────┬──────────────────────────────────────────┘
                             │ public data in, signed transactions out
              ┌──────────────┴───────────────┐
   ordpool.globalboost.ai           mempool.space, ordinals.com
   (or your own Ordpool)            (or your own Esplora / ord)
```

`src/core` has no React and no network code, which is why it is easy to test. `src/chain` only reads public data and
relays transactions that are already signed. Keys never reach it.

### Where the key lives

1. **Device key.** On first run WebCrypto generates an AES-256-GCM key marked non-extractable and stores it in IndexedDB.
   Scripts can decrypt with it but cannot read its bytes. Every private key is encrypted with it.
2. **PIN (optional).** With a PIN, each private key is first encrypted with a key derived from the PIN
   (PBKDF2-SHA256, 600,000 rounds) and then with the device key. Locking forgets the derived key.
3. **Use.** A key is decrypted inside `withKey()` in `src/state/actions.ts` for one signature and wiped from memory
   right after. It is never part of the app state and never written anywhere in the clear.

Encrypted records are kept in IndexedDB and mirrored to localStorage, so a record missing from one store is repaired
from the other. Export is explicit: hold to show the WIF or hex key, or save an encrypted backup file of all burners.

### What this protects against, and what it does not

- A copy of localStorage or of a backup file is useless without the device key or the passphrase.
- With a PIN, someone who picks up the unlocked phone later still cannot sign.
- It does **not** protect against malicious code running on the wallet's own origin (a compromised host or a bad
  browser extension), or against someone using the browser while it is unlocked. That is true of every browser wallet,
  and it is why this one is a burner: keep small amounts, use the safe to leave line, sweep the rest.
- Browsers may clear a site's storage. Installing the app and making a backup both guard against that.

### What leaves the browser

By default, only requests for public chain data (your addresses are visible to the servers you ask) and signed
transactions. While you are visible on the Nearby screen, also what the section above describes, to the people near you.
With *Reach people who are away* switched on, sealed messages go to the Nostr relays listed in Settings. Offers you put on
the market are public. In local mode nothing leaves at all.
Point the three server settings at your own Ordpool, Esplora and ord instances to keep even that to yourself.
There is no analytics, no cookies and no third-party script.

## Chain data

| Chain | Default server | Used for |
|---|---|---|
| GlobalBoost | `https://ordpool.globalboost.ai` | balances, coins and the inscriptions they carry, history, fees, broadcast, GlobalBoost Ordinals and their metadata, the market |
| Bitcoin | `https://mempool.space/api` (any Esplora API) | balances, coins, history, fees, broadcast |
| Bitcoin Ordinals | `https://ordinals.com` (any ord server with its JSON API) | inscriptions, and what each coin carries |

The other networks each use one public, key-free server (an Esplora API or Blockbook for Litecoin and Dogecoin, plain
JSON-RPC for the EVM networks, one read each for the rest). A server that fails is shown as that, never as a balance of
zero. The defaults are in `src/chain/endpoints.ts`, and each can
be replaced in Settings.

All three can be changed in Settings. Network parameters for GlobalBoost (address prefixes `gb1`, `X`/`Y`, WIF `0x80`)
match GlobalBoost Core 25 and the other GlobalBoost wallets. The smallest unit of BSTY is a boost.

## Ordinals safety

`src/core/tx.ts` splits coins into money and held coins. A coin is held when the indexer says it carries an inscription
or runes. On Bitcoin, where a second server answers that question, a coin that could not be checked is held as well,
whatever its size, until the server answers. The app says so.

- Payments only ever spend money coins.
- Sending an inscription puts its coin first and pays it out whole as the first output, so the inscribed unit keeps
  its position (ord's first-in-first-out rule). Other coins pay the fee.
- A sweep puts every held coin first, each into an output of exactly its own value in the same order, then all money
  into one output.

## Session keys and Burner Connect

A session is a rule the wallet checks before it signs without asking: one network, an expiry time, a total budget
(fees included), a limit per payment and, optionally, a list of addresses. The key is never handed out.

Apps ask for a session with the small SDK in `public/sdk/burner-connect.js`:

```js
import { BurnerConnect } from './sdk/burner-connect.js';

const burner = new BurnerConnect('https://your-wallet-host/');
await burner.open();                               // opens the wallet in a tab
await burner.requestSession({                      // the person approves this in the wallet
  label: 'Boost Arcade', chain: 'bsty',
  budget: BurnerConnect.coins(5), perPayment: BurnerConnect.coins(0.25),
  minutes: 30, allow: ['gb1p...'],
  // near: '<wallet key>',                         // optional: only while that burner is around
});
const { txid } = await burner.pay('gb1p...', BurnerConnect.coins(0.1));
```

The wallet shows the person the app's real origin (taken from the browser, not from the request), enforces every limit
itself and refuses anything outside the session with a reason. `public/arcade.html` is a working example.

The wallet refuses to run inside another page's frame, so it cannot be dressed up to trick clicks.

## Encrypted notes

Both burners use the Taproot output key that is already in their address, so an address is all you need to write to
someone. The shared key is HKDF-SHA256 over the ECDH secret of the two keys; the cipher is ChaCha20-Poly1305. A note
that opens also proves which burner wrote it.

- **Near and far.** The same sealed note travels inside an encrypted mesh session, or over Nostr relays if you allow it.
- **Link notes** of any length are shared as a link or QR.
- **Payment notes** of up to 48 bytes ride in a data output of a payment. The recipient's wallet finds and opens them
  by itself.

Only the sealed form of a note is stored. It is opened when shown.

## Tests

```sh
npm test
```

- `tests/keys.test.ts` address derivation against the published BIP86 vector, GlobalBoost prefixes, WIF.
- `tests/tx.test.ts` payments, change, dust, fee rates, a Schnorr signature verified against its Taproot output key,
  SegWit and Legacy inputs, inscription transfers, sweeps, and that inscription coins are never spent as money.
- `tests/vault.test.ts` encryption at rest, the non-exportable device key, PIN lock, store repair, burn, backups.
- `tests/misc.test.ts` amounts, links, notes, session rules, heat, metadata.
- `tests/providers.test.ts` the chain adapters against recorded-shape server replies (no network).
- `tests/mesh-packet.test.ts` packets and encryption against the test vectors Bitchat publishes.
- `tests/mesh-node.test.ts` meeting, relaying, crowds, fragments and lost links, with a strict model of a Bitchat phone.
- `tests/energy.test.ts` cards, handed-over payments, and pools with independently checked signatures.
- `tests/nostr.test.ts` far delivery against the official NIP-44 vector.
- `tests/swap*.test.ts`, `tests/evm.test.ts`, `tests/chainkeys.test.ts`, `tests/adapters.test.ts`,
  `tests/live-review.test.ts` the other networks and the swaps: [docs/UNIVERSAL.md](docs/UNIVERSAL.md#8-how-it-was-tested-and-what-was-not) says what each proves.
- `tests/market*.test.ts` selling and buying against the explorer's own code, an explorer that lies, and connections that
  break at the wrong moment: [docs/MARKET.md](docs/MARKET.md#7-how-it-was-tested-and-what-was-not) says what each proves.
- `tests/local-mode.test.ts` that nothing gets out in local mode, and that no file can go around it.
- `tests/exchange.test.ts` the whole wallet in a room of people: giving, asking, tabs, offline payments, pools, going dark.

## Status

Version 0.2.0. The logic is covered by the tests above, and the interface has been run end to end in Chrome against the
demo data, including two separate browsers pairing and paying each other.

**Not yet tried on real devices.** Compatibility with Bitchat phones follows from its source code and published test
vectors, and has only been tested against a model of such a phone. Bluetooth, iPhones, live chains and live relays still
need a real test, and nobody outside the project has reviewed the security. [ARCHITECTURE.md](ARCHITECTURE.md) has the
exact list, and closing it is the first item on the [roadmap](ROADMAP.md).

Before trusting it with more than pocket money, send a small payment and a test inscription in and out on each chain.

## Thanks

The mesh speaks the protocol of [Bitchat](https://github.com/permissionlesstech/bitchat), which its authors put in the
public domain. [ARCHITECTURE.md](ARCHITECTURE.md#12-what-was-taken-from-bitchat) lists what was adapted. This project is
not affiliated with Bitchat.

## License

MIT. See [LICENSE](LICENSE).

---

<p align="center">
  <a href="https://globalboost.ai">globalboost.ai</a><br>
  Ownership · Liberty · Privacy
</p>
