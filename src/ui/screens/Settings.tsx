/** Settings: look, PIN and auto-lock, the safe-to-leave line, cold wallets, servers, install. */
import { useEffect, useState } from 'react';
import { Download, Lock, Radio, RotateCcw, ShieldCheck } from 'lucide-react';
import { formatCoin, parseCoin } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { CHAIN_IDS, CHAINS, DEFAULT_ENDPOINTS, type ChainId } from '../../core/networks';
import { isDemoBuild, setPin, updateSettings } from '../../state/actions';
import { toast, useStore, type Settings as S } from '../../state/store';
import { ENDPOINT_LABEL, NET_ENDPOINTS, type EndpointKey } from '../../chain/endpoints';
import { EVM_NET_IDS, NETS } from '../../core/assets';
import { saveEndpoints, useMulti } from '../../state/multi';
import { PinPad } from '../components/PinPad';
import { LocalMode } from '../components/Privacy';
import { Banner, Field, PageHead, Segmented, Sheet, Switch } from '../components/ui';
import { go, useRoute } from '../router';
import { installPrompt } from '../install';

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="row between" style={disabled ? { opacity: 0.5, pointerEvents: 'none' } : undefined}>
      <div>
        <div style={{ fontWeight: 600 }}>{label}</div>
        {hint && <div className="small faint">{hint}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

function PinFlow({ onClose }: { onClose: () => void }) {
  const [first, setFirst] = useState<string | null>(null);
  return (
    <Sheet title="PIN" onClose={onClose}>
      <PinPad
        key={first ? 'again' : 'new'}
        title={first ? 'Enter it again' : 'Choose a 6 digit PIN'}
        subtitle={first ? 'Just to be sure.' : 'You will need it to open the wallet and to sign.'}
        onSubmit={async (pin) => {
          if (!first) return void setFirst(pin);
          if (pin !== first) {
            setFirst(null);
            toast('The two PINs did not match. Start again.', 'error');
            return false;
          }
          await setPin(pin);
          onClose();
        }}
      />
      <p className="small faint center" style={{ marginTop: 16 }}>There is no reset. If you forget the PIN, the keys can only come back from a backup.</p>
    </Sheet>
  );
}

/** How this burner behaves among others. */
function NearbySettings() {
  const n = useStore((s) => s.settings.nearby);
  const demo = useStore((s) => s.settings.demo);
  const connected = useStore((s) => s.nearby.relays);
  const [relays, setRelays] = useState(n.relays.join('\n'));
  const set = (p: Partial<S['nearby']>) => updateSettings({ nearby: { ...n, ...p } });
  const list = relays.split(/\s+/).filter(Boolean);
  const bad = list.find((r) => !/^wss:\/\/[^\s/]+(\/\S*)?$/.test(r));
  return (
    <section className="card stack">
      <h2 className="h2 row tight"><Radio size={19} /> Nearby</h2>
      <Toggle label="Carry payments for others" hint="Put a neighbour's signed payment on the network when you are online and they are not. The server sees it come from you." checked={n.carry} onChange={(carry) => set({ carry })} />
      <Toggle label="Show how busy I am" hint="People you meet see one of four steps, never numbers." checked={n.warmth} onChange={(warmth) => set({ warmth })} />
      <div className="field">
        <span className="label">Go dark after</span>
        <Segmented label="Go dark after" value={String(n.autoOffMin)} onChange={(v) => set({ autoOffMin: Number(v) })} options={[['15', '15 min'], ['60', '1 h'], ['240', '4 h'], ['0', 'Never']]} />
        <span className="hint">Without a touch. Saves battery, and an open tab keeps you visible.</span>
      </div>
      <Toggle label="Reach people who are away" hint={demo ? 'Not used with demo data.' : `Leaves sealed messages with public Nostr relays${n.far ? `, ${connected} connected` : ''}.`} checked={n.far} onChange={(far) => set({ far })} />
      {n.far && (
        <>
          <p className="small muted">Relays see your internet address and a mailbox name that changes every day, not your burner's address, and they cannot read anything. They are run by other people.</p>
          <Field label="Relays" hint="One per line." error={bad ? `Not a relay address: ${bad}` : null}>
            <textarea className="input mono" rows={3} value={relays} onChange={(e) => setRelays(e.target.value)} onBlur={() => !bad && list.length > 0 && set({ relays: list.slice(0, 6) })} />
          </Field>
        </>
      )}
    </section>
  );
}

export function Settings() {
  const route = useRoute();
  const s = useStore((st) => st.settings);
  const hasPin = useStore((st) => st.hasPin);
  const protection = useStore((st) => st.protection);
  const persisted = useStore((st) => st.persisted);
  const [pinOpen, setPinOpen] = useState(route.query.get('pin') === '1' && !hasPin);
  const [safe, setSafe] = useState<Record<ChainId, string>>({ bsty: formatCoin(s.safeLine.bsty, { group: false }), btc: formatCoin(s.safeLine.btc, { group: false }) });
  const [cold, setCold] = useState(s.cold);
  const [ep, setEp] = useState(s.endpoints);
  const [canInstall, setCanInstall] = useState(!!installPrompt.event);
  useEffect(() => installPrompt.subscribe(() => setCanInstall(!!installPrompt.event)), []);
  const standalone = typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches;
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent);

  const saveSafe = (chain: ChainId, value: string) => {
    setSafe((v) => ({ ...v, [chain]: value }));
    const units = parseCoin(value);
    if (units !== null) updateSettings({ safeLine: { ...s.safeLine, [chain]: units } });
  };
  const saveCold = (chain: ChainId, value: string) => {
    setCold((v) => ({ ...v, [chain]: value }));
    if (value.trim() === '' || parseAddress(value.trim(), chain)) updateSettings({ cold: { ...s.cold, [chain]: value.trim() } });
  };
  const epChanged = JSON.stringify(ep) !== JSON.stringify(s.endpoints);
  const validUrl = (u: string) => /^https?:\/\/[^\s]+$/.test(u.trim());

  return (
    <div className="stack loose">
      <PageHead title="Settings" />

      <section className="card stack">
        <h2 className="h2">Look and feel</h2>
        <Segmented<S['theme']> label="Theme" value={s.theme} onChange={(theme) => updateSettings({ theme })} options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]} />
        <Toggle label="Privacy mode" hint="Hides amounts, addresses and artwork." checked={s.privacy} onChange={(privacy) => updateSettings({ privacy })} />
        <Toggle label="Touch feedback" hint="A light tap on phones that support it." checked={s.haptics} onChange={(haptics) => updateSettings({ haptics })} />
      </section>

      <section className="card stack">
        <h2 className="h2 row tight"><Lock size={19} /> PIN</h2>
        {hasPin ? (
          <>
            <p className="small muted">The wallet locks when idle. Keys are encrypted with the PIN on top of the device key.</p>
            <div className="field">
              <span className="label">Lock after</span>
              <Segmented label="Lock after" value={String(s.autoLockMin)} onChange={(v) => updateSettings({ autoLockMin: Number(v) })} options={[['1', '1 min'], ['5', '5 min'], ['15', '15 min'], ['0', 'Never']]} />
            </div>
            <div className="row wrap">
              <button className="btn grow" onClick={() => setPinOpen(true)}>Change PIN</button>
              <button className="btn danger" onClick={() => void setPin(null)}>Remove PIN</button>
            </div>
          </>
        ) : (
          <>
            <p className="small muted">Without a PIN, anyone who can open this browser can use the burner. A PIN adds a lock screen and a second layer of encryption.</p>
            <button className="btn primary block" onClick={() => setPinOpen(true)}>Add a PIN</button>
          </>
        )}
        <div className="row tight small faint">
          <ShieldCheck size={15} className={protection === 'device-key' ? 'ok' : ''} />
          {protection === 'device-key' ? 'Keys are encrypted with a device key that scripts cannot export.' : 'This browser has no IndexedDB, so keys use basic protection. Add a PIN.'}
        </div>
      </section>

      <LocalMode />
      <NearbySettings />

      <section className="card stack">
        <h2 className="h2">Safe to leave</h2>
        <p className="small muted">How much you are comfortable keeping in a browser. The home screen shows your balance against this line and offers to move the rest out.</p>
        <div className="row top">
          {CHAIN_IDS.map((c) => (
            <div className="grow" key={c}>
              <Field label={CHAINS[c].ticker} error={parseCoin(safe[c]) === null ? 'Enter an amount.' : null}>
                <input className="input" inputMode="decimal" value={safe[c]} onChange={(e) => saveSafe(c, e.target.value)} />
              </Field>
            </div>
          ))}
        </div>
      </section>

      <section className="card stack">
        <h2 className="h2">Cold wallets</h2>
        <p className="small muted">Where sweeps go. Use addresses from a wallet you keep offline, such as the GlobalBoost paper wallet.</p>
        {CHAIN_IDS.map((c) => (
          <Field key={c} label={`${CHAINS[c].name} address`} error={cold[c].trim() && !parseAddress(cold[c].trim(), c) ? `That is not a ${CHAINS[c].name} address.` : null}>
            <input className="input mono" autoCapitalize="none" spellCheck={false} placeholder={c === 'bsty' ? 'gb1p…' : 'bc1p…'} value={cold[c]} onChange={(e) => saveCold(c, e.target.value)} />
          </Field>
        ))}
      </section>

      <section className="card stack">
        <h2 className="h2">Servers</h2>
        <p className="small muted">The wallet reads public chain data from these and relays signed transactions through them. The Ordpool server also runs the market. They never see a key. Point them at your own to keep your addresses to yourself.</p>
        <Field label="GlobalBoost: Ordpool server"><input className="input mono" value={ep.ordpool} onChange={(e) => setEp({ ...ep, ordpool: e.target.value })} /></Field>
        <Field label="Bitcoin: Esplora API"><input className="input mono" value={ep.esplora} onChange={(e) => setEp({ ...ep, esplora: e.target.value })} /></Field>
        <Field label="Bitcoin Ordinals: ord server"><input className="input mono" value={ep.ord} onChange={(e) => setEp({ ...ep, ord: e.target.value })} /></Field>
        <div className="row wrap">
          <button className="btn primary grow" disabled={!epChanged || !Object.values(ep).every(validUrl)} onClick={() => (updateSettings({ endpoints: { ordpool: ep.ordpool.trim(), esplora: ep.esplora.trim(), ord: ep.ord.trim() } }), toast('Servers saved', 'success'))}>Save servers</button>
          <button className="btn" onClick={() => (setEp({ ...DEFAULT_ENDPOINTS }), updateSettings({ endpoints: { ...DEFAULT_ENDPOINTS } }))}><RotateCcw size={16} /> Defaults</button>
        </div>
        <Toggle label="Demo data" hint={isDemoBuild ? 'This is the preview build: it always uses demo data.' : 'Made-up balances and inscriptions, no network. For trying things out.'} checked={s.demo} onChange={(demo) => updateSettings({ demo })} disabled={isDemoBuild} />
      </section>

      <NetServers />

      <section className="card stack">
        <h2 className="h2">App</h2>
        {standalone ? (
          <p className="small muted">Installed. It opens like an app and works offline for everything except live balances.</p>
        ) : canInstall ? (
          <button className="btn primary block" onClick={() => void installPrompt.show()}><Download size={18} /> Install GlobalBoost Burner</button>
        ) : (
          <p className="small muted">{ios ? 'To install: tap Share, then "Add to Home Screen".' : 'To install: open the browser menu and choose "Install app" or "Add to Home screen".'}</p>
        )}
        {!persisted && <Banner kind="warn">The browser has not promised to keep this site's storage. Installing the app or adding a backup protects your burners from being cleared.</Banner>}
        <div className="row wrap small">
          <a href="https://globalboost.ai" target="_blank" rel="noopener">globalboost.ai</a>
          <a href="https://ordpool.globalboost.ai" target="_blank" rel="noopener">Ordpool GlobalBoost</a>
          <a href="https://github.com/NetworksManager/globalboost-burner-wallet" target="_blank" rel="noopener">Source code</a>
          <button className="linkbtn" onClick={() => go('/backup')}>Keys and backup</button>
        </div>
        <p className="tiny faint">GlobalBoost Burner 0.2.0. Open source, MIT. Keys are made, kept and used only in this browser.</p>
      </section>

      {pinOpen && <PinFlow onClose={() => setPinOpen(false)} />}
    </div>
  );
}

