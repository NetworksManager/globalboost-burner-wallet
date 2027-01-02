/** More: everything that is not an everyday action. */
import { ArrowLeftRight, ChevronRight, Command, Droplets, Flame, Gift, Globe, KeyRound, Layers, ListOrdered, Settings as Cog, Store, Timer } from 'lucide-react';
import { sessionActive } from '../../core/sessions';
import { useStore } from '../../state/store';
import { go } from '../router';

export function More({ onPalette }: { onPalette: () => void }) {
  const sessions = useStore((s) => s.sessions);
  const activeId = useStore((s) => s.activeId);
  const count = useStore((s) => s.accounts.length);
  const live = sessions.filter((s) => s.accountId === activeId && sessionActive(s)).length;
  const items: [string, string, typeof Flame, string, string?][] = [
    ['/assets', 'All networks', Globe, 'Litecoin, Dogecoin, Ethereum, Solana and the rest: one burner, an address on each'],
    ['/swap', 'Swap', ArrowLeftRight, 'BSTY for LTC, DOGE, BTC and more, with one other person and nobody in the middle'],
    ['/market', 'Market', Store, 'Buy and sell GlobalBoost Ordinals, wallet to wallet'],
    ['/activity', 'Activity', ListOrdered, 'Everything this burner did on GlobalBoost and Bitcoin'],
    ['/pools', 'Pools', Droplets, 'Fund one goal together, all or nothing'],
    ['/sessions', 'Session keys', Timer, 'Let a game or tip mode pay inside limits you set', live ? `${live} on` : undefined],
    ['/share', 'Share a burner', Gift, 'Hand someone a fresh wallet in one link'],
    ['/burners', 'Burners', Layers, 'Switch, rename or add', String(count)],
    ['/backup', 'Keys and backup', KeyRound, 'Show the key, save a backup, import'],
    ['/burn', 'Sweep and burn', Flame, 'Empty to a cold wallet and destroy the key'],
    ['/settings', 'Settings', Cog, 'PIN, safe to leave, cold wallets, servers'],
  ];
  return (
    <div className="stack">
      <h1 className="h1">More</h1>
      <div className="card flush list">
        {items.map(([path, title, Icon, hint, tag]) => (
          <button className="item" key={path} onClick={() => go(path)}>
            <span className="badge" style={path === '/burn' ? { color: 'var(--ember)', background: 'var(--ember-soft)' } : undefined}><Icon size={20} /></span>
            <span className="grow">
              <span style={{ fontWeight: 650 }}>{title}</span>
              <span className="small faint" style={{ display: 'block' }}>{hint}</span>
            </span>
            {tag && <span className="chip">{tag}</span>}
            <ChevronRight size={18} className="faint" />
          </button>
        ))}
      </div>
      <button className="btn block" onClick={onPalette}><Command size={17} /> Commands and shortcuts <span className="kbd">Ctrl K</span></button>
    </div>
  );
}
