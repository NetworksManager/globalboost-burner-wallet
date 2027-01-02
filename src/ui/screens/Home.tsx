/** Home: the burner's coin and heat, the four balances of the Bitcoin family against their safe lines, and the main actions. */
import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, ChevronRight, Flame, HandCoins, ImagePlus, Plus, Radio, RefreshCw, ShieldCheck } from 'lucide-react';
import type { HistoryItem } from '../../chain/types';
import { formatCoin, glanceDecimals, shortAddr, timeAgo } from '../../core/format';
import { CHAINS, type ChainId, type UtxoChainId } from '../../core/networks';
import { lifeOf, SETTLEMENT, settlementOf } from '../../core/privacy';
import { createBurner, refresh, updateSettings } from '../../state/actions';
import { balanceOf, isOpenSwap, isSetAside, refreshNet, useMulti, type AltChain } from '../../state/multi';
import { useStore } from '../../state/store';
import { Coin, heatColor } from '../components/Coin';
import { InscriptionArt, InscriptionThumb } from '../components/Media';
import { HeatNote, LifeLine, PrivacyRow } from '../components/Privacy';
import { Amount, Banner, ChainChip, Sheet, Spinner } from '../components/ui';
import { haptic } from '../haptics';
import { useAccount, useChain, useHeat, useTotals } from '../hooks';
import { go } from '../router';

/** Balance against the "safe to leave" line: cool up to the line, ember past it. `onOver` is where the surplus can be moved out. */
function SafeMeter({ chain, total, safe, onOver }: { chain: UtxoChainId; total: number; safe: number; onOver: (over: number) => void }) {
  const privacy = useStore((s) => s.settings.privacy);
  if (safe <= 0) return null;
  const over = Math.max(0, total - safe);
  // The line sits at 62% of the bar; past it the bar keeps growing, squeezed toward the end.
  const LINE = 62;
  const within = Math.min(total, safe) / safe;
  const beyond = over > 0 ? Math.min(1, Math.log10(1 + over / safe) / Math.log10(11)) : 0;
  const ticker = CHAINS[chain].ticker;
  return (
    <div>
      <div className="meter" role="img" aria-label={over > 0 ? `${formatCoin(over)} ${ticker} over the safe to leave amount` : 'Within the safe to leave amount'}>
        <div className="fill" style={{ width: `${within * LINE}%`, borderRadius: over > 0 ? '999px 0 0 999px' : undefined }} />
        {over > 0 && <div className="over" style={{ left: `${LINE}%`, width: `${Math.max(3, beyond * (100 - LINE))}%` }} />}
        <div className="line" style={{ left: `${LINE}%` }} />
      </div>
      <div className="meter-legend">
        <span className="muted">
          <ShieldCheck size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} className="arc" />
          Safe to leave {privacy ? '••••' : formatCoin(safe)}
        </span>
        {over > 0 ? (
          <button className="linkbtn" style={{ color: 'var(--ember)' }} onClick={() => onOver(over)}>
            {privacy ? 'Over the line, move it out' : `Move ${formatCoin(over, { max: glanceDecimals(over) })} out`}
          </button>
        ) : (
          <span className="faint">{total > 0 ? 'Within the line' : 'Empty'}</span>
        )}
      </div>
    </div>
  );
}

