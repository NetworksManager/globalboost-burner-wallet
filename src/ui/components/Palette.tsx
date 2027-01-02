/** Command palette: every action and every burner, a few keystrokes away. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Eye, Flame, Gem, Gift, HandCoins, ImagePlus, KeyRound, Layers, ListOrdered, Lock, Megaphone, Moon, Droplets, Plus, Radio, RefreshCw, Settings, ShieldCheck, Store, Timer, UsersRound, type LucideIcon } from 'lucide-react';
import { createBurner, lock, refresh, switchBurner, updateSettings } from '../../state/actions';
import { setLocalMode } from '../../state/energy';
import { getState, useStore } from '../../state/store';
import { go } from '../router';

interface Cmd {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  keys?: string;
  run: () => void;
}

export const SHORTCUTS: [string, string][] = [
  ['Ctrl K or /', 'Commands'],
  ['S', 'Send'],
  ['R', 'Receive'],
  ['T', 'Tip'],
  ['F', 'Add funds'],
  ['O', 'Ordinals'],
  ['C', 'Create an inscription'],
  ['M', 'Market'],
  ['A', 'Activity'],
  ['N', 'People'],
  ['W', 'Nearby'],
  ['B', 'Burners'],
  ['P', 'Privacy mode'],
  ['L', 'Lock'],
  ['1 to 9', 'Switch burner'],
  ['Esc', 'Close'],
];

export function Palette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const accounts = useStore((s) => s.accounts);
  const hasPin = useStore((s) => s.hasPin);
  const input = useRef<HTMLInputElement>(null);

  const all = useMemo<Cmd[]>(() => {
    const nav = (path: string) => () => go(path);
    const cmds: Cmd[] = [
      { id: 'send', label: 'Send', icon: ArrowUpRight, keys: 'S', run: nav('/send') },
      { id: 'receive', label: 'Receive', hint: 'Show address and QR', icon: ArrowDownLeft, keys: 'R', run: nav('/receive') },
      { id: 'tip', label: 'Tip BSTY', icon: HandCoins, keys: 'T', run: nav('/tip') },
      { id: 'fund', label: 'Add funds', hint: 'From your main wallet', icon: Plus, keys: 'F', run: nav('/fund') },
      { id: 'gb', label: 'GlobalBoost Ordinals', icon: Gem, keys: 'O', run: nav('/ordinals') },
      { id: 'mint', label: 'Create an inscription', hint: 'Mint a picture or a few words', icon: ImagePlus, keys: 'C', run: nav('/mint') },
      { id: 'market', label: 'Market', hint: 'Buy and sell GlobalBoost Ordinals', icon: Store, keys: 'M', run: nav('/market') },
      { id: 'swap', label: 'Swap', hint: 'BSTY for LTC, DOGE, BTC and more', icon: ArrowLeftRight, run: nav('/swap') },
      { id: 'board', label: 'Swap board', hint: 'Offers of other people', icon: Megaphone, run: nav('/swap/board') },
      { id: 'btcord', label: 'Bitcoin Ordinals', icon: Gem, run: nav('/ordinals?c=btc') },
      { id: 'activity', label: 'Activity', icon: ListOrdered, keys: 'A', run: nav('/activity') },
      { id: 'nearby', label: 'Nearby', hint: 'Who is around', icon: Radio, keys: 'W', run: nav('/nearby') },
      { id: 'notes', label: 'People', hint: 'Sealed notes, gives and asks', icon: UsersRound, keys: 'N', run: nav('/notes') },
      { id: 'pools', label: 'Pools', hint: 'Fund something together', icon: Droplets, run: nav('/pools') },
      { id: 'sessions', label: 'Session keys', icon: Timer, run: nav('/sessions') },
      { id: 'share', label: 'Share a burner', icon: Gift, run: nav('/share') },
      { id: 'new', label: 'New burner', icon: Plus, run: () => void createBurner().then(() => go('/')) },
      { id: 'burners', label: 'Burners', icon: Layers, keys: 'B', run: nav('/burners') },
      { id: 'backup', label: 'Keys and backup', hint: 'Export private key or WIF', icon: KeyRound, run: nav('/backup') },
      { id: 'burn', label: 'Sweep and burn', icon: Flame, run: nav('/burn') },
      ...(getState().settings.localOnly ? [] : [{ id: 'local', label: 'Local mode', hint: 'Cut every connection to servers', icon: ShieldCheck, run: () => setLocalMode(true) }]),
      { id: 'privacy', label: 'Toggle privacy mode', icon: Eye, keys: 'P', run: () => updateSettings({ privacy: !getState().settings.privacy }) },
      { id: 'theme', label: 'Switch dark or light theme', icon: Moon, run: () => updateSettings({ theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' }) },
      { id: 'refresh', label: 'Refresh balances', icon: RefreshCw, run: () => void refresh(undefined, undefined, { force: true }) },
      { id: 'settings', label: 'Settings', icon: Settings, run: nav('/settings') },
    ];
    if (hasPin) cmds.push({ id: 'lock', label: 'Lock now', icon: Lock, keys: 'L', run: lock });
    accounts.forEach((a, i) => cmds.push({ id: 'sw' + a.id, label: `Switch to ${a.name}`, icon: Layers, keys: i < 9 ? String(i + 1) : undefined, run: () => (switchBurner(a.id), go('/')) }));
    return cmds;
  }, [accounts, hasPin]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? all.filter((c) => (c.label + ' ' + (c.hint ?? '')).toLowerCase().includes(t)) : all;
  }, [q, all]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => input.current?.focus(), []);

  const run = (c?: Cmd) => {
    if (!c) return;
    onClose();
    c.run();
  };

  return (
    <div className="scrim top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label="Commands">
        <input
          ref={input}
          placeholder="Type a command"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(list.length - 1, s + 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(0, s - 1)));
            else if (e.key === 'Enter') run(list[sel]);
            else if (e.key === 'Escape') onClose();
          }}
          aria-label="Command"
        />
        <div className="results" role="listbox">
          {list.map((c, i) => (
            <button key={c.id} className="cmd" role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => run(c)}>
              <c.icon size={18} />
              <span className="grow">
                {c.label}
                {c.hint && <span className="faint small"> {c.hint}</span>}
              </span>
              {c.keys && <span className="kbd">{c.keys}</span>}
            </button>
          ))}
          {list.length === 0 && <div className="empty small">No command matches.</div>}
        </div>
      </div>
    </div>
  );
}
