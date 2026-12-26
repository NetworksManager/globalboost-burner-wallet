/**
 * The field: you at the hearth, everybody within reach on arcs around you.
 *
 * Tap someone to talk. Press and hold them to pour: energy runs from your coin
 * to theirs for as long as you hold, and the amount climbs with it. Let go to
 * give, slide away to call it off. Nearer arcs are fewer hops away. A coin
 * glows with how busy its owner has been, if they chose to show it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as Press } from 'react';
import { Smartphone } from 'lucide-react';
import type { Heat } from '../../core/heat';
import { formatCoin } from '../../core/format';
import { greet, onSpark } from '../../state/nearby';
import { useStore, type Account, type Person } from '../../state/store';
import { haptic } from '../haptics';
import { Coin } from './Coin';

const COIN = 100_000_000;
/** What a pour climbs through, in whole coins. */
const LADDER = [1, 2, 3, 5, 8, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000];
/** A shorter press is a tap. */
const HOLD_MS = 230;
/** Sliding this far away cancels. */
const SLIP = 84;

const HEATS: Heat[] = [
  { score: 6, level: 'cold', label: 'quiet', advice: '' },
  { score: 34, level: 'warm', label: 'warm', advice: '' },
  { score: 62, level: 'hot', label: 'busy', advice: '' },
  { score: 88, level: 'blazing', label: 'on fire', advice: '' },
];

interface Spot {
  p: Person;
  x: number;
  y: number;
}
interface Box {
  w: number;
  h: number;
}
const hearth = (b: Box) => ({ x: b.w / 2, y: b.h - 62 });

/** Radii of the three arcs. */
function arcs(b: Box): number[] {
  const top = hearth(b).y - 50;
  return [top * 0.42, top * 0.71, top];
}

/** Puts people on arcs by distance, spread so that nobody covers anybody. Who does not fit is counted. */
function place(people: Person[], b: Box): { spots: Spot[]; more: number } {
  const c = hearth(b);
  const radii = arcs(b);
  const rings: Person[][] = [[], [], []];
  const room = radii.map((r) => Math.max(1, Math.floor(((Math.PI - 2 * Math.acos(Math.min(0.96, (b.w / 2 - 48) / r))) * r) / 84) + 1));
  let more = 0;
  // Stable order, so people do not swap places when someone joins.
  const order = [...people].sort((a, z) => a.hops - z.hops || Number(z.burner) - Number(a.burner) || (a.id < z.id ? -1 : 1));
  for (const p of order) {
    let ring = Math.min(2, Math.max(0, p.hops - 1));
    while (ring < 2 && rings[ring].length >= room[ring]) ring++;
    if (rings[ring].length >= room[ring]) {
      const free = rings.findIndex((r, i) => r.length < room[i]);
      if (free < 0) {
        more++;
        continue;
      }
      ring = free;
    }
    rings[ring].push(p);
  }
  const spots = rings.flatMap((ring, i) => {
    const r = radii[i];
    const edge = Math.acos(Math.min(0.96, (b.w / 2 - 48) / r));
    const list = [...ring].sort((a, z) => (a.id < z.id ? -1 : 1));
    return list.map((p, n): Spot => {
      const lean = list.length === 1 ? [0.16, -0.2, 0.12][i] : 0;
      const a = edge + ((n + 0.5) / list.length) * (Math.PI - 2 * edge) + lean;
      return { p, x: c.x - Math.cos(a) * r, y: c.y - Math.sin(a) * r };
    });
  });
  return { spots, more };
}

interface Mote {
  t: number;
  life: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  size: number;
  hot: number;
}

export interface FieldProps {
  account: Account;
  heat: Heat;
  people: Person[];
  /** Most that can be poured, in units. */
  limit: number;
  /** Mean warmth of the room, 0 to 3. */
  warmth: number;
  /** Null while there is nothing to pour with. */
  onPour: (p: Person, amount: number) => void;
  onOpen: (p: Person) => void;
  /** Nobody can be here yet: take less space. */
  empty?: boolean;
}

