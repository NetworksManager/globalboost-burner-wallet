/** Burners: several keys in one browser. Switch, rename, add. */
import { useState } from 'react';
import { Check, Pencil, Plus } from 'lucide-react';
import { formatCoin } from '../../core/format';
import { createBurner, renameBurner, switchBurner, totalsOf } from '../../state/actions';
import { useStore, type Account } from '../../state/store';
import { Coin } from '../components/Coin';
import { PageHead } from '../components/ui';
import { useHeat } from '../hooks';
import { go } from '../router';

function Row({ a, active }: { a: Account; active: boolean }) {
  const heat = useHeat(a.id);
  const data = useStore((s) => s.data[a.id]);
  const privacy = useStore((s) => s.settings.privacy);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(a.name);
  const bsty = totalsOf(data?.bsty).total;
  const btc = totalsOf(data?.btc).total;
  return (
    <div className="item" style={active ? { background: 'var(--surface-2)' } : undefined}>
      <button onClick={() => (switchBurner(a.id), go('/', true))} aria-label={`Switch to ${a.name}`}><Coin name={a.name} hue={a.hue} heat={heat} size={52} /></button>
      <div className="grow">
        {editing ? (
          <form onSubmit={(e) => (e.preventDefault(), renameBurner(a.id, name), setEditing(false))}>
            <input className="input" autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => (renameBurner(a.id, name), setEditing(false))} />
          </form>
        ) : (
          <button className="grow" style={{ textAlign: 'left', width: '100%' }} onClick={() => (switchBurner(a.id), go('/', true))}>
            <div style={{ fontWeight: 700 }} className="row tight">{a.name} {active && <Check size={16} className="ok" />}</div>
            <div className="small faint">{privacy ? '••••' : `${formatCoin(bsty, { max: 2 })} BSTY, ${formatCoin(btc)} BTC`}, {heat.label.toLowerCase()}</div>
          </button>
        )}
      </div>
      <button className="iconbtn" onClick={() => setEditing((v) => !v)} aria-label={`Rename ${a.name}`}><Pencil size={17} /></button>
    </div>
  );
}

export function Burners() {
  const accounts = useStore((s) => s.accounts);
  const activeId = useStore((s) => s.activeId);
  return (
    <div className="stack">
      <PageHead title="Burners" />
      <p className="muted">Each burner is its own key with its own addresses, balance and heat. Use a fresh one for each game, event or counterparty.</p>
      <div className="card flush list">{accounts.map((a) => <Row key={a.id} a={a} active={a.id === activeId} />)}</div>
      <button className="btn primary block" onClick={() => void createBurner().then(() => go('/', true))}><Plus size={18} /> New burner</button>
      <button className="btn block" onClick={() => go('/backup')}>Import a key</button>
    </div>
  );
}