function Balance({ chain, lead }: { chain: ChainId; lead?: boolean }) {
  const t = useTotals(chain);
  const d = useChain(chain);
  const safe = useStore((s) => s.settings.safeLine[chain]);
  const cold = useStore((s) => s.settings.cold[chain]);
  const loadingFirst = d.updatedAt === 0 && d.loading;
  return (
    <div className="bal">
      <div className="row between" style={{ alignItems: 'baseline' }}>
        <span className="row tight" style={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
          <span className={`num ${lead ? 'big' : 'mid'} ${loadingFirst ? 'skeleton' : ''}`}>
            <Amount units={t.total} glance />
          </span>
          <span className="ticker">{CHAINS[chain].ticker}</span>
        </span>
        <span className="small faint" style={{ whiteSpace: 'nowrap' }}>
          {t.pending !== 0 && <span className="pending-dot" />}
          {t.pending !== 0 ? 'Confirming' : d.error ? 'Offline' : ''}
        </span>
      </div>
      <SafeMeter chain={chain} total={t.total} safe={safe} onOver={(over) => go(cold ? `/send?c=${chain}&to=${cold}&a=${formatCoin(over, { group: false })}&cold=1` : '/burn')} />
      {d.error && d.updatedAt === 0 && <div className="small" style={{ color: 'var(--bad)', marginTop: 6 }}>{d.error}</div>}
    </div>
  );
}

/** How often the home screen asks the Litecoin and Dogecoin servers again. They are free and shared. */
const ALT_EVERY = 120_000;

/** Litecoin and Dogecoin, next to the home pair. Their details, and sending, are on their own page. */
function AltBalance({ chain }: { chain: AltChain }) {
  const id = useStore((s) => s.activeId);
  const units = useMulti((s) => balanceOf(s, id, chain));
  const error = useMulti((s) => s.errors[`${id}:${chain}`]);
  // Only a line the owner has drawn for this coin counts. There is none by default.
  const safe = useMulti((s) => Number(s.safe[chain] ?? 0));
  const total = Number(units ?? 0n);
  return (
    <div className="bal">
      <button className="row between" style={{ alignItems: 'baseline', width: '100%', textAlign: 'left' }} onClick={() => go(`/assets/${chain}`)} aria-label={`${CHAINS[chain].name}: open`}>
        <span className="row tight" style={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
          <span className={`num mid ${units === null && !error ? 'skeleton' : ''}`}>{units === null && error ? '?' : <Amount units={total} glance />}</span>
          <span className="ticker">{CHAINS[chain].ticker}</span>
        </span>
        <span className="small faint row tight" style={{ whiteSpace: 'nowrap' }}>{error ? (units === null ? 'Could not load' : 'Offline') : ''}<ChevronRight size={16} /></span>
      </button>
      <SafeMeter chain={chain} total={total} safe={safe} onOver={() => go(`/assets/${chain}`)} />
    </div>
  );
}

/** Offers and swaps with coins out of the burner: why the balance is lower than it was. */
function SwapRow() {
  const id = useStore((s) => s.activeId);
  const demo = useStore((s) => s.settings.demo);
  const waiting = useMulti((s) => s.swaps.filter((r) => r.accountId === id && !!r.demo === demo && isOpenSwap(r) && isSetAside(r) && !r.terms).length);
  const locked = useMulti((s) => s.swaps.filter((r) => r.accountId === id && !!r.demo === demo && isOpenSwap(r)).length) - waiting;
  if (waiting + locked === 0) return null;
  const parts = [waiting > 0 && `${waiting} offer${waiting === 1 ? '' : 's'} waiting for a taker`, locked > 0 && `${locked} swap${locked === 1 ? '' : 's'} under way`].filter(Boolean);
  return (
    <button className="way" onClick={() => go('/swap')}>
      <span className="ico"><ArrowLeftRight size={22} /></span>
      <span className="grow">
        <b>{parts.join(', ')}</b>
        <span className="small muted">The coins in {waiting + locked === 1 ? 'it' : 'them'} are not in the balance above</span>
      </span>
      <ChevronRight size={18} className="faint" />
    </button>
  );
}

/** What the heat number means and what to do about it. */
function HeatSheet({ onClose }: { onClose: () => void }) {
  const heat = useHeat();
  const bsty = useTotals('bsty');
  const btc = useTotals('btc');
  const id = useStore((s) => s.activeId);
  const alt = useMulti((s) => (balanceOf(s, id, 'ltc') ?? 0n) + (balanceOf(s, id, 'doge') ?? 0n) > 0n);
  const used = useChain('bsty').history.length + useChain('btc').history.length > 0;
  const life = lifeOf({ used, empty: bsty.total + btc.total === 0 && !alt, heat: heat.level });
  return (
    <Sheet title="Heat" onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ alignItems: 'baseline' }}>
          <span className="num" style={{ fontSize: 'var(--t-3xl)', color: heatColor(heat.score) }}>{heat.score}</span>
          <span className="h2" style={{ color: heatColor(heat.score) }}>{heat.label}</span>
        </div>
        <div className="heatbar" aria-hidden><i style={{ left: `${heat.score}%` }} /></div>
        <p className="muted">{heat.advice}</p>
        <div>
          <LifeLine at={life.at} />
          <p className="small muted" style={{ marginTop: 8 }}>{life.next}</p>
        </div>
        <p className="small muted">
          Every payment leaves a public trace, and a key that lives in a browser carries more risk the more it is used and the more it holds. Heat rises with how recently and how often this burner was used, and with how far its balance is over your safe to leave line. It cools by itself when the burner rests.
        </p>
        <div className="row wrap">
          <button className="btn primary grow" onClick={() => void createBurner().then(onClose)}>Start a fresh burner</button>
          <button className="btn grow" onClick={() => (onClose(), go('/burn'))}>Sweep and burn this one</button>
        </div>
      </div>
    </Sheet>
  );
}

