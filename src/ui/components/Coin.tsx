/**
 * The burner's coin: a machined bezel around a brushed-steel face. The bezel
 * is the heat gauge. It fills and shifts from cold cyan to ember red as the
 * burner gets used, and a hot burner glows.
 */
import type { CSSProperties } from 'react';
import type { Heat } from '../../core/heat';
import { initials } from '../../core/names';

const TICKS = Array.from({ length: 48 }, (_, i) => i);
const R = 44;
const C = 2 * Math.PI * R;

export function heatColor(score: number): string {
  if (score >= 75) return 'var(--ember)';
  if (score >= 50) return 'var(--amber)';
  if (score >= 22) return 'var(--blue)';
  return 'var(--arc)';
}

export function Coin({ name, hue, heat, size = 96 }: { name: string; hue: number; heat?: Heat; size?: number }) {
  const score = heat?.score ?? 0;
  const style = { width: size, height: size, ['--hue' as string]: String(hue) } as CSSProperties;
  return (
    <div className="coin" data-level={heat?.level ?? 'cold'} style={style} role="img" aria-label={heat ? `${name}. Heat: ${heat.label}, ${score} of 100` : name}>
      <span className="glow" />
      <svg viewBox="0 0 100 100" aria-hidden>
        {TICKS.map((i) => (
          <line key={i} x1="50" y1="1.5" x2="50" y2={i % 4 === 0 ? 5.5 : 4} stroke="var(--line-strong)" strokeWidth={i % 4 === 0 ? 1.2 : 0.7} transform={`rotate(${(i * 360) / 48} 50 50)`} />
        ))}
        <circle cx="50" cy="50" r={R} fill="none" stroke="var(--surface-3)" strokeWidth="4.5" />
        {heat && (
          <circle
            cx="50"
            cy="50"
            r={R}
            fill="none"
            stroke={heatColor(score)}
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={`${(Math.max(score, 3) / 100) * C} ${C}`}
            transform="rotate(-90 50 50)"
            style={{ transition: 'stroke-dasharray 800ms cubic-bezier(.2,.8,.2,1), stroke 400ms' }}
          />
        )}
      </svg>
      <div className="face" style={{ fontSize: size * 0.25 }}>
        {initials(name)}
      </div>
    </div>
  );
}
