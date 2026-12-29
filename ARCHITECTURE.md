# Architecture: the Energy Exchange Mesh

This document explains how GlobalBoost Burner became a tool for people who are near each other, which decisions were
made and why, what runs where, and where the limits are. The user-facing description is in [README.md](README.md); what
comes next is in [ROADMAP.md](ROADMAP.md). The market is in [docs/MARKET.md](docs/MARKET.md), creating inscriptions in [docs/MINTING.md](docs/MINTING.md). The networks beyond GlobalBoost and Bitcoin, and swaps between chains, have
a document of their own: [docs/UNIVERSAL.md](docs/UNIVERSAL.md).

1. [The idea in one page](#1-the-idea-in-one-page)
2. [The constraint that shaped everything](#2-the-constraint-that-shaped-everything)
3. [What runs where](#3-what-runs-where)
4. [Layers and modules](#4-layers-and-modules)
5. [The mesh protocol](#5-the-mesh-protocol)
6. [Cards: from a radio to a wallet](#6-cards-from-a-radio-to-a-wallet)
7. [Energy: giving, asking, tabs, pools](#7-energy-giving-asking-tabs-pools)
8. [Private messages](#8-private-messages)
9. [Security and privacy](#9-security-and-privacy)
10. [Battery and airtime](#10-battery-and-airtime)
11. [Permissions and what happens without them](#11-permissions-and-what-happens-without-them)
12. [What was taken from Bitchat](#12-what-was-taken-from-bitchat)
13. [How it was tested, and what was not](#13-how-it-was-tested-and-what-was-not)

## 1. The idea in one page

A wallet with a chat feature has two halves: messages here, payments there. This design removes the seam with one rule:

> **A signed payment is the message.**

Giving someone 5 BSTY does not mean "tell the network, then tell the person". It means handing the person the finished,
signed transaction, the way you would hand over a note. If there is internet, the network already has it when it
arrives. If there is none, both sides hold it, a few neighbours carry copies, and whoever gets a connection first puts
it on the network for everybody.

Everything else follows from that rule:

- **Asking** is the same thing in reverse, and paying an ask closes it.
- **A tab** lets asks from one person be paid without a prompt, inside limits, while that person is around.
- **A pool** is many signed payments that only become valid together, so nobody ever holds the money.
- **Words** travel with a payment, sealed, without touching the chain.
- **A person**, not an address or a contact, is the thing you see and touch.

## 2. The constraint that shaped everything

Web Bluetooth lets a page act as a **central** only. It can connect to a device, but it cannot advertise itself or accept
connections. There is no plan in the specification to change that, and Safari (so every browser on an iPhone) and
Firefox do not offer Web Bluetooth at all. See the [specification](https://webbluetoothcg.github.io/web-bluetooth/) and
[browser support](https://caniuse.com/web-bluetooth).

So **two browsers can never find each other over Bluetooth**, however good the code is. Three things follow, and the
design is built on them instead of around them:

**Stock Bitchat phones are the bridge.** Reading Bitchat's relay code shows that every phone passes on directed
encrypted packets it cannot read (`RelayController.swift` on iOS, `PacketRelayManager.kt` on Android). If this wallet
speaks Bitchat's protocol exactly, then one phone in the room running the unmodified Bitchat app connects any number of
burners to each other, without that phone knowing what a wallet is. Compatibility is not a nice extra here. It is what
makes a browser-based mesh possible.

**Browsers without Bluetooth need another door.** Two people scan each other's code and get a direct WebRTC connection
over the same Wi-Fi or a phone's hotspot. No server is involved. This works on iPhones.

**A native companion should be a radio, not a second wallet.** A small app that hosts this page in a web view can lend it
a full Bluetooth radio through one JavaScript object. The keys, the rules and the interface stay in one place.

## 3. What runs where

```
   ┌──────────────────────────── the browser (this repository) ───────────────────────────┐
   │                                                                                      │
   │   keys, signing, sealed notes, session rules, pools, the interface                   │
   │   the whole mesh protocol: packets, Noise, fragments, relaying, cards                │
   │                                                                                      │
   └──────┬──────────────────┬───────────────────┬──────────────────┬─────────────────┬───┘
          │ Web Bluetooth    │ WebRTC            │ JavaScript       │ WebSocket       │ HTTPS
          │ (connect out)    │ (after two scans) │ object           │ (off by default)│
   ┌──────┴───────┐   ┌──────┴───────┐   ┌───────┴────────┐  ┌──────┴───────┐  ┌──────┴───────┐
   │ a phone with │   │ another      │   │ companion app  │  │ Nostr relays │  │ Ordpool,     │
   │ stock Bitchat│   │ browser on   │   │ (radio only,   │  │ (sealed mail │  │ Esplora, ord │
   │ relays for   │   │ the same     │   │ not built yet) │  │ for people   │  │ (public chain│
   │ everyone     │   │ Wi-Fi        │   │                │  │ far away)    │  │ data)        │
   └──────┬───────┘   └──────────────┘   └───────┬────────┘  └──────────────┘  └──────────────┘
          │ Bluetooth mesh, up to 7 hops         │
          └───────────── other phones, other burners ─────────────
```

| Task | Browser | Stock Bitchat phone | Companion app (planned) |
|---|---|---|---|
| Hold keys, sign, enforce limits | yes | never | never |
| Speak the mesh protocol, open sessions | yes | for its own chats | no need |
| Relay for others | yes, between its own links | yes | yes, also in the background |
| Be discoverable by advertising | not possible | yes | yes |
| Work with the screen off | no | yes | yes |
| Put waiting payments on the network | yes | no | only through the page |

A browser with two links relays between them. Someone paired by QR code to a person whose browser is also connected to a
Bitchat phone is on that Bluetooth mesh too, iPhone included.

## 4. Layers and modules

Each layer knows nothing of the one above it.

```
  src/ui            Field, GiveSheet, PairSheet, Nearby, People, Pools, and all earlier screens
     │
  src/state         nearby.ts   being visible: the node, its links, who is here, near or far
     │              energy.ts   gives, asks, tabs, held payments, pools
     │              actions.ts  the only code that touches keys (unchanged rule)
     │
  src/energy        protocol.ts what burners say to each other     (no network, no React)
     │              card.ts     proof of which wallet is behind a radio
     │              promise.ts  checking a payment that was handed over
     │              pool.ts     all-or-nothing pools
     │              nostr.ts    sealed mail for people who are far
     │
  src/mesh          node.ts     announce, sessions, relaying       (knows nothing about wallets)
     │              packet.ts   Bitchat's binary packet
     │              noise.ts    Noise XX
     │              fragments.ts, identity.ts, tlv.ts, link.ts
     │
  src/mesh/links    bluetooth.ts, pair.ts, companion.ts            (one pipe to one neighbour each)
```

`src/mesh` could be lifted out and used by any web page that wants to join a Bitchat mesh. `src/demo/neighbours.ts` fills
the demo with people who run this same stack through in-memory links: the announces, handshakes, cards, payments and
pledges in the demo are real, only the radio and the coins are made up.

One runtime dependency was added: [fflate](https://github.com/101arrowz/fflate) (MIT), because Bitchat compresses
packets with raw DEFLATE and browsers cannot do that synchronously.

## 5. The mesh protocol

**Bluetooth.** Service `F47B5E2D-4A9E-4C5A-9B3F-8E1D2C3A4B5C`, characteristic `A1B2C3D4-E5F6-4A5B-8C9D-0E1F2A3B4C5D`,
one packet per write. The page starts with writes of up to 512 bytes and falls back to 182 when a phone refuses them;
larger packets are split into Bitchat fragments. A lost connection is retried for about a minute.

**Packets.** Bitchat's binary format, version 1 and 2, with its padding, compression and Ed25519 signatures. Checked byte
for byte against the test vectors Bitchat publishes.

**Rules followed so that phones accept us:** TTL 7 marks a packet that comes straight from its sender; clocks may differ
by two minutes; when two sides start a handshake at once, the smaller peer ID stays the initiator; packet types this
code does not know are dropped and not relayed.

**Sessions.** `Noise_XX_25519_ChaChaPoly_SHA256`, forward secret, with Bitchat's explicit counters and a replay window.

**Our additions** use two places where Bitchat ignores what it does not know:

| Where | What | Seen by |
|---|---|---|
| Announce packet, record `0x47` | "this is a burner", and whether it takes part | everyone in range |
| Noise payload type `0x47` ("G") | version, kind, then type-length-value records | only the other end |

There are ten kinds: `card`, `note`, `give`, `ask`, `receipt`, `carry`, `tab`, `pool`, `pledge` and `have` (what I already
hold, so only what is missing is sent). To a phone that relays them, they look like any other private message.

No new packet type was added, on purpose: phones drop unknown types instead of relaying them.

## 6. Cards: from a radio to a wallet

A Noise session proves who holds a radio key that was made minutes ago. It says nothing about money. If a nickname were
enough, anyone could call themselves "Coffee stand" and be paid.

So the first thing two burners exchange inside a new session is a **card**: the Taproot output key, a name, a colour, and
a Schnorr signature by that wallet key over

```
tagged_hash("GlobalBoost Burner/card v1",  session hash ‖ radio key ‖ wallet key)
```

The session hash is unique to this handshake and known only to its two ends. A card therefore proves that *this device*
controls *this address*, and a copied card is worthless anywhere else. The domain tag makes sure it can never double as
a signature over a transaction. Nothing except a card is accepted from a burner until its card has been checked, and one
session can only ever show one wallet.

Cards prove control of an address. They do not prove that a name belongs to a person. Two burners may use the same name,
which is why the interface derives colour and default name from the key and shows people, distance and history together.

## 7. Energy: giving, asking, tabs, pools

### Giving

Press and hold someone to pour; the amount grows while you hold and is let go like a gift. Sliding away cancels. Letting
go opens a sheet with what exactly leaves, and one more hold signs it off. That matches the wallet's older rule: nothing
is sent before a preview.

People who give often can switch on **pour freely**: for an hour, up to 25 BSTY at a time and 50 in all, a pour goes out
after three seconds with an undo button instead of a sheet. It is an ordinary session with limits, checked by the same
code as Burner Connect.

### Without internet, or without wanting any

The same path is used in **local mode**, where the owner has switched every server off: signed payments pass from phone to
phone and wait. The gate behind it is `src/chain/gate.ts`, described in [docs/PRIVACY.md](docs/PRIVACY.md#2-local-mode).

```
  giver                          receiver                    up to 3 neighbours
    │  give (signed transaction)     │                              │
    ├───────────────────────────────►│  checks: complete, signed,   │
    │                                │  pays me what it says        │
    │◄───────────────────────────────┤  receipt: received           │
    │  carry (the same transaction)  │                              │
    ├────────────────────────────────┼─────────────────────────────►│
    │                                │                              │
    ·            whoever is online first broadcasts it              ·
    │◄───────────── receipt: settled ─────────────►│                │
```

The interface calls this **in hand, not settled yet**, and means it. Offline, nobody can check that the coins behind a
payment have not been spent elsewhere in the meantime. A dishonest giver can sign the same coins to two people, and only
the first to reach the network is paid. This is the nature of offline payments without trusted hardware or a deposit.
It is fine between people who can see each other and for amounts that suit a burner, and it is not a way to sell a car.
If a payment does fail, the receiver is told so plainly.

Several offline payments in a row work: each can spend the change of the one before, and they are broadcast in order.

### Tabs

A tab is a session bound to a person: a budget, a limit per payment, an expiry, one address, and `near`, the wallet key
of that person. Asks from them are paid without a prompt while a proven session with that key is up. When they leave,
the tab pauses by itself. Apps can request the same thing through Burner Connect with a `near` option.

**What "near" means here:** reachable through the mesh right now, with a fresh cryptographic proof of the wallet key. It
is *not* a distance measurement. A mesh spans several hops, and someone could forward radio traffic from far away. Treat
it as "at the same event", and let the budget be the real limit. See the roadmap for distance bounding.

### Pools

A pool collects toward a goal, for example water for a shelter, and pays it in one transaction or not at all.

It uses a signature flag Bitcoin has always had: `ALL | ANYONECANPAY` signs every output but only one's own input. Each
person signs one of their own coins into a transaction with exactly one output: the goal, paid to the beneficiary.
Alone, that transaction is invalid because it pays out more than comes in. Once the pledges add up, anyone can put the
pieces together and send it.

- **No custodian.** Every coin stays in its owner's wallet until the pool is full.
- **Taking back** a pledge means moving that coin inside your own wallet, which voids the signature.
- **The deadline is a rule of the interface, not of the chain.** After it, wallets take no more
  pledges and offer to take coins back. A pool that was full in time is still sent. An old signature stays valid until
  its coin moves, whatever the clock says, and the interface tells you so.
- **Pledged coins are held.** They use the same protection as inscription coins, so an ordinary payment never spends one
  by accident.
- The finished transaction is always assembled in the same order, so several people finishing it at once produce the
  same transaction rather than conflicting ones.

Pools and pledges spread between burners as they meet, so a pool can fill with no internet anywhere.

### Warmth

Each burner glows by how much it has recently given and received. Others see one of four steps, never a number, and the
owner can switch it off. The glow of the room is drawn from the same steps.

## 8. Private messages

One conversation per person, whatever carried each line:

| Route | When | Protection |
|---|---|---|
| **Near** | they are in the mesh | sealed by wallet key, inside a forward secret Noise session |
| **Far** | they are away, and the owner switched this on | sealed by wallet key, inside a NIP-44 / NIP-59 gift wrap on Nostr relays |
| **Link** | neither works | sealed by wallet key, as a link or QR code to pass on by any means |
| **On-chain** | attached to a payment by choice | sealed by wallet key, up to 48 bytes in a data output (as before) |

The wallet picks the best open route and says which one it used. All of them open with the same key, so a note always
proves which burner wrote it.

**Far delivery** hides the address from relays. A Taproot output key is also a valid Nostr key, so the obvious design would
tell every relay which address gets mail. Instead mail goes to `mailbox = key + H(key, day)·G`, which changes daily and
which only someone who knows the address can work out. A relay that hashed every address on the chain could still match
them, so this protects against curiosity, not against a determined relay.

**People on plain Bitchat** appear too, without a wallet. You can write to each other with Bitchat's own private messages,
and send them a gift: a fresh funded burner as a link, which opens in their browser.

## 9. Security and privacy

What stays as it was: keys are encrypted at rest, only `withKey()` sees them, there is no server of our own, and the
wallet works without any of this. Nothing described here runs until you choose a way in on the Nearby
screen.

| Threat | What is done | What remains |
|---|---|---|
| Someone listens to the radio | Everything between burners is inside Noise. | Names, the burner mark, timing and packet sizes (padded) are visible. A burner's name goes out in the clear, so do not put a real name in it. |
| Someone follows a device from day to day | A new radio identity every time you go visible, wiped when you stop. Bitchat keeps one for good. | Within one visit you can be recognised. |
| Someone pretends to be another person | Cards bind wallet, device and session. Man-in-the-middle attempts fail at the card. | Names are not unique. For large amounts, compare the address. |
| A relay phone is hostile | It can only drop, delay or count packets. | It can keep people from reaching each other. |
| A stranger sends rubbish | Every length, range and field is checked. Links have a rate limit, and handshakes, sessions, fragments and queues have caps. Unknown records are skipped. | A radio can always be jammed. |
| A handed-over payment lies | Its bytes are parsed. What counts is what the transaction really pays you, not what the message says. | Double spending until it settles (section 7). |
| Someone floods you with asks | **Take part** off: you stay visible and nobody can hand you or ask you for anything. | |
| The people you meet look you up | | **Showing a card reveals your address to that burner, and with it your balance and history on a public chain.** This is the largest privacy cost of the design. Use a fresh burner for an event and sweep it after. One-time receive addresses are high on the roadmap. |
| A far message is opened years later | Sealed twice, relays asked to expire it. | No forward secrecy on this route: whoever gets the key later can open mail a relay kept. |
| A lost or unlocked phone | PIN and auto-lock as before; locking also goes dark at once. | Pouring freely, if on, works until locked, inside its limit. |

The wallet has not had an outside security review. Section 13 says what was checked.

## 10. Battery and airtime

- Off by default, and off again by itself: after an hour without a touch (15 minutes to never, in Settings), when the
  page closes, when the wallet locks and when you switch burners. An open tab keeps you visible until it ends.
- No scanning. The browser scans only while its own device list is open. After that there is one connection.
- An announce every 20 seconds, every 6 while nobody has answered yet.
- A burner greets at most 8 others by itself. In a crowd of 200, everyone greeting everyone would be 20,000 handshakes.
  The rest are greeted when you touch them.
- Every link has a limit of 80 packets a second. A packet is relayed once, never back where it came from, after a short
  random delay, and broadcasts travel less far when many links are open.
- The moving sparks are drawn only during a pour or when something arrives. Otherwise the room is a still picture. The
  system's reduced motion setting switches them off.

These are design choices, not measurements. Battery use on real phones has not been measured.

## 11. Permissions and what happens without them

The wallet asks for nothing on load. Each permission is requested by the tap that needs it, after the page has said what
is about to happen, and each has another way in:

| Situation | What the person gets |
|---|---|
| Chrome, Edge or Samsung Internet on Android, or Chrome or Edge on a computer | **Join over Bluetooth**, after picking a phone in the browser's list. Pairing by code as well. |
| iPhone, Safari, Firefox | **Pair with someone** by code is the main button. Bluetooth is shown greyed out, with one line on why. |
| Bluetooth switched off or refused | A message that says which, and pairing by code. |
| No phone with Bitchat in range | The browser's list stays empty and can be closed. The page says beforehand that it joins through a phone that runs Bitchat. |
| No camera | The code can be pasted, or sent through any other app. |
| Not on the same Wi-Fi | One person switches on a hotspot. It needs no internet. |
| No internet | Everything near works. Payments wait in hand. |
| Nobody near | Conversations, sealed links, far delivery if switched on, and the wallet as it always was. |

Pairing codes carry only what matters of a WebRTC session: a fingerprint, two short secrets and an address or two,
packed into about 100 bytes. The rest is rebuilt on arrival. That keeps the code coarse enough to scan from a screen.

### The companion interface

A native app hosts the page and provides one object. The page finds it and offers it first.

```js
window.GlobalBoostMesh = {
  version: 1,
  maxFrame: 512,       // optional, the largest frame it takes
  send(base64) {},     // page to radio: one Bitchat packet
  onframe: null,       // set by the page; call it with each packet that arrives
  onclose: null,       // set by the page; call it when the radio goes away
};
window.dispatchEvent(new Event('globalboost-mesh'));   // when it is added after loading
```

The app needs no keys and sees only what any relay sees. Bitchat's own Bluetooth layer is public domain and does this job
already, which makes the companion a small project rather than a second wallet.

## 12. What was taken from Bitchat

Studied at [bitchat](https://github.com/permissionlesstech/bitchat) commit `18cfe41e` (Unlicense, public domain) and
[bitchat-android](https://github.com/permissionlesstech/bitchat-android) commit `4ea25fe7` (MIT). Everything here is newly
written TypeScript. No source file was copied, apart from two public domain files with test vectors.

| Here | Based on | Changes |
|---|---|---|
| `src/mesh/packet.ts` | `BinaryProtocol.swift`, `MessagePadding.swift` | same bytes |
| `src/mesh/noise.ts` | `NoiseProtocol.swift` and the Noise specification | same bytes |
| `src/mesh/fragments.ts` | Bitchat's fragment layout and limits | same layout |
| `src/mesh/identity.ts` | announce format and peer IDs | a new identity per visit instead of a permanent one; record `0x47` |
| `src/mesh/node.ts` | relay, announce and handshake rules | no gossip sync, no courier, no public chat; a limit on greetings |
| `src/mesh/links/bluetooth.ts` | service and characteristic IDs, write sizes | central role only |
| `src/energy/nostr.ts` | the idea of Nostr as a second road, NIP-44, NIP-59 | rotating mailbox keys |
| `tests/vectors/*.json` | `docs/wire-format-test-vectors.json` and its Noise vectors | copied, public domain |
| `tests/helpers/bitchat-phone.ts` | reception and relay rules, read from the Swift source | a strict model for tests |

The Android app was read to confirm behaviour (relay rules, write handling). No code was adapted from it.

## 13. How it was tested, and what was not

**Checked:**

- 110 automated tests for what this document describes (308 in all, with the multi-chain layer and the market). Among them: Bitchat's published wire-format vectors, the published Noise XX vectors, the official
  NIP-44 vector, and pool signatures against an independently written BIP341 hash.
- The whole wallet in a room of six over three hops: meeting, giving, asking, tabs that respect limits and presence,
  chained offline payments that settle later, a pool that fills, going dark. One test watches the balance the entire time
  and fails if it ever jumps.
- In Chrome, driven automatically: every new screen, in dark and light, on a phone and on a computer; two separate
  browsers pairing over WebRTC and paying each other; the Bluetooth path against a simulated radio and a strict model of
  a Bitchat phone, with large and small writes.
- Pairing codes: read by the wallet's own scanner in 70 of 72 simulated camera views (tilted, small, soft, noisy).

**Not checked. Please read this as a list of things that may still be wrong:**

- **No real phone running Bitchat and no real Bluetooth radio.** The rules come from reading Bitchat's source. A model shows
  that this code follows the rules as they were read. Only a real phone shows that they were read right.
- No iPhone, no Safari, no Firefox, no real camera.
- No live chain: gives, pools and settlement ran against the demo chain only.
- No real Nostr relay.
- No measurements of battery, range or behaviour in a crowd.

The first item on the roadmap is to close this list.
