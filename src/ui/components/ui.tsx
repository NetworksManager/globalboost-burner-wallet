/** Small building blocks shared by every screen. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, CircleAlert, Copy, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { CHAINS, type ChainId } from '../../core/networks';
import { formatCoin, glanceDecimals } from '../../core/format';
import { toast, useStore } from '../../state/store';
import { haptic } from '../haptics';
import { back } from '../router';

export async function copyText(value: string, what = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Older browsers and some embedded views: fall back to a hidden field.
    const el = document.createElement('textarea');
    el.value = value;
    el.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    el.remove();
  }
  haptic('tap');
  toast(what, 'success');
}

export async function shareOrCopy(data: { title?: string; text?: string; url?: string }, copied = 'Link copied'): Promise<void> {
  if (navigator.share) {
    try {
      await navigator.share(data);
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  await copyText(data.url ?? data.text ?? '', copied);
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <LoaderCircle size={size} className="spin" aria-hidden />;
}

export function PageHead({ title, right, onBack }: { title: string; right?: ReactNode; onBack?: () => void }) {
  return (
    <header className="page-head">
      <button className="iconbtn" onClick={onBack ?? (() => back())} aria-label="Back">
        <ArrowLeft size={22} />
      </button>
      <h1 className="h1 clip">{title}</h1>
      {right}
    </header>
  );
}

export function ChainChip({ chain }: { chain: ChainId }) {
  return <span className={`chip ${chain}`}>{CHAINS[chain].ticker}</span>;
}

/** An amount that turns into dots in privacy mode. */
export function Amount({ units, chain, sign, max, glance }: { units: number; chain?: ChainId; sign?: boolean; max?: number; glance?: boolean }) {
  const privacy = useStore((s) => s.settings.privacy);
  if (privacy) return <span className="hidden-val">••••</span>;
  return (
    <>
      {sign && units > 0 ? '+' : ''}
      {formatCoin(units, { max: glance ? glanceDecimals(units) : max })}
      {chain ? ` ${CHAINS[chain].ticker}` : ''}
    </>
  );
}

export function Banner({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'bad' | 'demo'; children: ReactNode }) {
  const Icon = kind === 'warn' ? TriangleAlert : kind === 'bad' ? CircleAlert : Info;
  return (
    <div className={`banner ${kind}`} role={kind === 'bad' ? 'alert' : undefined}>
      <Icon size={18} aria-hidden />
      <div className="grow">{children}</div>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => (haptic('tap'), onChange(v))}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} onClick={() => (haptic('tap'), onChange(!checked))} />;
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {error ? <span className="err">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export function CopyRow({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="addr-box"
      aria-label={`Copy ${label}`}
      onClick={() => {
        void copyText(value, `${label} copied`);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      <span>{value}</span>
      <span className="row tight small faint" style={{ justifyContent: 'center', marginTop: 6, fontFamily: 'var(--font-ui)' }}>
        {done ? <Check size={14} /> : <Copy size={14} />} {done ? 'Copied' : 'Tap to copy'}
      </span>
    </button>
  );
}

/** A bottom sheet on phones, a centered dialog on wider screens. */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref} style={wide ? { maxWidth: 680 } : undefined}>
        <div className="row between" style={{ marginBottom: 'var(--s-4)' }}>
          <h2 className="h2">{title}</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Where somebody is in a flow of a few steps. */
export function Steps({ at, names }: { at: number; names: string[] }) {
  return <ol className="steps" aria-label={`Step ${at + 1} of ${names.length}`}>{names.map((s, i) => <li key={s} data-done={i < at || undefined} aria-current={i === at ? 'step' : undefined}>{s}</li>)}</ol>;
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.kind === 'success' ? <Check size={16} /> : t.kind === 'error' ? <CircleAlert size={16} /> : <Info size={16} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Press and hold to confirm. Money moves only after a deliberate hold, with a
 * visible fill and a tap of feedback. A keyboard press confirms at once.
 */
export function HoldButton({ onConfirm, children, disabled, ms = 850 }: { onConfirm: () => void; children: ReactNode; disabled?: boolean; ms?: number }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (disabled) return;
    fired.current = false;
    setHolding(true);
    haptic('tap');
    timer.current = setTimeout(() => {
      fired.current = true;
      setHolding(false);
      haptic('heavy');
      onConfirm();
    }, ms);
  };
  useEffect(() => stop, []);
  return (
    <button
      type="button"
      className={`btn primary block hold ${holding ? 'holding' : ''}`}
      style={{ ['--hold-ms' as string]: `${ms}ms` }}
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => {
        // detail 0: activated from the keyboard or assistive technology.
        if (e.detail === 0 && !fired.current && !disabled) onConfirm();
      }}
    >
      <i className="progress" />
      <span>{children}</span>
    </button>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2 className="h2">{title}</h2>
      {children}
    </div>
  );
}