/** The two halves of creating an inscription, and the way back. */
export const mintTitle = (h: Pick<HistoryItem, 'inscriptions' | 'delta'>): string => (h.inscriptions.length ? 'Created' : h.delta < 0 ? 'Paid to create' : 'Taken back');

export function ActivityRow({ h, onClick }: { h: HistoryItem; onClick?: () => void }) {
  const incoming = h.delta > 0;
  const ordinal = h.inscriptions[0];
  // A sale brings money in and a purchase takes it out, with the inscription going the other way. Creating one takes two payments.
  const trade = useStore((s) => s.events.find((e) => e.txid === h.txid && (e.kind === 'bought' || e.kind === 'sold' || e.kind === 'minted'))?.kind);
  const held = useStore((s) => s.held.some((x) => x.txid === h.txid));
  const at = settlementOf({ confirmed: h.confirmed, held });
  // Nobody on the other side: it only changed places at home. (Before it is in a block the server does not say who is.)
  const home = !incoming && h.confirmed && h.others.length === 0;
  const title = trade === 'minted' ? mintTitle(h) : trade ? (trade === 'sold' ? 'Sold' : 'Bought') : ordinal ? (incoming ? 'Inscription received' : home ? 'Inscription moved' : 'Inscription sent') : incoming ? 'Received' : home || h.delta === 0 ? 'Moved' : 'Sent';
  return (
    <button className="item" onClick={onClick}>
      <span className={`badge ${incoming ? 'in' : 'out'}`}>
        {ordinal ? <InscriptionArt card={{ chain: h.chain, id: ordinal.id, kind: (ordinal.kind as never) ?? 'image' }} /> : incoming ? <ArrowDownLeft size={20} /> : <ArrowUpRight size={20} />}
      </span>
      <span className="grow">
        <span className="row tight">
          <span style={{ fontWeight: 650 }}>{title}</span>
          <ChainChip chain={h.chain} />
        </span>
        <span className="small faint clip" style={{ display: 'block' }}>
          {at === 'way' && <span className="pending-dot" />}
          {at !== 'settled' ? <span className={at === 'hand' ? 'arc' : undefined}>{SETTLEMENT[at].label}</span> : h.time ? timeAgo(h.time) : ''}
          {h.others[0] ? ` ${incoming ? 'from' : 'to'} ` : ''}
          {h.others[0] && <PrivAddr a={h.others[0]} />}
        </span>
      </span>
      <span className={`amt ${incoming ? 'in' : ''}`}>
        <Amount units={h.delta} sign glance />
      </span>
    </button>
  );
}

