<p align="center">
  <img src="public/brand/globalboost-icon.png" width="96" height="96" alt="GlobalBoost">
</p>

<h1 align="center">GlobalBoost Burner</h1>

<p align="center">
  A burner wallet that lives entirely in the browser, for <strong>GlobalBoost (BSTY)</strong>, <strong>Bitcoin</strong>,
  <strong>GlobalBoost Ordinals</strong> and <strong>Bitcoin Ordinals</strong>.<br>
  Open the page and a wallet is ready. No account, no seed phrase, no server of its own.
</p>

<p align="center"><a href="https://burner.globalboost.ai"><strong>burner.globalboost.ai</strong></a></p>

GlobalBoost Burner is for small, frequent, low-stakes use: tipping, games, events, trading inscriptions. It makes a key
in your browser on the first visit, keeps it encrypted there, signs there, and can be swept and destroyed when you are
done with it.

## What it does

| | |
|---|---|
| **Instant burner** | A key is made with the browser's cryptographic random source on first visit. One key gives a BSTY address and a BTC address (Taproot by default, SegWit and Legacy on request). |
| **Kept encrypted** | Keys are stored in IndexedDB and mirrored to localStorage, always encrypted with a device key that scripts cannot export. An optional 6 digit PIN adds a lock screen and a second layer of encryption. |
| **Send and receive** | Animated QR codes, payment requests with amount and memo as a link or QR, paste or scan anything (address, request, shared burner, private key). |
| **Preview before signing** | Every transaction is built and signed first, then shown in full: each coin in, each output, the fee, where any inscription lands. Holding the button broadcasts exactly that transaction. |
| **GlobalBoost Ordinals** | A dedicated gallery with previews, search over titles, traits and metadata, type filters, full details (number, type, size, boost number, traits, charms, history) and one-tap send. |
| **Bitcoin Ordinals** | Their own gallery and details beside it, visually distinct. |
| **Ordinals-safe by construction** | Coins that carry inscriptions or runes are never spent as money. They only move through the inscription and sweep flows, which keep the inscribed unit in place. |
| **Safe to leave** | You set how much you are comfortable keeping in a browser. The home screen shows each balance against that line and offers to move the rest out. |
| **Heat** | One number for how exposed a burner is, from how recently and how often it was used and how far it is over the line. Hot burners glow; the app suggests rotating to a fresh one. |
| **Tip mode** | Preset BSTY amounts and one hold to send. A tip session makes taps pay at once. |
| **Session keys** | Time-limited, amount-limited, address-limited permission to pay without a prompt, for games and apps (Burner Connect) or for rapid tipping. |
| **Encrypted notes** | Burner-to-burner messages encrypted with the wallet keys themselves, as a link or attached to a payment. |
| **Share a burner** | Make a fresh burner for someone else, put a little in it, hand it over as a link or QR, optionally passphrase-protected. |
| **Sweep and burn** | Send everything to a cold wallet in one transaction, then destroy the key, with a burn animation worth watching. |
| **Several burners** | As many as you like in one browser, each with its own name, coin, balance and heat. |
| **Power use** | Command palette (Ctrl K), keyboard shortcuts, privacy mode, dark and light themes. |
| **Installable** | A PWA: installs to the home screen and opens offline (balances need a connection). |

## Quick start

```sh
npm install
npm run dev          # http://localhost:5173, live servers
npm run dev:demo     # made-up balances and inscriptions, no network
npm test             # unit tests
npm run build        # type check, then a static build in dist/
```

Node.js 20 or newer.

## Deploying

`npm run build` writes plain static files to `dist/`. Upload that folder anywhere: shared hosting, GitHub Pages, your own
server. The build uses relative paths and hash routes, so it works from the root of a domain or from any sub-folder
without configuration.

Serve it over **HTTPS**. Browsers only allow the camera (QR scanning), the clipboard, the service worker and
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

Everything is client-side. There is no backend in this repository and none is needed.

```
                         your browser
┌───────────────────────────────────────────────────────────────────────┐
│  src/ui            React screens and components                       │
│     │                                                                 │
│  src/state         store.ts    app state (no secrets), persistence    │
│     │              actions.ts  the only code that touches the vault   │
│     │              sync.ts     polling, new-block socket, auto-lock   │
│     │              connect.ts  session requests from other pages      │
│     │                                                                 │
│  src/core          keys.ts       key generation, addresses, WIF       │
│     │              vault.ts      encrypted storage, PIN, backups      │
│     │              tx.ts         build, sign, preview (TxPlan)        │
│     │              messaging.ts  encrypted notes                      │
│     │              sessions.ts   session rules                        │
│     │              heat.ts, uri.ts, format.ts, cbor.ts, ...           │
│     │                                                                 │
│  src/chain         ordpool.ts   GlobalBoost  (Ordpool GlobalBoost)    │
│                    bitcoin.ts   Bitcoin      (Esplora + ord server)   │
│                    demo.ts      demo data, no network                 │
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

Only requests for public chain data (your addresses are visible to the servers you ask) and signed transactions.
Point the three server settings at your own Ordpool, Esplora and ord instances to keep even that to yourself.
There is no analytics, no cookies and no third-party script.

## Chain data

| Chain | Default server | Used for |
|---|---|---|
| GlobalBoost | `https://ordpool.globalboost.ai` | balances, coins and the inscriptions they carry, history, fees, broadcast, GlobalBoost Ordinals and their metadata |
| Bitcoin | `https://mempool.space/api` (any Esplora API) | balances, coins, history, fees, broadcast |
| Bitcoin Ordinals | `https://ordinals.com` (any ord server with its JSON API) | inscriptions, and what each coin carries |

All three can be changed in Settings. Network parameters for GlobalBoost (address prefixes `gb1`, `X`/`Y`, WIF `0x80`)
match GlobalBoost Core 25 and the other GlobalBoost wallets. The smallest unit of BSTY is a boost.

## Ordinals safety

`src/core/tx.ts` splits coins into money and held coins. A coin is held when the indexer says it carries an inscription
or runes. On Bitcoin, where a second server answers that question, a coin that could not be checked is also held if it
is small enough to be postage (10,000 sats or less), and the app says so.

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

## Status

Version 0.1.0. The logic layer is covered by the unit tests above and the interface has been run end to end in a
headless browser against the demo provider. The chain adapters follow the Ordpool GlobalBoost source and the public
Esplora and ord APIs and are tested against recorded-shape replies. Before trusting it with more than pocket money,
send a small payment and a test inscription in and out on each chain.

## License

MIT. See [LICENSE](LICENSE).

---

<p align="center">
  <a href="https://globalboost.ai">globalboost.ai</a><br>
  Ownership · Liberty · Privacy
</p>
