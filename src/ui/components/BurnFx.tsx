/**
 * The burn. The coin heats to white, then breaks into embers that rise and
 * cool to ash. Drawn on a canvas; with reduced motion it skips to the end.
 */
import { useEffect, useRef, useState } from 'react';
import { haptic } from '../haptics';

interface Ember {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  seed: number;
}

export function BurnFx({ name, children }: { name: string; children: React.ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still) return setDone(true);
    haptic('burn');
    const cv = canvas.current!;
    const ctx = cv.getContext('2d')!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const fit = () => {
      cv.width = cv.clientWidth * dpr;
      cv.height = cv.clientHeight * dpr;
    };
    fit();
    window.addEventListener('resize', fit);
    const embers: Ember[] = [];
    const start = performance.now();
    let raf = 0;
    let last = start;

    const frame = (now: number) => {
      const t = (now - start) / 1000;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const w = cv.width;
      const h = cv.height;
      const cx = w / 2;
      const cy = h * 0.42;
      const r = Math.min(w, h) * 0.16;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(5,6,15,0.3)';
      ctx.fillRect(0, 0, w, h);

      // 0 to 1.3s: the coin heats. 1.3s to 2.9s: it is eaten away from the bottom up.
      const heat = Math.min(1, t / 1.3);
      const eaten = Math.max(0, Math.min(1, (t - 1.3) / 1.6));
      if (eaten < 1) {
        const hot = (a: number, b: number) => Math.round(a + (b - a) * heat);
        // Glow first, unclipped, so it stays round while the coin is eaten away.
        const glow = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, r * 2.6);
        // Drawn faintly each frame: the trail effect builds it up into a soft halo.
        glow.addColorStop(0, `rgba(255,90,60,${0.16 * heat * (1 - eaten)})`);
        glow.addColorStop(1, 'rgba(255,90,60,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 2.6, 0, Math.PI * 2);
        ctx.fill();
        // The coin itself, clipped to the part that has not burned yet.
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx - r * 1.3, cy - r * 1.3, r * 2.6, r * 2.6 * (1 - eaten));
        ctx.clip();
        const g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
        g.addColorStop(0, `rgb(${hot(210, 255)},${hot(215, 250)},${hot(235, 220)})`);
        g.addColorStop(0.6, `rgb(${hot(120, 255)},${hot(130, 150)},${hot(170, 60)})`);
        g.addColorStop(1, `rgb(${hot(50, 224)},${hot(58, 4)},${hot(110, 28)})`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = r * 0.09;
        ctx.strokeStyle = `rgba(255,${hot(255, 190)},${hot(255, 120)},${0.35 + heat * 0.5})`;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.16, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      // Embers spawn along the burning edge.
      if (t > 0.9 && eaten < 1) {
        const edgeY = cy - r * 1.3 + r * 2.6 * (1 - eaten);
        for (let i = 0; i < 12; i++) {
          const a = Math.random();
          embers.push({ x: cx + (a - 0.5) * r * 2.3, y: edgeY + (Math.random() - 0.5) * r * 0.2, vx: (Math.random() - 0.5) * 60 * dpr, vy: -(60 + Math.random() * 190) * dpr, life: 0, max: 0.9 + Math.random() * 1.6, size: (1 + Math.random() * 2.6) * dpr, seed: Math.random() * 10 });
        }
      }
      ctx.globalCompositeOperation = 'lighter';
      for (let i = embers.length - 1; i >= 0; i--) {
        const e = embers[i];
        e.life += dt;
        if (e.life > e.max) {
          embers.splice(i, 1);
          continue;
        }
        e.vx += Math.sin(t * 3 + e.seed) * 40 * dpr * dt;
        e.vy *= 1 - 0.6 * dt;
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        const k = e.life / e.max;
        // White-hot, to amber, to ember red, to grey ash.
        const col = k < 0.12 ? '255,245,220' : k < 0.45 ? '255,181,71' : k < 0.8 ? '255,51,72' : '120,120,140';
        ctx.fillStyle = `rgba(${col},${(1 - k) * 0.9})`;
        ctx.beginPath();
        ctx.arc(e.x, e.y, e.size * (1 - k * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      if (t > 3.1 && embers.length < 40) setDone(true);
      if (t < 5.4) raf = requestAnimationFrame(frame);
      else {
        // Leave a clean, dark stage behind the closing words.
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#05060f';
        ctx.fillRect(0, 0, w, h);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', fit);
    };
  }, []);

  return (
    <div className="burn-stage" role="status" aria-label={`${name} is burning`}>
      <canvas ref={canvas} />
      {done && <div className="after">{children}</div>}
    </div>
  );
}