/** The way to the people around, with what is going on there. */
function NearbyRow() {
  const on = useStore((s) => s.nearby.on);
  const count = useStore((s) => Object.values(s.nearby.people).filter((p) => p.burner).length);
  const held = useStore((s) => s.held.filter((h) => h.role !== 'carried').length);
  return (
    <button className="way lead" onClick={() => go('/nearby')}>
      <span className="ico"><Radio size={22} /></span>
      <span className="grow">
        <b>{on ? (count ? `${count} burner${count === 1 ? '' : 's'} around you` : 'Looking around') : 'See who\'s around'}</b>
        <span className="small muted">{held ? `${held} payment${held === 1 ? '' : 's'} in hand, waiting for a connection` : on ? 'Hold someone to give, tap to talk' : 'Give, ask and write across the room, even offline'}</span>
      </span>
      <ChevronRight size={18} className="faint" />
    </button>
  );
}

function PrivAddr({ a }: { a: string }) {
  const privacy = useStore((s) => s.settings.privacy);
  return <span className="mono">{privacy ? '••••••' : shortAddr(a, 7, 5)}</span>;
}

export function Home() {
  const account = useAccount();
  const heat = useHeat();
  const bsty = useChain('bsty');
  const btc = useChain('btc');
  const demo = useStore((s) => s.settings.demo);
  const onboarded = useStore((s) => s.settings.onboarded);
  const hasPin = useStore((s) => s.hasPin);
  const [heatOpen, setHeatOpen] = useState(false);
  const id = account?.id;
  const local = useStore((s) => s.settings.localOnly);
  const loadAlt = () => void (id && Promise.all([refreshNet(id, 'ltc'), refreshNet(id, 'doge')]));
  useEffect(() => {
    if (!id || local) return;
    loadAlt();
    const timer = setInterval(() => document.visibilityState === 'visible' && loadAlt(), ALT_EVERY);
    return () => clearInterval(timer);
  }, [id, demo, local]);
  if (!account) return null;
  const recent = [...bsty.history, ...btc.history].sort((a, b) => Number(a.confirmed) - Number(b.confirmed) || (b.time ?? 0) - (a.time ?? 0)).slice(0, 5);
  const loading = bsty.loading || btc.loading;
  const status = [bsty.status, btc.status].find((s) => !s.ordinalsOk);

  return (
    <div className="home">
      <div className="stack">
        {demo && (
          <Banner kind="demo">
            <b>Demo data.</b> Everything here is made up. Nothing touches a network.
          </Banner>
        )}
        <section className="card pad-lg">
          <button className="hero" onClick={() => setHeatOpen(true)} aria-label={`Heat: ${heat.label}. Open details`}>
            <Coin name={account.name} hue={account.hue} heat={heat} size={76} />
            <span className="grow" style={{ textAlign: 'left' }}>
              <span className="hero-name clip" style={{ display: 'block' }}>{account.name}</span>
              <span className="row tight" style={{ margin: '5px 0 8px' }}>
                <Flame size={16} style={{ color: heatColor(heat.score) }} />
                <span style={{ fontWeight: 700, color: heatColor(heat.score) }}>{heat.label}</span>
                <span className="faint small">{heat.score} of 100</span>
              </span>
              <span className="heatbar" aria-hidden style={{ display: 'block' }}><i style={{ left: `${heat.score}%` }} /></span>
            </span>
          </button>

          <div style={{ marginTop: 'var(--s-3)' }}>
            <Balance chain="bsty" lead />
            <Balance chain="btc" />
            <AltBalance chain="ltc" />
            <AltBalance chain="doge" />
          </div>
          <button className="btn sm quiet" style={{ marginTop: 2, marginLeft: -8 }} onClick={() => go('/assets')}>All networks <ChevronRight size={16} /></button>

          <div className="actions">
            <button className="action lead" onClick={() => (haptic('tap'), go('/send'))}><span className="ico"><ArrowUpRight size={22} /></span>Send</button>
            <button className="action" onClick={() => (haptic('tap'), go('/receive'))}><span className="ico"><ArrowDownLeft size={22} /></span>Receive</button>
            <button className="action" onClick={() => (haptic('tap'), go('/tip'))}><span className="ico"><HandCoins size={22} /></span>Tip</button>
            <button className="action" onClick={() => (haptic('tap'), go('/fund'))}><span className="ico"><Plus size={22} /></span>Add funds</button>
          </div>
        </section>

        {onboarded && <HeatNote />}
        <SwapRow />
        <NearbyRow />
        <PrivacyRow />
        {status?.note && <Banner kind="warn">{status.note}</Banner>}
        {!onboarded && (
          <section className="card stack tight">
            <h2 className="h2">Your burner is ready</h2>
            <LifeLine at="Light" />
            <p className="muted small">
              It is temporary, like cash in a pocket. Its key was made in this browser a moment ago and never leaves it. We did not ask who you are, and there is nothing to sign up for. Put in what you need for today, use it, sweep what is left to your own wallet, and burn it.
            </p>
            <div className="row wrap" style={{ marginTop: 6 }}>
              <button className="btn primary sm" onClick={() => updateSettings({ onboarded: true })}>Got it</button>
              {!hasPin && <button className="btn sm" onClick={() => (updateSettings({ onboarded: true }), go('/settings?pin=1'))}>Add a PIN</button>}
              <button className="btn sm quiet" onClick={() => (updateSettings({ onboarded: true }), go('/backup'))}>I have a key to import</button>
            </div>
          </section>
        )}
      </div>

      <div>
        <div className="section-head" style={{ marginTop: 0 }}>
          <h2 className="h2 row tight"><span className="roundel" /> GlobalBoost Ordinals</h2>
          <span className="row tight">
            <button className="btn sm" onClick={() => go('/mint')}><ImagePlus size={16} /> Create</button>
            <button className="btn sm quiet" onClick={() => go('/ordinals')}>{bsty.inscriptions.length ? `All ${bsty.inscriptions.length}` : 'Gallery'} <ChevronRight size={16} /></button>
          </span>
        </div>
        {bsty.inscriptions.length > 0 ? (
          <div className="strip">
            {bsty.inscriptions.slice(0, 12).map((c) => (
              <InscriptionThumb key={c.id} card={c} onOpen={() => go(`/ordinals/bsty/${c.id}`)} />
            ))}
          </div>
        ) : (
          <div className="card small muted">
            Nothing here yet. Create one from a photo or a few words, or have one sent to this burner's GlobalBoost address.
            {btc.inscriptions.length > 0 && ' Your Bitcoin Ordinals are in the gallery.'}
          </div>
        )}
        {btc.inscriptions.length > 0 && (
          <button className="btn sm quiet" style={{ marginTop: 4 }} onClick={() => go('/ordinals?c=btc')}>
            <span className="btc-mark" style={{ width: 18, height: 18, fontSize: 11 }}>₿</span> {btc.inscriptions.length} Bitcoin Ordinal{btc.inscriptions.length === 1 ? '' : 's'} <ChevronRight size={16} />
          </button>
        )}

        <div className="section-head">
          <h2 className="h2">Latest activity</h2>
          <span className="row tight">
            <button className="iconbtn" onClick={() => (void refresh(undefined, undefined, { force: true }), loadAlt())} aria-label="Refresh">{loading ? <Spinner /> : <RefreshCw size={18} />}</button>
            <button className="btn sm quiet" onClick={() => go('/activity')}>All <ChevronRight size={16} /></button>
          </span>
        </div>
        <div className="card flush">
          {recent.length === 0 ? (
            <div className="empty">
              <h2 className="h2">No activity yet</h2>
              <p className="small">Add funds or share your address to get started.</p>
              <button className="btn sm" style={{ marginTop: 12 }} onClick={() => go('/receive')}>Show my address</button>
            </div>
          ) : (
            <div className="list">{recent.map((h) => <ActivityRow key={h.chain + h.txid} h={h} onClick={() => go(`/activity?tx=${h.txid}`)} />)}</div>
          )}
        </div>
      </div>
      {heatOpen && <HeatSheet onClose={() => setHeatOpen(false)} />}
    </div>
  );
}
