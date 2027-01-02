/**
 * What is visible to whom, and the switch that stops it. One row says how
 * things stand, one sheet explains it, and local mode is one tap away.
 */
import { useState, type ReactNode } from 'react';
import { ChevronRight, Eye, EyeOff, Flame, Globe, Radio, ShieldCheck, Snowflake, Store, WifiOff, X, type LucideIcon } from 'lucide-react';
import { LIFE, NEVER, SETTLEMENT, type Fact, type Life, type Reach, type Settlement } from '../../core/privacy';
import { createBurner } from '../../state/actions';
import { setLocalMode } from '../../state/energy';
import { goDark } from '../../state/nearby';
import { getState, toast, useStore } from '../../state/store';
import { openSwaps, useMulti } from '../../state/multi';
import { haptic } from '../haptics';
import { useHeat, usePrivacy } from '../hooks';
import { go } from '../router';
import { Banner, Sheet, Switch } from './ui';

const ICON: Record<Reach, LucideIcon> = { local: ShieldCheck, offline: WifiOff, online: Globe, public: Store };
const FACT_ICON: Record<Fact['id'], LucideIcon> = { servers: Globe, nearby: Radio, payments: Snowflake, market: Store, relays: Radio };

/** One line on the home screen. Tap it for the whole picture. */
export function PrivacyRow() {
  const p = usePrivacy();
  const [open, setOpen] = useState(false);
  const Icon = ICON[p.reach];
  return (
    <>
      <button className="way" data-reach={p.reach} onClick={() => setOpen(true)}>
        <span className="ico"><Icon size={22} /></span>
        <span className="grow">
          <b>{p.label}</b>
          <span className="small muted">{p.text}</span>
        </span>
        <ChevronRight size={18} className="faint" />
      </button>
      {open && <PrivacySheet onClose={() => setOpen(false)} />}
    </>
  );
}

export function PrivacySheet({ onClose }: { onClose: () => void }) {
  const p = usePrivacy();
  return (
    <Sheet title="Who can see what" onClose={onClose}>
      <div className="stack">
        <LocalMode />
        <div className="card flush list">
          {p.facts.map((f) => {
            const Icon = FACT_ICON[f.id];
            return (
              <div className="item" key={f.id}>
                <span className="badge"><Icon size={19} /></span>
                <span className="grow">
                  <span style={{ fontWeight: 650 }}>{f.label}</span>
                  <span className="small muted" style={{ display: 'block' }}>{f.text}</span>
                </span>
                {f.open ? <Eye size={18} className="faint" aria-label="Others can see something here" /> : <EyeOff size={18} className="ok" aria-label="Nobody can see this" />}
              </div>
            );
          })}
        </div>
        <button className="btn block" onClick={() => void startOver().then(onClose)}><Flame size={17} /> Appear as someone new</button>
        <p className="small faint" style={{ marginTop: -8 }}>A fresh burner with a new name, a new address and a new radio identity. What you have stays in this one, and nothing links the two until you move something between them.</p>
        <section>
          <div className="label" style={{ marginBottom: 8 }}>What this wallet never has</div>
          <ul className="plain small muted">{NEVER.map((x) => <li key={x}><X size={14} className="faint" /> {x}</li>)}</ul>
        </section>
      </div>
    </Sheet>
  );
}

/** A new identity in one tap: new key, new name, and gone from the radio. */
async function startOver(): Promise<void> {
  const was = getState().nearby.on;
  goDark();
  const made = await createBurner({ quiet: true });
  haptic('success');
  toast(was ? `You are ${made.name} now. Go visible again when you are ready.` : `You are ${made.name} now`, 'success');
  go('/');
}

