# Roadmap

In order of priority. Each item says why it comes where it does and how to tell when it is done. How things work today is
in [ARCHITECTURE.md](ARCHITECTURE.md).

## 1. Try it on real devices

Everything so far was tested against a model. Until this is done, treat Nearby as a preview.

| Test | Done when |
|---|---|
| One Android phone with Chrome, one iPhone and one Android phone with Bitchat from the store | The burner sees both, private messages go both ways, and neither app shows errors. |
| Two Android phones with Chrome and a Bitchat phone between them | A give arrives through the Bitchat phone, receipt included. |
| The same with airplane mode on and Bluetooth on | The payment is *in hand* on both sides and settles after one of them reconnects. |
| Two iPhones on a hotspot without mobile data | Pairing by code works at the first try, in sunlight and in a dark room. |
| Live chain, pocket money | A give, a pool with three people and a pledge taken back, on BSTY first, then Bitcoin. |
| One hour visible, screen on | Battery use is written down, and the announce interval adjusted if needed. |

## 1b. Try the other networks and swaps for real

Like Nearby, the multi-chain layer and swaps were tested against models only. The full list, in order, is in
[docs/UNIVERSAL.md, section 9](docs/UNIVERSAL.md#9-before-real-use).

| Test | Done when |
|---|---|
| *All networks* with demo data off | Each default server answers from a browser, or has been replaced by one that does. |
| The lock contract, reviewed | Someone who did not write it has read `contracts/BurnerHTLC.sol` and its tests. |
| The lock contract, deployed | It is on each EVM network, and the addresses are in `SWAP_CONTRACTS`. |
| A swap on test networks, both roles | BSTY for a test token, an inscription for a test NFT, and one swap left to refund on purpose. |
| The same with pocket money | On GlobalBoost and one EVM network first. |
| An offer with coins set aside, on the live board | Listed by one burner, taken by another, swapped, for BSTY and LTC. The steps are in section 9 there. |

## 1c. One real sale

The market was tested against the real explorer, with a stand-in for the node. [docs/MARKET.md](docs/MARKET.md) has the
details, and [docs/PRIVACY.md, section 6](docs/PRIVACY.md#6-the-plan-in-order) has the plan for everything around it.

| Test | Done when |
|---|---|
| ✓ A sale on regtest with GlobalBoost Core | Done in December 2026. Listed by one burner, bought by another, confirmed. |
| The same on mainnet with a cheap inscription | ord-globalboost shows it at the buyer's address, same offset. |
| Take down, cancel for good, and a purchase two people try at once | Each ends the way the app says. |

## 1d. One real inscription

Creating inscriptions was tested on a private chain with GlobalBoost Core 25.1.0, Ordpool GlobalBoost and ord-globalboost.
[docs/MINTING.md](docs/MINTING.md#9-how-it-was-tested-and-what-was-not) has the details. The first one on mainnet is done.
What is left needs real coins and real phones.

| Test | Done when |
|---|---|
| ✓ A photo on mainnet | Done on 28 December 2026. Number 10715 on Ordpool and on a separate ord server, not cursed. |
| A photo from an iPhone and one from an Android phone | Right way up, under 160 kB, and no place or phone model in the file on the chain. |
| A child of one of them | The parent is still on the same boost. |
| Flight mode between the two payments | It finishes by itself after reconnecting. Once more, and the money comes back when asked. |
| Create, price, wait | It is on the market after the next block without another tap. |

## 2. Before promoting it

- **Ordpool without an access log.** The explorer's web server writes one, with internet addresses and the burner
  addresses people ask about. Without it, "nobody keeps a log" would be true for the default server too.
- **Fresh receive addresses.** Today a card shows your address, and with it your balance. Silent-payment style one-time
  addresses, or a handful of prepared ones per person, would let people pay you without learning what you hold. This is
  the largest privacy gain available.
- **An outside security review** of `src/mesh/noise.ts`, `src/energy/` and `src/state/energy.ts`.
- **Block and mute** a person, in Nearby and in far messages.
- **Tell the Bitchat project** about the two `0x47` extension points, so they stay free and nobody is surprised.

## 3. The companion app

A thin native app, first Android, then iOS: the wallet in a web view plus Bitchat's public domain Bluetooth layer, joined
by the `window.GlobalBoostMesh` interface that the page already supports.

It removes the main limit of the browser: burners would find each other directly, with no Bitchat phone in between, and
keep relaying with the screen off. It holds no keys. Done when two phones with nothing but the companion can pay each
other in a field without any network.

Two smaller steps on the way:

- **Event beacon.** A cheap always-on relay (a Raspberry Pi or ESP32 speaking Bitchat's protocol) at the bar or the info
  desk, so visitors with only a browser are connected without needing somebody else's phone.
- **NFC and tap to pair** on Android, as a faster way in than two scans.

## 4. A deeper mesh

- **Carry for later.** Hand a sealed message to somebody who is leaving toward the recipient. Bitchat has a courier format
  to be compatible with.
- **Gossip sync**, so latecomers get pools and receipts they missed from anybody, not only from those who hold them.
- **More than two pairs.** Someone paired with two people already relays between them. Make chains and small rings of
  paired iPhones form without thinking about it.
- **Settlement by relay.** A person with internet offers to broadcast for the whole room, and shows what was settled.
- **Shared contacts with Bitchat:** favourites, and its Nostr private messages, so a conversation started in one app can go
  on in the other.

## 5. More ways to exchange energy

- **Being near, proven.** Bluetooth Channel Sounding or UWB through the companion, so a tab can require a few metres
  instead of "in the mesh".
- **Offline payments with something behind them.** A deposit that a cheated receiver can claim, for vendors who take many
  offline payments.
- **Pools with parts:** several beneficiaries, a minimum and a stretch goal, a public page for the wall of the venue.
- **Asks to the room.** "Anyone have a power bank?" An offer or a need without an amount, answered by a person.
- **Give an inscription** the same way as coins: press, hold, let go.
- **Group rounds:** split a bill among the people you point at.

## 5b. More networks, and quieter swaps

How each family would lock is in [docs/UNIVERSAL.md, section 10](docs/UNIVERSAL.md#10-what-comes-next-family-by-family).

- **Sending on Solana, Tron, the XRP Ledger, Stellar, NEAR and Sui**, then swaps on each: Tron with the same contract,
  the XRP Ledger and Stellar with what their ledgers already have, the others with a small program.
- **The set-aside coins shown on the board's website.** The wallet checks them already; the steps for the explorer are in
  [docs/UNIVERSAL.md, section 4](docs/UNIVERSAL.md#for-the-board-and-for-anybody-else-who-reads-offers).
- **A word when somebody takes your offer.** A maker has to look in every nine hours. A notification from the service worker
  would need a server to push it, so the honest version is a reminder set by the wallet itself.
- **Inscriptions on the board**, with the piece set aside. The script carries one; the board lists coins only.
- **Offers over the mesh and Nostr**, signed by the burner, so a swap can start between two people in a room without a
  link changing hands.
- **A neighbour who collects for you.** Collecting on an EVM chain can be sent by anyone, and a Bitcoin-style collect
  can be signed ahead of time. Somebody who is online could finish a swap for someone who is not.
- **Swaps that leave no shared hash** on the Bitcoin family, with adaptor signatures. The same building block is what
  Monero needs.
- **Zcash transparent sending**, then unshield, swap, shield again, with the public hop said plainly.
- **Sweep everything**: one flow that empties a burner on every network before it burns.
- **Tip mode and session keys** on the other networks.

## 6. Housekeeping

- Load the swap and multi-chain screens only when they are opened. They added about 45 kB compressed to the first visit.

- Load the mesh code only when Nearby is opened. It would make the first visit lighter (now 266 kB compressed).
- Keep the logo and rounded dots of the receive code only if real phones read it as well as a plain one. In a
  simulation the plain style read noticeably better.
- Translations. All text is in the components today.
- Automated browser tests in CI, from the scripts that were used by hand for this version.
