/** App shell: top bar, routes, tab bar, global shortcuts and the overlays that can appear anywhere. */
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Command, Eye, EyeOff, Flame, Gamepad2, Gem, Lock, Menu, Radio, ShieldCheck, UsersRound } from 'lucide-react';
import { formatCoin } from './core/format';
import { NETS, type NetId } from './core/assets';
import { CHAINS } from './core/networks';
import { sessionActive } from './core/sessions';
import { createBurner, lock, receiveLinkNote, switchBurner, unlock, updateSettings } from './state/actions';
import { unreadOf } from './state/energy';
import { answerSessionAsk, onSessionAsk, type SessionAsk } from './state/connect';
import { DEMO_BUILD, getState, toast, useStore } from './state/store';
import { Coin } from './ui/components/Coin';
import { Palette, SHORTCUTS } from './ui/components/Palette';
import { PinPad } from './ui/components/PinPad';
import { PrivacySheet } from './ui/components/Privacy';
import { Banner, Sheet, Spinner, Toasts } from './ui/components/ui';
import { useAccount, useHeat } from './ui/hooks';
import { go, useRoute } from './ui/router';
import { Activity } from './ui/screens/Activity';
import { AssetPage, Assets } from './ui/screens/Assets';
import { Backup } from './ui/screens/Backup';
import { Burn } from './ui/screens/Burn';
import { Burners } from './ui/screens/Burners';
import { Fund } from './ui/screens/Fund';
import { Home } from './ui/screens/Home';
import { ListingPage, Market } from './ui/screens/Market';
import { Mint } from './ui/screens/Mint';
import { More } from './ui/screens/More';
import { Nearby } from './ui/screens/Nearby';
import { InscriptionPage, Ordinals } from './ui/screens/Ordinals';
import { Conversation, People, Phone } from './ui/screens/People';
import { PoolPage, Pools } from './ui/screens/Pools';
import { Receive } from './ui/screens/Receive';
import { Send } from './ui/screens/Send';
import { Sessions } from './ui/screens/Sessions';
import { Settings } from './ui/screens/Settings';
import { Board } from './ui/screens/Board';
import { NewSwap, OpenAnswer, OpenOffer, SwapPage, Swaps } from './ui/screens/Swap';
import { Claim, Share } from './ui/screens/Share';
import { Tip } from './ui/screens/Tip';

const framed = typeof window !== 'undefined' && window.top !== window.self;

function useTheme() {
  const theme = useStore((s) => s.settings.theme);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const t = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme;
      document.documentElement.dataset.theme = t;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0A0C24' : '#EDF0F8');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

function LockScreen() {
  const account = useAccount();
  const heat = useHeat();
  return (
    <div className="lock-screen">
      <div className="stack" style={{ alignItems: 'center' }}>
        {account ? <Coin name={account.name} hue={account.hue} heat={heat} size={88} /> : <img src="./brand/icon-128.png" width={72} height={72} alt="" />}
        <PinPad title="Enter your PIN" subtitle="GlobalBoost Burner is locked." onSubmit={(pin) => unlock(pin)} />
      </div>
    </div>
  );
}

/** Opens an incoming note link with the right burner, then shows the conversation. */
function OpenNote({ payload }: { payload: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void receiveLinkNote(payload).then((hit) => {
      if (!hit) return setFailed(true);
      if (hit.accountId !== getState().activeId) switchBurner(hit.accountId);
      go(`/notes/${hit.peer}`, true);
    });
  }, [payload]);
  return failed ? (
    <div className="stack">
      <Banner kind="bad">This note was not written for any burner in this browser. Open the link on the device that holds the burner it was sent to.</Banner>
      <button className="btn" onClick={() => go('/notes', true)}>Go to People</button>
    </div>
  ) : (
    <div className="empty"><Spinner size={22} /></div>
  );
}

