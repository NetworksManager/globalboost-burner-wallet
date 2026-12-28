/** Nearby: who is around, and what passes between you. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bluetooth, Droplets, EyeOff, Flame, Hourglass, Plus, QrCode, Radio, Undo2, Users, WifiOff } from 'lucide-react';
import { formatCoin, withTicker } from '../../core/format';
import { sessionRemaining } from '../../core/sessions';
import { bluetoothState, type BluetoothState } from '../../mesh/links/bluetooth';
import { hasCompanion } from '../../mesh/links/companion';
import { canPair } from '../../mesh/links/pair';
import { createBurner, endSession } from '../../state/actions';
import { decline, giveUnder, joinDemoRoom, pourAllowance, pretendOffline } from '../../state/energy';
import { goDark, joinBluetooth, joinCompanion, setOpen } from '../../state/nearby';
import { reachable, toast, useStore, type Exchange, type Person } from '../../state/store';
import { Field, roomWord } from '../components/Field';
import { GiveSheet, type Recipient } from '../components/GiveSheet';
import { PairSheet } from '../components/PairSheet';
import { LocalMode } from '../components/Privacy';
import { Amount, Banner, Sheet, Spinner, Switch } from '../components/ui';
import { haptic } from '../haptics';
import { useAccount, useHeat, useTotals } from '../hooks';
import { go, useRoute } from '../router';
import { PoolCard, StartPool } from './Pools';

const UNDO_MS = 3000;

/** Everyone in reach, one entry per wallet. */
export function usePeople(): Person[] {
  const people = useStore((s) => s.nearby.people);
  return useMemo(() => {
    const byKey = new Map<string, Person>();
    for (const p of Object.values(people)) {
      const k = p.key ?? p.id;
      const known = byKey.get(k);
      if (!known || known.lastSeen < p.lastSeen) byKey.set(k, p);
    }
    return [...byKey.values()];
  }, [people]);
}

function linkWord(kinds: string[]): string {
  const names: Record<string, string> = { bluetooth: 'Bluetooth', pair: 'a paired device', companion: 'this phone\'s radio', demo: 'the demo room' };
  return [...new Set(kinds)].map((k) => names[k] ?? k).join(' and ');
}

/* ---------------- ways in ---------------- */

function Ways({ onPair, onJoined }: { onPair: () => void; onJoined?: () => void }) {
  const demo = useStore((s) => s.settings.demo);
  const [bt, setBt] = useState<BluetoothState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void bluetoothState().then(setBt), []);

  const run = async (f: () => Promise<boolean | void>) => {
    setBusy(true);
    try {
      if ((await f()) !== false) onJoined?.();
    } catch (e) {
      toast((e as Error).message, 'error');
      haptic('error');
    } finally {
      setBusy(false);
    }
  };

  const bluetooth = (
    <button key="bt" className={`way ${demo || bt !== 'ready' ? '' : 'lead'}`} disabled={bt !== 'ready' || busy} onClick={() => void run(joinBluetooth)}>
      <span className="ico">{busy && !demo ? <Spinner /> : <Bluetooth size={22} />}</span>
      <span className="grow">
        <b>Join over Bluetooth</b>
        <span className="small muted">
          {bt === 'unsupported' ? 'This browser has no Bluetooth. On Android and computers, Chrome and Edge do.' : bt === 'off' ? 'Bluetooth is off or not available on this device.' : 'Through any phone nearby that runs Bitchat. Pick whichever is listed.'}
        </span>
      </span>
    </button>
  );
  const pair = canPair() && (
    <button key="pair" className={`way ${demo || bt === 'ready' ? '' : 'lead'}`} onClick={onPair}>
      <span className="ico"><QrCode size={22} /></span>
      <span className="grow"><b>Pair with someone</b><span className="small muted">Scan each other's codes on the same Wi-Fi or hotspot. Works on iPhone.</span></span>
    </button>
  );

  return (
    <div className="stack tight">
      {demo && (
        <button className="way lead" disabled={busy} onClick={() => void run(joinDemoRoom)}>
          <span className="ico">{busy ? <Spinner /> : <Users size={22} />}</span>
          <span className="grow"><b>Walk into the demo room</b><span className="small muted">Made-up people, real protocol. Nothing touches a radio or a network.</span></span>
        </button>
      )}
      {hasCompanion() && (
        <button className="way lead" onClick={() => (joinCompanion(), onJoined?.())}>
          <span className="ico"><Radio size={22} /></span>
          <span className="grow"><b>Use this phone's radio</b><span className="small muted">Full mesh through the app you opened this in</span></span>
        </button>
      )}
      {bt === 'ready' || bt === null ? [bluetooth, pair] : [pair, bluetooth]}
    </div>
  );
}

