/** Hooks that turn stored state into what screens show. */
import { useMemo } from 'react';
import { computeHeat, type Heat } from '../core/heat';
import { addressesFor, hexToBytes, type KeyAddresses } from '../core/keys';
import { privacyStatus, type PrivacyStatus } from '../core/privacy';
import { CHAIN_IDS, type ChainId } from '../core/networks';
import { totalsOf, type Totals } from '../state/actions';
import { exposureOf, listedSwaps, useMulti } from '../state/multi';
import { activeAccount, chainData, isOnBoard, useStore, type Account, type ChainData } from '../state/store';

export function useAccount(): Account | null {
  return useStore(activeAccount);
}

export function useAddresses(chain: ChainId): KeyAddresses | null {
  const account = useAccount();
  return useMemo(() => (account ? addressesFor(hexToBytes(account.pub), chain) : null), [account, chain]);
}

export function useChain(chain: ChainId): ChainData {
  return useStore((s) => chainData(s, s.activeId, chain));
}

export function useTotals(chain: ChainId): Totals {
  const d = useChain(chain);
  const pending = useStore((s) => s.pending);
  const id = useStore((s) => s.activeId);
  return useMemo(() => totalsOf(d, pending, id ?? undefined, chain), [d, pending, id, chain]);
}

/** Heat of a burner from its on-chain history, its local actions and how far it is over the safe line. */
export function useHeat(accountId?: string): Heat {
  const activeId = useStore((s) => s.activeId);
  const id = accountId ?? activeId;
  const data = useStore((s) => (id ? s.data[id] : undefined));
  const events = useStore((s) => s.events);
  const safe = useStore((s) => s.settings.safeLine);
  // The other networks warm a burner the same way: every send and swap step, and any balance over its own safe line.
  const onMarket = useStore((s) => s.listings.filter((l) => isOnBoard(s, l, id)).length);
  const offers = onMarket + useMulti((s) => listedSwaps(s, id));
  const used = useMulti((s) => (id ? s.used[id] : undefined));
  const elsewhere = useMulti((s) => exposureOf(s, id));
  return useMemo(() => {
    const times: number[] = [...(used ?? [])];
    let exposure = elsewhere;
    for (const c of CHAIN_IDS) {
      const d = data?.[c];
      if (!d) continue;
      for (const h of d.history) times.push(h.time ?? Date.now() / 1000);
      const total = d.balances.reduce((n, b) => n + b.confirmed + b.pending, 0);
      exposure = Math.max(exposure, safe[c] > 0 ? total / safe[c] : 0);
    }
    for (const e of events) if (e.accountId === id && (e.kind === 'sent' || e.kind === 'ordinal-sent' || e.kind === 'session' || e.kind === 'note' || e.kind === 'listed')) times.push(e.time);
    return computeHeat({ eventTimes: times, exposure, offers });
  }, [data, events, safe, id, used, elsewhere, offers]);
}

/** Who can see what at this moment. */
export function usePrivacy(): PrivacyStatus {
  const s = useStore((x) => x);
  const swapOffers = useMulti((m) => listedSwaps(m));
  return useMemo(() => {
    const mine = s.held.filter((h) => h.role !== 'carried').length;
    return privacyStatus({
      localOnly: s.settings.localOnly, online: s.online && !s.pretendOffline, visible: s.nearby.on,
      met: new Set(Object.values(s.nearby.people).flatMap((p) => p.key ?? [])).size,
      held: mine, waiting: s.pending.filter((p) => p.accountId === s.activeId && !p.held).length,
      history: !!(s.activeId && (s.data[s.activeId]?.bsty?.history.length || s.data[s.activeId]?.btc?.history.length)),
      offers: s.listings.filter((l) => isOnBoard(s, l)).length + swapOffers,
      far: s.settings.nearby.far, demo: s.settings.demo,
    });
  }, [s.settings, s.online, s.pretendOffline, s.nearby, s.held, s.pending, s.listings, s.data, s.activeId, swapOffers]);
}