/** Shown when an app opened the wallet to ask for a session. */
function Connect() {
  const sessions = useStore((s) => s.sessions);
  const live = sessions.filter((s) => s.origin && sessionActive(s));
  return (
    <div className="stack">
      <h1 className="h1 row tight"><Gamepad2 size={26} /> Connect an app</h1>
      {!window.opener ? (
        <Banner>This page is opened by apps and games that use Burner Connect. Start from the app, and it will bring you here with its request.</Banner>
      ) : live.length > 0 ? (
        <Banner><b className="ok">Connected.</b> Keep this tab open while you use the app. Payments inside the session's limits go through without asking.</Banner>
      ) : (
        <Banner>Waiting for the app's request. You will see exactly what it asks for before anything is allowed.</Banner>
      )}
      {live.length > 0 && <button className="btn" onClick={() => go('/sessions')}>See sessions</button>}
    </div>
  );
}

function AskSheet({ ask }: { ask: SessionAsk }) {
  const c = CHAINS[ask.chain];
  const account = useAccount();
  return (
    <Sheet title="An app asks for a session" onClose={() => answerSessionAsk(false)}>
      <div className="stack">
        <div className="card stack tight">
          <div className="small faint">Request from</div>
          <div className="mono" style={{ fontSize: 'var(--t-md)', fontWeight: 700 }}>{ask.origin}</div>
          <div className="small muted">It calls itself "{ask.label}". Trust the address above, not the name.</div>
        </div>
        <dl className="kv">
          <dt>Burner</dt><dd>{account?.name}</dd>
          <dt>Network</dt><dd>{c.name}</dd>
          <dt>Budget</dt><dd>{formatCoin(ask.budget)} {c.ticker}, fees included</dd>
          <dt>Per payment</dt><dd>up to {formatCoin(ask.perPayment)} {c.ticker}</dd>
          <dt>Lasts</dt><dd>{ask.minutes} minutes</dd>
          {ask.near && (<><dt>Only near</dt><dd>{ask.near.name}</dd></>)}
          <dt>Can pay</dt><dd>{ask.allow.length ? `only ${ask.allow.length} listed address${ask.allow.length === 1 ? '' : 'es'}` : 'any address'}</dd>
        </dl>
        {ask.allow.length === 0 && <Banner kind="warn">This session is not limited to particular addresses. Within the budget, the app decides where payments go.</Banner>}
        <p className="small faint">The app never gets your key. It also learns this burner's {c.name} address. You can end the session at any time under Session keys.</p>
        <div className="row">
          <button className="btn grow" onClick={() => answerSessionAsk(false)}>Decline</button>
          <button className="btn primary grow" onClick={() => (answerSessionAsk(true), toast('Session started', 'success'))}>Allow</button>
        </div>
      </div>
    </Sheet>
  );
}