function Dark({ onPair }: { onPair: () => void }) {
  const account = useAccount()!;
  const heat = useHeat();
  const bsty = useTotals('bsty');
  const quiet = useMemo(() => [], []);
  return (
    <div className="stack">
      <Field account={account} heat={heat} people={quiet} empty limit={0} warmth={0} onPour={() => undefined} onOpen={() => undefined} />
      <div>
        <h1 className="h1">See who's around</h1>
        <p className="muted" style={{ marginTop: 6 }}>Give, ask and write to the people in the room as easily as handing over cash. It works without internet, and settles when there is some.</p>
      </div>
      <Ways onPair={onPair} />
      <LocalMode />
      <section className="card stack tight">
        <h2 className="h2">What others can tell</h2>
        <p className="small muted">
          Everyone in radio range can see that a burner called {account.name} is here. Burners you meet also learn its address, and with it what this burner holds, because every chain is public. You get a new radio identity each time you go visible.
        </p>
        {bsty.total > 0 && (
          <button className="btn sm" style={{ alignSelf: 'flex-start', marginTop: 4 }} onClick={() => void createBurner()}><Flame size={16} /> Go as a fresh burner instead</button>
        )}
      </section>
    </div>
  );
}

/* ---------------- what is waiting ---------------- */

function AskCard({ x, onGive }: { x: Exchange; onGive: () => void }) {
  return (
    <div className="askcard">
      <span className="num"><Amount units={x.amount} glance /></span>
      <span style={{ minWidth: 0 }}>
        <button className="clip" style={{ display: 'block', maxWidth: '100%', fontWeight: 650 }} onClick={() => go(`/notes/${x.peer}`)}>{x.peerName}</button>
        <span className="small faint">asks you for BSTY</span>
      </span>
      <span className="row tight">
        <button className="btn sm quiet" onClick={() => decline(x)}>Pass</button>
        <button className="btn sm primary" onClick={onGive}>Give</button>
      </span>
    </div>
  );
}

function Waiting() {
  const held = useStore((s) => s.held);
  const online = useStore(reachable);
  const local = useStore((s) => s.settings.localOnly);
  const mine = held.filter((h) => h.role !== 'carried').length;
  const carried = held.length - mine;
  if (!held.length) return null;
  return (
    <Banner kind={online ? 'info' : 'warn'}>
      <Hourglass size={15} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
      {mine > 0 && <><b>{mine} payment{mine === 1 ? '' : 's'} in hand.</b> {online ? 'Settling now.' : local ? 'Local mode keeps them off the internet. They settle when the other side is online, or when you leave it.' : 'Signed and kept here until there is a connection.'} </>}
      {carried > 0 && <>Carrying {carried} for others.</>}
    </Banner>
  );
}

/** Three seconds to change your mind. Nothing has left yet. */
function Undo({ to, amount, onDone, onUndo }: { to: string; amount: number; onDone: () => void; onUndo: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), UNDO_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="undo" role="status">
      <span className="grow">Giving <b>{formatCoin(amount)} BSTY</b> to {to}</span>
      <button className="btn sm" onClick={onUndo}><Undo2 size={15} /> Undo</button>
      <i style={{ animationDuration: `${UNDO_MS}ms` }} />
    </div>
  );
}

