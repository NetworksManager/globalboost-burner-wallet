# Private by default: what the burner takes from Mullvad

Mullvad VPN asks for nothing, needs almost no settings, and protects people who do not know how it works. This document
says how those ideas apply to a wallet you carry into a crowd, what is built, what comes next and in which order.

1. [Principle by principle](#1-principle-by-principle)
2. [Local mode](#2-local-mode)
3. [Who can see what](#3-who-can-see-what)
4. [Heat and the life of a burner](#4-heat-and-the-life-of-a-burner)
5. [What is still open to others](#5-what-is-still-open-to-others)
6. [The plan, in order](#6-the-plan-in-order)

## 1. Principle by principle

| Mullvad | Here | For somebody at an event |
|---|---|---|
| A random number is the account | A burner is made on the first visit, with nothing asked. The first screen says that it is temporary and shows its four stations: light, use, sweep, burn. | Ready while the queue moves. Nothing to sign up for. |
| A kill switch that holds | **Local mode.** While it is on, no request leaves the wallet, whatever is opened. It stays on after a restart. | Pay and be paid across the table without the venue Wi-Fi or a server learning anything. |
| No surprises | Every button that sends something says so above it: *goes online now*, or *stays on this device*. The market and the swap board are closed until you open them, on every visit. | You know the moment something becomes public, before it does. |
| One product, few settings | Selling is what, price, hold. Pay-from and receive addresses are filled in. | Works with one hand. |
| Clear status | One row on the home screen: *Local only*, *Online*, or *Online, with an offer in public*. Each payment is *In hand*, *Going online* or *Settled*. | "Did it go through?" has an answer in words. |
| Protects people who do not read | A hot burner asks to be swept. A burner with an open offer cannot be burned without a warning. A dearer offer cannot be undercut by your own older one. | The usual mistakes are caught. |
| Open about what it cannot do | The sheet *Who can see what* says who sees something right now, not only who does not. | |

## 2. Local mode

A switch on Nearby, on the home screen and in Settings.

**On.** Nothing goes to a server: no balances, pictures, relays or broadcasts. Giving, asking, writing, tabs and pledges go
on over Bluetooth or a paired device. A payment is signed and handed over, and waits *in hand*. Whoever of the people
holding it is online puts it on the network, so the network does not see it come from you.

**Off.** The wallet first says how many signed payments will go out and what the servers will see.

**How it holds.** Every connection goes through one file, `src/chain/gate.ts`: requests, sockets, and the addresses of
pictures and embedded pages. A screen that forgets about local mode gets an error instead of a connection. A test reads
the source and fails when anything new reaches for the network by itself. In Chrome, 25 screens opened in local mode
made no request.

**Why it is not on by default.** A payment in hand is not settled. Until it is, the coins behind it could be spent twice.
If everybody in a room were local by default, nobody would settle anything, and the person selling coffee would carry the
risk. So the wallet settles at once unless you decide otherwise, and makes deciding easy.

**What it does not do.** It covers this wallet, not the phone. Opening the app for the first time, or updating it, loads it
from its host. An open swap has a deadline and needs a connection, and the switch says so.

## 3. Who can see what

Tap the status row. The sheet lists servers, people nearby, payments, the market and relays, each with one sentence about
this moment and an open or closed eye. Below it, **Appear as someone new** makes a fresh burner with a new name, address
and radio identity in one tap.

The words come from `src/core/privacy.ts`, which works them out from the wallet's state and has no opinion of its own. It
only claims what the code in this repository does.

## 4. Heat and the life of a burner

Heat measures how exposed a burner is, from how recently and how often it was used and how much it holds. New:

- From *hot* on, the home screen recommends a sweep and offers a fresh burner. "Not now" lasts for the visit.
- A burner with an open offer is never cold. Its address hangs on a public page.
- Selling from a hot burner says what the buyer can look up, and suggests a quieter way.
- The heat sheet shows where the burner is in its life and the next sensible step.

## 5. What is still open to others

- **Ordpool sees who asks.** Your internet address and the burner addresses you ask about arrive together. The wallet
  cannot hide that. In the deployment that ships with Ordpool GlobalBoost, the web server also writes an access log.
- **Opening the home screen asks four chains.** It shows BSTY, BTC, LTC and DOGE, so a Litecoin and a Dogecoin server learn
  this burner's address and your internet address each time, where before they did only under *All networks*. All four
  addresses come from one key. Local mode stops it, and Settings can name servers of your own.
- **An offer on the swap board is public**, with the burner's public key in it, and coins set aside for it are on a chain.
- **People you meet learn your address**, and with it what the burner holds.
- **Every chain is public.** Sweeping an old burner into a new one links them.
- **Your GlobalBoost and Bitcoin Taproot addresses match.** They hold the same 32 bytes behind `gb1p` and `bc1p`, so whoever
  has one can write the other. For two things nobody should connect, use two burners.
- **A name you choose** goes out over the radio in the clear.

## 6. The plan, in order

Built now: the market, local mode, the status row, settlement in words, heat guidance, the life of a burner.

| | What | Why now | How | Done when |
|---|---|---|---|---|
| 1 | **One real sale** | Everything else rests on it | Regtest with GlobalBoost Core, then a cheap inscription on mainnet, checked on ord-globalboost | It arrives on output 1 at the same offset |
| 2 | **Ordpool without a log** | The largest gap between what we would like to say and what is true | In `ordpool-globalboost`, remove the `log` block from `deploy/Caddyfile` or strip the internet address from it, and say so on the site | A visit leaves nothing on disk |
| 3 | **Offers across the room** | Fits events better than a website: the buyer is standing there | A signed offer is a few hundred bytes. One new message kind in `src/energy/protocol.ts` hands it over; the buyer checks it with `readOffer()` and completes it when online | Two phones without internet can agree on a sale |
| 4 | **An address per person** | The largest leak in a crowd | One-time addresses derived from the card (silent payments), scanned locally | Somebody who paid you cannot see your balance |
| 5 | **Somebody online settles for the room** | Makes local mode comfortable for a whole evening | People who are online offer to broadcast; the giver sees what was settled | A room with one connection settles everybody |
| 6 | **Sell from a fresh burner** | An offer shows the seller's address to everybody | One flow: new burner, move the inscription, list it, paid to the cold wallet | The offer's address has no history |
| 7 | **A burner with an end** | People forget to sweep | An optional end date when it is made, and a reminder in the app | An old burner asks to be swept when it is opened |
| 8 | **Ordpool as an onion service** | Hides the internet address from the server | An onion address for Ordpool, offered in Settings when the wallet runs in Tor Browser | Balances load without the server knowing from where |

Items 1 and 2 need no change to the wallet.