function BurnerSwitcher({ onClose }: { onClose: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const activeId = useStore((s) => s.activeId);
  return (
    <Sheet title="Burners" onClose={onClose}>
      <div className="list" style={{ margin: '0 -8px' }}>
        {accounts.map((a) => (
          <button key={a.id} className="item" style={{ borderRadius: 12, borderTop: 0, background: a.id === activeId ? 'var(--surface-2)' : undefined }} onClick={() => (switchBurner(a.id), onClose(), go('/'))}>
            <Coin name={a.name} hue={a.hue} size={40} />
            <span className="grow" style={{ fontWeight: 650 }}>{a.name}</span>
            {a.id === activeId && <span className="chip okc">In use</span>}
          </button>
        ))}
      </div>
      <button className="btn block" style={{ marginTop: 12 }} onClick={() => (onClose(), go('/burners'))}>Manage burners</button>
    </Sheet>
  );
}

const TABS: [string, string, typeof Flame, string[]][] = [
  ['/', 'Burner', Flame, ['', 'send', 'receive', 'tip', 'fund', 'pay', 'activity']],
  ['/notes', 'People', UsersRound, ['notes', 'note']],
  ['/nearby', 'Nearby', Radio, ['nearby', 'pair', 'phone', 'pools']],
  ['/ordinals', 'Ordinals', Gem, ['ordinals', 'market', 'mint']],
  ['/more', 'More', Menu, ['more', 'sessions', 'share', 'burn', 'backup', 'settings', 'burners', 'claim', 'connect']],
];

function Shell() {
  const route = useRoute();
  const account = useAccount();
  const privacy = useStore((s) => s.settings.privacy);
  const hasPin = useStore((s) => s.hasPin);
  const online = useStore((s) => s.online);
  const local = useStore((s) => s.settings.localOnly);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const unread = useStore((s) => unreadOf(s.activeId));
  const visible = useStore((s) => s.nearby.on);
  const [palette, setPalette] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [help, setHelp] = useState(false);
  const [ask, setAsk] = useState<SessionAsk | null>(null);
  const openPalette = useCallback(() => setPalette(true), []);
  useEffect(() => onSessionAsk(setAsk), []);

  // Keyboard shortcuts (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') return e.preventDefault(), setPalette((v) => !v);
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      const k = e.key.toLowerCase();
      const map: Record<string, string> = { s: '/send', r: '/receive', t: '/tip', f: '/fund', o: '/ordinals', c: '/mint', m: '/market', a: '/activity', n: '/notes', b: '/burners', w: '/nearby' };
      if (map[k]) return go(map[k]);
      if (k === '/') return e.preventDefault(), setPalette(true);
      if (k === '?') return setHelp(true);
      if (k === 'p') return updateSettings({ privacy: !getState().settings.privacy });
      if (k === 'l') return lock();
      if (/^[1-9]$/.test(k)) {
        const a = getState().accounts[Number(k) - 1];
        if (a) switchBurner(a.id), toast(`Switched to ${a.name}`);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Request links arrive as #/pay?...: hand them to the Send screen.
  useEffect(() => {
    if (route.path === '/pay') go(`/send?${route.query.toString()}`, true);
  }, [route]);

  const [first, second, third] = route.parts;
  let page;
  let narrow = true;
  if (first === 'burn') {
    // Stays mounted while the last burner burns, so the closing screen is not cut off.
    page = <Burn />;
  } else if (!account) {
    page = <NoBurner />;
  } else if (!first) {
    page = <Home />;
    narrow = false;
  } else if (first === 'send' || first === 'pay') page = <Send key={route.query.toString()} />;
  else if (first === 'receive') page = <Receive />;
  else if (first === 'tip') page = <Tip />;
  else if (first === 'fund') page = <Fund />;
  else if (first === 'ordinals' && (second === 'bsty' || second === 'btc') && third) page = <InscriptionPage key={third} chain={second} id={third} />;
  else if (first === 'ordinals') {
    page = <Ordinals />;
    narrow = false;
  } else if (first === 'activity') page = <Activity />;
  else if (first === 'notes' && second) page = <Conversation key={second} peer={second} />;
  else if (first === 'notes') page = <People />;
  else if (first === 'nearby' || first === 'pair') page = <Nearby key={first} />;
  else if (first === 'phone' && second) page = <Phone key={second} id={second} />;
  else if (first === 'pools' && second) page = <PoolPage key={second} id={second} />;
  else if (first === 'pools') page = <Pools />;
  else if (first === 'note' && second) page = <OpenNote payload={second} />;
  else if (first === 'assets' && second && second in NETS) page = <AssetPage key={second} net={second as NetId} />;
  else if (first === 'assets') page = <Assets />;
  else if (first === 'swap' && second === 'new') page = <NewSwap key={route.query.toString()} />;
  else if (first === 'swap' && second === 'board') page = <Board />;
  else if (first === 'swap' && second === 'o' && third) page = <OpenOffer key={third} payload={third} />;
  else if (first === 'swap' && second === 't' && third) page = <OpenAnswer key={third} payload={third} />;
  else if (first === 'swap' && second) page = <SwapPage key={second} id={second} />;
  else if (first === 'swap') page = <Swaps />;
  else if (first === 'mint') page = <Mint key={account.id} />;
  else if (first === 'market' && second && /^\d{1,15}$/.test(second)) page = <ListingPage key={second} id={Number(second)} />;
  else if (first === 'market') {
    page = <Market />;
    narrow = false;
  } else if (first === 'more') page = <More onPalette={openPalette} />;
  else if (first === 'sessions') page = <Sessions />;
  else if (first === 'share') page = <Share />;
  else if (first === 'claim' && second) page = <Claim payload={second} />;
  else if (first === 'backup') page = <Backup />;
  else if (first === 'settings') page = <Settings />;
  else if (first === 'burners') page = <Burners />;
  else if (first === 'connect') page = <Connect />;
  else page = <Home />;

  return (
    <div className="app">
      <header className="topbar">
        <button className="btn quiet sm" style={{ paddingLeft: 4, gap: 10 }} onClick={() => setSwitcher(true)} aria-label="Switch burner">
          {account && <Coin name={account.name} hue={account.hue} size={30} />}
          <span className="clip" style={{ maxWidth: '42vw', color: 'var(--text)' }}>{account?.name ?? 'No burner'}</span>
          <ChevronDown size={16} />
        </button>
        <span className="grow" />
        {local ? <button className="chip cool" onClick={() => setPrivacyOpen(true)}><ShieldCheck size={13} /> Local only</button> : !online && <span className="chip">Offline</span>}
        <button className="iconbtn" aria-pressed={privacy} aria-label={privacy ? 'Turn privacy mode off' : 'Turn privacy mode on'} onClick={() => updateSettings({ privacy: !privacy })}>
          {privacy ? <EyeOff size={20} /> : <Eye size={20} />}
        </button>
        <button className="iconbtn" aria-label="Commands" onClick={openPalette}><Command size={20} /></button>
        {hasPin && <button className="iconbtn" aria-label="Lock" onClick={lock}><Lock size={19} /></button>}
      </header>

      <nav className="tabbar" aria-label="Main">
        <div className="rail-brand"><img src="./brand/icon-128.png" alt="" /> <span>GlobalBoost<br />Burner</span></div>
        {TABS.map(([path, label, Icon, owns]) => (
          <button key={path} className={`tab ${path === '/nearby' ? 'heart' : ''}`} data-on={(path === '/nearby' && visible) || undefined} aria-current={owns.includes(first ?? '') ? 'page' : undefined} onClick={() => go(path)}>
            <Icon size={22} />
            {label}
            {path === '/notes' && unread > 0 && <i className="dot" aria-label={`${unread} unread`} />}
          </button>
        ))}
      </nav>

      <main className={`main ${narrow ? 'narrow' : ''}`}>{page}</main>

      {palette && <Palette onClose={() => setPalette(false)} />}
      {switcher && <BurnerSwitcher onClose={() => setSwitcher(false)} />}
      {privacyOpen && <PrivacySheet onClose={() => setPrivacyOpen(false)} />}
      {ask && <AskSheet ask={ask} />}
      {help && (
        <Sheet title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <dl className="kv">
            {SHORTCUTS.map(([k, v]) => (
              <span key={k} style={{ display: 'contents' }}><dt><span className="kbd">{k}</span></dt><dd>{v}</dd></span>
            ))}
          </dl>
        </Sheet>
      )}
    </div>
  );
}

function NoBurner() {
  return (
    <div className="empty" style={{ paddingTop: '18vh' }}>
      <img src="./brand/icon-128.png" width={72} height={72} alt="" style={{ margin: '0 auto 16px' }} />
      <h1 className="h1">No burner here</h1>
      <p style={{ margin: '8px 0 20px' }}>Light a new one. It takes no time and asks nothing.</p>
      <button className="btn primary" onClick={() => void createBurner()}><Flame size={18} /> Light a new burner</button>
    </div>
  );
}

export function App() {
  const phase = useStore((s) => s.phase);
  useTheme();
  // A wallet inside someone else's page could be dressed up to trick clicks. Refuse to run framed.
  if (framed && !DEMO_BUILD) {
    return (
      <div className="lock-screen">
        <div className="stack center" style={{ maxWidth: 380 }}>
          <img src="./brand/icon-128.png" width={72} height={72} alt="" style={{ margin: '0 auto' }} />
          <h1 className="h1">Open the wallet in its own tab</h1>
          <p className="muted">For your safety GlobalBoost Burner does not run inside another page.</p>
          <a className="btn primary" href={location.href} target="_blank" rel="noopener">Open GlobalBoost Burner</a>
        </div>
      </div>
    );
  }
  return (
    <>
      {phase === 'loading' ? (
        <div className="lock-screen"><img src="./brand/icon-128.png" width={72} height={72} alt="GlobalBoost Burner" className="tick-in" /></div>
      ) : phase === 'locked' ? (
        <LockScreen />
      ) : (
        <Shell />
      )}
      <Toasts />
    </>
  );
}