export function Field({ account, heat, people, limit, warmth, onPour, onOpen, empty }: FieldProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Box>({ w: 360, h: 430 });
  const exchanges = useStore((s) => s.exchanges);
  const met = useMemo(() => new Set(exchanges.map((x) => x.peer)), [exchanges]);
  const { spots, more } = useMemo(() => place(people, size), [people, size]);
  const at = useRef(spots);
  at.current = spots;

  useLayoutEffect(() => {
    const el = box.current!;
    const fit = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ---- the pour ---- */

  const steps = useMemo(() => LADDER.map((n) => n * COIN).filter((n) => n <= limit), [limit]);
  const [pour, setPour] = useState<{ id: string; step: number; off: boolean } | null>(null);
  const press = useRef<{ p: Person; x: number; y: number; timer: ReturnType<typeof setTimeout>; step: number; off: boolean; pouring: boolean } | null>(null);

  const climb = () => {
    const g = press.current;
    if (!g) return;
    if (!g.pouring) {
      g.pouring = true;
      g.step = 0;
    } else if (g.step < steps.length - 1 && !g.off) g.step++;
    haptic('tap');
    setPour({ id: g.p.id, step: g.step, off: g.off });
    // Slow at first, so small gifts are easy to hit, then quicker.
    g.timer = setTimeout(climb, Math.max(210, 420 - g.step * 22));
  };

  const down = (e: Press<HTMLButtonElement>, p: Person) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (press.current) clearTimeout(press.current.timer);
    // Not met yet: say hello now, so the wallet behind the name is known by the time they let go.
    if (p.burner && !p.key) greet(p.id);
    const canPour = p.burner && p.open && steps.length > 0;
    press.current = { p, x: e.clientX, y: e.clientY, step: 0, off: false, pouring: false, timer: canPour ? setTimeout(climb, HOLD_MS) : setTimeout(() => undefined, 0) };
  };
  const move = (e: Press) => {
    const g = press.current;
    if (!g) return;
    const off = Math.hypot(e.clientX - g.x, e.clientY - g.y) > SLIP;
    if (off === g.off) return;
    g.off = off;
    if (g.pouring) (haptic(off ? 'error' : 'tap'), setPour({ id: g.p.id, step: g.step, off }));
  };
  const finish = (give: boolean) => {
    const g = press.current;
    press.current = null;
    setPour(null);
    if (!g) return;
    clearTimeout(g.timer);
    if (g.pouring) {
      if (give && !g.off) (haptic('heavy'), onPour(g.p, steps[g.step]));
    } else if (give && !g.off) onOpen(g.p);
  };
  useEffect(() => () => void (press.current && clearTimeout(press.current.timer)), []);

  /* ---- motes: energy in flight ---- */

  const flow = useRef<{ motes: Mote[]; from: string | null; rate: number; raf: number; last: number; debt: number }>({ motes: [], from: null, rate: 0, raf: 0, last: 0, debt: 0 });
  const wake = useRef<() => void>(() => undefined);

  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext('2d')!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = size.w * dpr;
    cv.height = size.h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const home = hearth(size);
    const f = flow.current;

    const launch = (to: Spot, inward: boolean, spread = 1) => {
      const [a, b] = inward ? [to, home] : [home, to];
      const bend = (Math.random() - 0.5) * 90 * spread;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      f.motes.push({ t: 0, life: 0.55 + Math.random() * 0.35, ax: a.x + (Math.random() - 0.5) * 22, ay: a.y + (Math.random() - 0.5) * 22, bx: b.x, by: b.y, cx: (a.x + b.x) / 2 - (dy / len) * bend, cy: (a.y + b.y) / 2 + (dx / len) * bend, size: 1.4 + Math.random() * 2.6, hot: Math.random() });
    };
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - f.last) / 1000);
      f.last = now;
      const target = f.from ? at.current.find((s) => s.p.id === f.from) : null;
      if (target) {
        f.debt += f.rate * dt;
        for (; f.debt >= 1; f.debt--) launch(target, false);
      }
      ctx.clearRect(0, 0, size.w, size.h);
      const dark = document.documentElement.dataset.theme !== 'light';
      ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
      f.motes = f.motes.filter((m) => (m.t += dt / m.life) < 1);
      for (const m of f.motes) {
        const t = m.t * m.t * (3 - 2 * m.t);
        const u = 1 - t;
        const x = u * u * m.ax + 2 * u * t * m.cx + t * t * m.bx;
        const y = u * u * m.ay + 2 * u * t * m.cy + t * t * m.by;
        const fade = Math.min(1, m.t * 6) * Math.min(1, (1 - m.t) * 5);
        const r = m.size * (1 + (1 - m.t) * 0.5);
        // Ember at the edge, amber within, near white at the heart.
        ctx.fillStyle = `rgba(255,${Math.round(60 + m.hot * 60)},${Math.round(60 - m.hot * 20)},${0.2 * fade})`;
        ctx.beginPath();
        ctx.arc(x, y, r * 2.6, 0, 7);
        ctx.fill();
        ctx.fillStyle = dark ? `rgba(255,${Math.round(170 + m.hot * 60)},${Math.round(120 + m.hot * 90)},${0.95 * fade})` : `rgba(212,${Math.round(m.hot * 70)},26,${0.9 * fade})`;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.85, 0, 7);
        ctx.fill();
      }
      f.raf = f.motes.length || f.from ? requestAnimationFrame(frame) : 0;
      if (!f.raf) ctx.clearRect(0, 0, size.w, size.h);
    };
    wake.current = () => {
      if (still || f.raf) return;
      f.last = performance.now();
      f.raf = requestAnimationFrame(frame);
    };
    const off = onSpark((s) => {
      const spot = at.current.find((x) => x.p.key === s.key);
      if (!spot || still) return;
      for (let i = 0; i < Math.min(46, 16 + s.amount / COIN); i++) setTimeout(() => (launch(spot, s.direction === 'in', 1.6), wake.current()), i * 14);
    });
    return () => {
      off();
      cancelAnimationFrame(f.raf);
      f.raf = 0;
    };
  }, [size]);

  useEffect(() => {
    const f = flow.current;
    f.from = pour && !pour.off ? pour.id : null;
    f.rate = pour ? 26 + pour.step * 9 : 0;
    if (f.from) wake.current();
  }, [pour]);

  const target = pour && spots.find((s) => s.p.id === pour.id);
  const home = hearth(size);

  return (
    <div className="room" ref={box} data-empty={empty || undefined} style={{ ['--room' as string]: String(0.1 + warmth * 0.22) } as CSSProperties} data-pouring={!!pour || undefined}>
      <svg className="arcs" viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden>
        {arcs(size).map((r, i) => (
          <circle key={i} cx={home.x} cy={home.y} r={r} />
        ))}
        {spots.map((s) => (
          <line key={s.p.id} className={s.p.session ? 'live' : undefined} x1={home.x} y1={home.y} x2={s.x} y2={s.y} />
        ))}
      </svg>
      <canvas ref={canvas} aria-hidden />
      <div className="self" style={{ left: home.x, top: home.y }}>
        <Coin name={account.name} hue={account.hue} heat={heat} size={74} />
      </div>
      {spots.map(({ p, x, y }) => {
        const poured = pour?.id === p.id && !pour.off ? (pour.step + 1) / Math.max(6, Math.min(steps.length, 14)) : 0;
        return (
          <button
            key={p.id}
            className={`person ${p.burner ? '' : 'phone'} ${p.key && met.has(p.key) ? 'known' : ''} ${p.burner && !p.open ? 'closed' : ''}`}
            data-target={pour?.id === p.id || undefined}
            style={{ left: x, top: y, ['--fill' as string]: String(Math.min(1, poured)) } as CSSProperties}
            aria-label={p.burner ? `${p.name}, ${HEATS[p.warmth].label}${p.open ? '' : ', not taking anything right now'}. Open, or press and hold to give` : `${p.name}, on Bitchat. Open`}
            onPointerDown={(e) => down(e, p)}
            onPointerMove={move}
            onPointerUp={() => finish(true)}
            onPointerCancel={() => finish(false)}
            onContextMenu={(e) => e.preventDefault()}
            onClick={(e) => e.detail === 0 && onOpen(p)}
          >
            {p.burner ? (
              <span className="holder"><Coin name={p.name} hue={p.hue} heat={HEATS[p.warmth]} size={60} /></span>
            ) : (
              <span className="handset"><Smartphone size={20} /></span>
            )}
            <span className="who">{p.name}</span>
          </button>
        );
      })}
      {more > 0 && <span className="chip more-people">{more} more</span>}
      {target && pour && (
        <div className="readout" data-off={pour.off || undefined} data-top={target.y > size.h * 0.3 || undefined} role="status">
          <div className="sum"><span className="num">{formatCoin(steps[pour.step])}</span><span className="unit">BSTY</span></div>
          <div className="to">{pour.off ? 'Let go to cancel' : `to ${target.p.name}`}</div>
          <div className="hint">{pour.off ? 'Slide back to keep going' : 'Let go to give, slide away to cancel'}</div>
        </div>
      )}
    </div>
  );
}

/** One word for how the room feels. */
export function roomWord(warmth: number): string {
  return warmth < 0.5 ? 'Quiet' : warmth < 1.4 ? 'Warm' : warmth < 2.2 ? 'Busy' : 'Glowing';
}