/* ---------------- the screen ---------------- */

export function Nearby() {
  const route = useRoute();
  const account = useAccount();
  const heat = useHeat();
  const nearby = useStore((s) => s.nearby);
  const activeId = useStore((s) => s.activeId);
  const exchanges = useStore((s) => s.exchanges);
  const pools = useStore((s) => s.pools);
  useStore((s) => s.sessions); // the allowance follows these
  const demo = useStore((s) => s.settings.demo);
  const offline = useStore((s) => s.pretendOffline);
  const online = useStore((s) => s.online);
  const local = useStore((s) => s.settings.localOnly);
  const totals = useTotals('bsty');
  const people = usePeople();
  const offered = route.parts[0] === 'pair' ? route.parts[1] : undefined;
  const [pair, setPair] = useState(!!offered);
  const [more, setMore] = useState(false);
  const [newPool, setNewPool] = useState(false);
  const [giving, setGiving] = useState<{ to: Recipient; amount?: number; askId?: string; offerFree?: boolean } | null>(null);
  const [undo, setUndo] = useState<{ n: number; to: Recipient; amount: number } | null>(null);
  const count = useRef(0);

  const burners = people.filter((p) => p.burner);
  const phones = people.length - burners.length;
  const warmth = burners.length ? burners.reduce((n, p) => n + p.warmth, 0) / burners.length : 0;
  const asks = exchanges.filter((x) => x.accountId === activeId && x.kind === 'ask' && x.direction === 'in' && x.state === 'open');
  const allowance = pourAllowance();
  const live = pools.filter((p) => !p.hidden);

  const pour = useCallback((p: Person, amount: number) => {
    // The person may only just have shown their card.
    const key = p.key;
    if (!key) return toast(`Still saying hello to ${p.name}. Try again in a second.`);
    const to = { key, name: p.name, hue: p.hue };
    const a = pourAllowance();
    if (a && amount <= a.perPayment && amount < sessionRemaining(a)) setUndo({ n: ++count.current, to, amount });
    else setGiving({ to, amount, offerFree: true });
  }, []);
  const send = (u: NonNullable<typeof undo>) => {
    setUndo((v) => (v?.n === u.n ? null : v));
    const a = pourAllowance();
    if (!a) return setGiving({ to: u.to, amount: u.amount });
    giveUnder(a, u.to.key, u.amount).then(
      (x) => (haptic('success'), toast(x.state === 'promised' ? `In ${u.to.name}'s hands. Settles once there is internet.` : `${withTicker(u.amount, 'bsty')} to ${u.to.name}`, 'success')),
      (e: Error) => (haptic('error'), toast(e.message, 'error')),
    );
  };
  const open = useCallback((p: Person) => go(p.key ? `/notes/${p.key}` : `/phone/${p.id}`), []);

  if (!account) return null;
  const pairSheet = pair && (
    <PairSheet
      offer={offered}
      onClose={() => {
        setPair(false);
        setMore(false);
        if (offered) go('/nearby', true);
      }}
    />
  );
  if (!nearby.on) return <><Dark onPair={() => setPair(true)} />{pairSheet}</>;

  return (
    <div className="stack">
      <Field account={account} heat={heat} people={people} limit={totals.spendable} warmth={warmth} onPour={pour} onOpen={open} />

      <div className="room-line">
        <span>
          {people.length === 0 ? (
            <><Spinner size={14} /> Looking around through {linkWord(nearby.links.map((l) => l.kind)) || 'a link that is coming back'}</>
          ) : (
            <><b>{roomWord(warmth)}.</b> {burners.length} burner{burners.length === 1 ? '' : 's'}{phones ? ` and ${phones} on Bitchat` : ''}, through {linkWord(nearby.links.map((l) => l.kind))}</>
          )}
        </span>
        {nearby.links.some((l) => l.state === 'reconnecting') && <span className="chip">Reconnecting</span>}
        {!local && (!online || offline) && <span className="chip"><WifiOff size={13} /> No internet</span>}
      </div>
      {people.length > 0 && burners.length > 0 && totals.spendable > 0 && !exchanges.some((x) => x.kind === 'give' && x.direction === 'out') && (
        <Banner><b>Press and hold someone to give.</b> The longer you hold, the more it is. A tap opens the conversation.</Banner>
      )}
      {totals.spendable === 0 && <Banner>This burner is empty, so there is nothing to give yet. You can still ask, write and receive. <button className="linkbtn" onClick={() => go('/fund')}>Add funds</button></Banner>}

      {asks.map((x) => (
        <AskCard key={x.peer + x.id} x={x} onGive={() => setGiving({ to: { key: x.peer, name: x.peerName, hue: people.find((p) => p.key === x.peer)?.hue ?? 210 }, amount: x.amount, askId: x.id })} />
      ))}
      <Waiting />

      <LocalMode />

      <div className="row between">
        <h2 className="h2 row tight"><Droplets size={19} className="arc" /> Pools</h2>
        <span className="row tight">
          {live.length > 2 && <button className="btn sm quiet" onClick={() => go('/pools')}>All {live.length}</button>}
          <button className="btn sm" onClick={() => setNewPool(true)}><Plus size={15} /> Start one</button>
        </span>
      </div>
      {live.length === 0 ? <p className="small faint" style={{ marginTop: -8 }}>Fund something together: nobody holds the money, and it only moves when the goal is met.</p> : live.slice(0, 2).map((p) => <PoolCard key={p.id} record={p} />)}

      <section className="card stack">
        {allowance && (
          <div className="row between">
            <div>
              <div style={{ fontWeight: 600 }}>Pouring freely</div>
              <div className="small faint">{formatCoin(sessionRemaining(allowance), { max: 2 })} BSTY left, up to {formatCoin(allowance.perPayment)} at a time</div>
            </div>
            <button className="btn sm" onClick={() => endSession(allowance.id)}>Stop</button>
          </div>
        )}
        <div className="row between">
          <div>
            <div style={{ fontWeight: 600 }}>Take part</div>
            <div className="small faint">{nearby.open ? 'People can write to you and ask you for something.' : 'You are visible, but notes and asks stay out.'}</div>
          </div>
          <Switch checked={nearby.open} onChange={setOpen} label="Take part" />
        </div>
        {demo && !local && (
          <div className="row between">
            <div>
              <div style={{ fontWeight: 600 }}>Pretend there is no internet</div>
              <div className="small faint">Demo only. Give something, then switch it back and watch it settle.</div>
            </div>
            <Switch checked={offline} onChange={pretendOffline} label="Pretend there is no internet" />
          </div>
        )}
        <div className="row wrap">
          <button className="btn grow" onClick={() => setMore(true)}><Plus size={17} /> Add a link</button>
          <button className="btn grow" onClick={() => goDark('You are no longer visible.')}><EyeOff size={17} /> Go dark</button>
        </div>
      </section>

      {more && !pair && (
        <Sheet title="Add a link" onClose={() => setMore(false)}>
          <div className="stack">
            <p className="muted small">With two links or more, your burner also passes messages between them, so people on one side can reach people on the other. It cannot read what it passes on.</p>
            <Ways onPair={() => setPair(true)} onJoined={() => setMore(false)} />
          </div>
        </Sheet>
      )}
      {pairSheet}
      {newPool && <StartPool onClose={() => setNewPool(false)} />}
      {giving && <GiveSheet {...giving} onClose={() => setGiving(null)} />}
      {undo && <Undo key={undo.n} to={undo.to.name} amount={undo.amount} onDone={() => send(undo)} onUndo={() => (setUndo(null), haptic('tap'), toast('Nothing was sent'))} />}
    </div>
  );
}
