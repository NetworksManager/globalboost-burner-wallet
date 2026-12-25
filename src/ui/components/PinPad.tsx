/** Round-key PIN pad with dot indicators. Also accepts digits from a keyboard. */
import { useCallback, useEffect, useState } from 'react';
import { Delete } from 'lucide-react';
import { haptic } from '../haptics';

export function PinPad({ title, subtitle, length = 6, onSubmit, footer }: { title: string; subtitle?: string; length?: number; onSubmit: (pin: string) => Promise<boolean | void> | boolean | void; footer?: React.ReactNode }) {
  const [pin, setPin] = useState('');
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = useCallback(
    async (value: string) => {
      setBusy(true);
      const ok = await onSubmit(value);
      setBusy(false);
      if (ok === false) {
        haptic('error');
        setShake(true);
        setTimeout(() => setShake(false), 400);
      }
      setPin('');
    },
    [onSubmit],
  );

  const press = useCallback(
    (d: string) => {
      if (busy) return;
      haptic('tap');
      setPin((p) => {
        if (d === 'del') return p.slice(0, -1);
        if (p.length >= length) return p;
        const next = p + d;
        if (next.length === length) void submit(next);
        return next;
      });
    },
    [busy, length, submit],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('del');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  return (
    <div className="center">
      <h2 className="h1">{title}</h2>
      {subtitle && <p className="muted" style={{ marginTop: 8 }}>{subtitle}</p>}
      <div className={`pin-dots ${shake ? 'shake' : ''}`} aria-label={`${pin.length} of ${length} digits entered`}>
        {Array.from({ length }, (_, i) => (
          <i key={i} className={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      <div className="pinpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" onClick={() => press(d)}>{d}</button>
        ))}
        <span />
        <button type="button" onClick={() => press('0')}>0</button>
        <button type="button" className="plain" onClick={() => press('del')} aria-label="Delete"><Delete size={26} /></button>
      </div>
      {footer && <div style={{ marginTop: 'var(--s-5)' }}>{footer}</div>}
    </div>
  );
}
