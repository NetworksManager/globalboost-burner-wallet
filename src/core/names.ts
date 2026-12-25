/** Friendly names and colors for burners, so several can be told apart at a glance. */
import { sha256 } from '@noble/hashes/sha2.js';

const FIRST = ['Ember', 'Copper', 'Neon', 'Quiet', 'Solar', 'Static', 'Velvet', 'Chrome', 'Cobalt', 'Signal', 'Lucky', 'Midnight', 'Rapid', 'Amber', 'Arc', 'Brass', 'Carbon', 'Drift', 'Flint', 'Ghost', 'Iron', 'Jet', 'Kindle', 'Lumen'];
const SECOND = ['Falcon', 'Spark', 'Comet', 'Otter', 'Lantern', 'Rocket', 'Fox', 'Harbor', 'Piston', 'Raven', 'Summit', 'Tiger', 'Voyager', 'Wick', 'Anvil', 'Beacon', 'Cinder', 'Dynamo', 'Forge', 'Glider', 'Heron', 'Kite', 'Matchbox', 'Nova'];

/** A stable name from the public key: the same burner is called the same thing everywhere. */
export function burnerName(pub: Uint8Array): string {
  const h = sha256(pub);
  return `${FIRST[h[0] % FIRST.length]} ${SECOND[h[1] % SECOND.length]}`;
}

/** A stable hue (0-359) for the burner's coin. */
export function burnerHue(pub: Uint8Array): number {
  const h = sha256(pub);
  return ((h[2] << 8) | h[3]) % 360;
}

/** Two letters for the coin face. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'GB';
  return (parts[0][0] + (parts[1]?.[0] ?? parts[0][1] ?? '')).toUpperCase();
}
