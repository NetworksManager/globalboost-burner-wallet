/**
 * Heat: how "hot" a burner is. Every use leaves a trace on a public chain,
 * and a key that sits in a browser gets riskier the more it is used and the
 * more it holds. Heat turns that into one glanceable number so people know
 * when to rotate to a fresh burner.
 *
 * score = recency (0-45) + activity (0-35) + exposure (0-20)
 *
 * An open offer on the market is a sign with this burner's address on it, in
 * public, for as long as it hangs there. Such a burner is never cold.
 */
export type HeatLevel = 'cold' | 'warm' | 'hot' | 'blazing';

export interface Heat {
  /** 0 to 100. */
  score: number;
  level: HeatLevel;
  label: string;
  advice: string;
}

export interface HeatInput {
  /** Unix seconds of every transaction and local action of this burner. */
  eventTimes: number[];
  /** Balance divided by the "safe to leave" amount, highest of the chains. */
  exposure: number;
  /** Offers on the market that name this burner's address. */
  offers?: number;
  now?: number;
}

/** Least heat of a burner with an open offer: the bottom of "warm". */
const ON_SHOW = 22;

export function computeHeat({ eventTimes, exposure, offers = 0, now = Date.now() }: HeatInput): Heat {
  const t = now / 1000;
  const ages = eventTimes.map((e) => Math.max(0, t - e));
  const last = ages.length ? Math.min(...ages) : Infinity;
  // Recency: full marks right after use, halving every 3 hours.
  const recency = Number.isFinite(last) ? 45 * Math.pow(0.5, last / (3 * 3600)) : 0;
  // Activity: uses in the last day count fully, the last week a quarter.
  const day = ages.filter((a) => a < 86400).length;
  const week = ages.filter((a) => a >= 86400 && a < 7 * 86400).length;
  const activity = 35 * (1 - Math.exp(-(day + week / 4) / 6));
  // Exposure: holding more than the safe amount.
  const exp = 20 * Math.min(1, Math.max(0, exposure - 0.5) / 1.5);
  const score = Math.max(offers > 0 ? ON_SHOW : 0, Math.round(Math.min(100, recency + activity + exp)));
  const level: HeatLevel = score >= 75 ? 'blazing' : score >= 50 ? 'hot' : score >= 22 ? 'warm' : 'cold';
  const copy: Record<HeatLevel, [string, string]> = {
    cold: ['Cold', 'Quiet. Little recent activity links back to this burner.'],
    warm: ['Warm', 'In use. Fine for everyday tipping and trading.'],
    hot: ['Hot', 'Getting hot. Sweep recommended: move what you do not need to your own wallet.'],
    blazing: ['Blazing', 'Heavily used. Sweep it and start a fresh burner soon.'],
  };
  const advice = offers > 0 && level === 'warm' ? "Its address is on the market, next to your offer. Anybody can look up what else it does." : copy[level][1];
  return { score, level, label: copy[level][0], advice };
}