/** The switch. Turning it on is instant. Turning it off says first what will happen. */
export function LocalMode({ compact }: { compact?: boolean }) {
  const on = useStore((s) => s.settings.localOnly);
  const held = useStore((s) => s.held.length);
  const swaps = useMulti((m) => openSwaps(m));
  const [asking, setAsking] = useState(false);
  const flip = (v: boolean) => {
    if (v) {
      setLocalMode(true);
      haptic('success');
    } else setAsking(true);
  };
  return (
    <section className={compact ? 'stack tight' : 'card stack tight'} data-local={on || undefined}>
      <div className="row between">
        <div>
          <div style={{ fontWeight: 650 }}>Local mode</div>
          <div className="small muted">{on ? 'On. Nothing goes to a server, whatever you open.' : 'Give, ask and write to people nearby without a single connection to a server.'}</div>
        </div>
        <Switch checked={on} onChange={flip} label="Local mode" />
      </div>
      {!on && swaps > 0 && <Banner kind="warn">You have {swaps === 1 ? 'a swap' : `${swaps} swaps`} open. It can only be collected or taken back online, and there is a deadline. Finish it before you switch this on.</Banner>}
      {asking && (
        <GoOnline
          title="Go online?"
          onClose={() => setAsking(false)}
          onGo={() => {
            setLocalMode(false);
            setAsking(false);
          }}
          action={held ? `Go online and send ${held === 1 ? 'it' : 'them'}` : 'Go online'}
        >
          {held > 0 && <Banner kind="warn"><b>{held} signed payment{held === 1 ? '' : 's'} will be sent.</b> {held === 1 ? 'It becomes' : 'They become'} public and cannot be taken back.</Banner>}
          <p className="muted small">Your Ordpool, Bitcoin, Litecoin and Dogecoin servers will see this device's internet address and which burner addresses it asks about. Local mode stays off until you switch it on again.</p>
        </GoOnline>
      )}
    </section>
  );
}

/** Asked before anything that has not been online goes online. */
export function GoOnline({ title, action, children, onGo, onClose }: { title: string; action: string; children: ReactNode; onGo: () => void; onClose: () => void }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="stack">
        {children}
        <div className="row">
          <button className="btn grow" onClick={onClose}>Stay local</button>
          <button className="btn primary grow" onClick={onGo}><Globe size={17} /> {action}</button>
        </div>
      </div>
    </Sheet>
  );
}

/** How far one payment has got. */
export function SettlementChip({ at }: { at: Settlement }) {
  return <span className={`chip ${at === 'hand' ? 'cool' : at === 'settled' ? 'okc' : ''}`} title={SETTLEMENT[at].text}>{SETTLEMENT[at].label}</span>;
}

/**
 * The line above every button that sends something: does it go online, or stay
 * here? `holdable`: it can wait on this device, signed, for a connection.
 */
export function useOnlineNote(holdable: boolean): { text: string; blocked: boolean; local: boolean } {
  const local = useStore((s) => s.settings.localOnly);
  const online = useStore((s) => s.online && !s.pretendOffline);
  const demo = useStore((s) => s.settings.demo);
  if (local) return holdable ? { local, blocked: false, text: 'Stays on this device, signed, until you leave local mode.' } : { local, blocked: true, text: 'Local mode is on. This can only be sent online.' };
  if (!online) return holdable ? { local, blocked: false, text: 'No connection. Stays here, signed, and goes online by itself later.' } : { local, blocked: false, text: 'There is no connection right now.' };
  return { local, blocked: false, text: demo ? 'Would go online now and become public. This is a demo, so it does not.' : 'Goes online now. From then on it is public and cannot be taken back.' };
}

/** Shown when a burner has collected a long trail. It can be put aside, and comes back on the next visit. */
const later = new Set<string>();
export function HeatNote() {
  const heat = useHeat();
  const id = useStore((s) => s.activeId) ?? '';
  const [, redraw] = useState(0);
  const key = `${id}:${heat.level}`;
  if ((heat.level !== 'hot' && heat.level !== 'blazing') || later.has(key)) return null;
  return (
    <section className="card stack tight heat-note">
      <h2 className="h2 row tight"><Flame size={19} className="ember" /> {heat.level === 'blazing' ? 'This burner has done its work' : 'This burner is getting hot'}</h2>
      <p className="small muted">The more it is used, the easier it is to connect the dots. Sweep recommended: move what is left to your own wallet and carry on with a fresh one.</p>
      <div className="row wrap">
        <button className="btn primary sm" onClick={() => go('/burn')}>Sweep it</button>
        <button className="btn sm" onClick={() => void startOver()}>Fresh burner</button>
        <button className="btn sm quiet" onClick={() => (later.add(key), redraw((n) => n + 1))}>Not now</button>
      </div>
    </section>
  );
}

/** Light, use, sweep, burn: where this burner is in its life. */
export function LifeLine({ at }: { at: Life }) {
  const now = LIFE.indexOf(at);
  return (
    <ol className="life" aria-label={`A burner's life. This one is at: ${at}`}>
      {LIFE.map((x, i) => <li key={x} data-done={i < now || undefined} aria-current={i === now ? 'step' : undefined}>{x}</li>)}
    </ol>
  );
}