/** Servers for the networks beyond GlobalBoost and Bitcoin. All public and key-free; each can be your own. */
function NetServers() {
  const saved = useMulti((m) => m.endpoints);
  const contracts = useMulti((m) => m.contracts);
  const [draft, setDraft] = useState<Partial<Record<EndpointKey, string>>>({});
  const keys = Object.keys(NET_ENDPOINTS) as EndpointKey[];
  const value = (k: EndpointKey) => draft[k] ?? saved[k] ?? NET_ENDPOINTS[k];
  const changed = keys.some((k) => draft[k] !== undefined && draft[k] !== (saved[k] ?? NET_ENDPOINTS[k]));
  const valid = keys.every((k) => /^https:\/\/[^\s]+$/.test(value(k).trim()));
  return (
    <section className="card stack">
      <h2 className="h2">Servers for the other networks</h2>
      <p className="small muted">One public server per network, for balances and for relaying signed transactions. None of them gets a key. Each sees the address you ask about, so point any of them at a server of your own to keep that to yourself.</p>
      <details>
        <summary className="linkbtn">Show all {keys.length}</summary>
        <div className="stack" style={{ marginTop: 12 }}>
          {keys.map((k) => (
            <Field key={k} label={ENDPOINT_LABEL[k]}><input className="input mono" autoCapitalize="none" spellCheck={false} value={value(k)} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} /></Field>
          ))}
          {EVM_NET_IDS.filter((n) => contracts[n]).map((n) => (
            <Field key={n} label={`Swap lock contract on ${NETS[n].name}`}><input className="input mono" readOnly value={contracts[n]} /></Field>
          ))}
        </div>
      </details>
      <div className="row wrap">
        <button className="btn primary grow" disabled={!changed || !valid} onClick={() => (saveEndpoints(Object.fromEntries(keys.map((k) => [k, value(k).trim()]))), setDraft({}), toast('Servers saved', 'success'))}>Save servers</button>
        <button className="btn" onClick={() => (saveEndpoints({}), setDraft({}))}><RotateCcw size={16} /> Defaults</button>
      </div>
    </section>
  );
}
