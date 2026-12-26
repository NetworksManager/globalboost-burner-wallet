/**
 * Animated QR code. The modules ignite outward from the centre when the code
 * appears, then a slow red sheen keeps crossing it. Both colours are dark on
 * a white plate, so scanners read it at every frame. Without a logo the code
 * is a plain, still one: someone's camera is usually on it before it settles.
 */
import { useMemo } from 'react';
import QRCode from 'qrcode';

const RINGS = 10;

interface Built {
  size: number;
  rings: string[];
  finders: [number, number][];
}

function build(value: string, logo: boolean): Built {
  // Without a logo in the way, less error correction makes a coarser code that scans from further off.
  const qr = QRCode.create(value, { errorCorrectionLevel: logo ? 'Q' : 'M' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const mid = (size - 1) / 2;
  const maxDist = Math.hypot(mid, mid);
  // Leave the centre clear for the logo (error correction covers it).
  const hole = logo ? size * 0.115 : -1;
  const finders: [number, number][] = [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ];
  const inFinder = (x: number, y: number) => finders.some(([fx, fy]) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7);
  const rings: string[] = Array.from({ length: RINGS }, () => '');
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!data[y * size + x] || (logo && inFinder(x, y))) continue;
      const d = Math.hypot(x - mid, y - mid);
      if (d < hole) continue;
      const ring = Math.min(RINGS - 1, Math.floor((d / maxDist) * RINGS));
      // A rounded dot, slightly smaller than its cell. Codes without a logo are the dense ones, read off
      // another person's screen by whatever scanner that phone has, so they are drawn the plain way.
      rings[ring] += logo ? `M${x + 0.08} ${y + 0.5}a.42 .42 0 1 0 .84 0a.42 .42 0 1 0 -.84 0` : `M${x} ${y}h1.02v1.02h-1.02z`;
    }
  }
  return { size, rings, finders };
}

export function QR({ value, logo = true }: { value: string; logo?: boolean }) {
  const { size, rings, finders } = useMemo(() => build(value, logo), [value, logo]);
  const still = !logo || (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const id = useMemo(() => 'q' + Math.random().toString(36).slice(2, 8), []);
  const dots = (fill: string, animated: boolean) =>
    rings.map((d, i) => <path key={i} d={d} fill={fill} className={animated && !still ? 'dot' : undefined} style={animated ? { animationDelay: `${i * 45}ms` } : undefined} />);
  return (
    <div className="qr" key={value}>
      <svg viewBox={`-1 -1 ${size + 2} ${size + 2}`} role="img" aria-label="QR code" shapeRendering="geometricPrecision">
        <defs>
          <linearGradient id={`${id}g`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset=".5" stopColor="#fff" stopOpacity="1" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <mask id={`${id}m`} maskUnits="userSpaceOnUse" x={-1} y={-1} width={size + 2} height={size + 2}>
            <rect x={-size} y={-size} width={size * 0.55} height={size * 3} fill={`url(#${id}g)`} transform={`rotate(20 ${size / 2} ${size / 2})`}>
              {!still && <animate attributeName="x" from={-size * 0.8} to={size * 1.5} dur="3.8s" repeatCount="indefinite" />}
            </rect>
          </mask>
        </defs>
        {dots('#0a1238', true)}
        {logo && <g mask={`url(#${id}m)`}>{dots('#d4001a', false)}</g>}
        {logo && finders.map(([x, y], i) => (
          <g key={i}>
            <rect x={x + 0.5} y={y + 0.5} width="6" height="6" rx="1.9" fill="none" stroke="#003180" strokeWidth="1" />
            <rect x={x + 2} y={y + 2} width="3" height="3" rx="1" fill="#d4001a" />
          </g>
        ))}
      </svg>
      {logo && <img className="logo" src="./brand/icon-128.png" alt="" />}
    </div>
  );
}
