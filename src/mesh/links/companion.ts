/**
 * Companion link: a native app that hosts this wallet in a web view can lend it
 * a full Bluetooth radio, one that advertises, scans in the background and
 * relays for others.
 *
 * The app injects one object before the page loads, or later followed by a
 * `globalboost-mesh` event on window:
 *
 *   window.GlobalBoostMesh = {
 *     version: 1,
 *     maxFrame: 512,                    // optional, largest frame it takes
 *     send(base64) {},                  // page to radio: one Bitchat packet
 *     onframe: null,                    // set by the page: radio to page
 *     onclose: null,                    // set by the page: radio went away
 *   }
 *
 * Frames are Bitchat packets, exactly as they go over the air. The companion
 * needs no keys and sees only what any relay sees, so it can be built from
 * Bitchat's own Bluetooth layer without touching the wallet.
 */
import { b64 } from '../../core/crypto';
import type { MeshLink } from '../link';

interface Bridge {
  version: number;
  maxFrame?: number;
  send(base64: string): void;
  onframe: ((base64: string) => void) | null;
  onclose: (() => void) | null;
}

const bridge = (): Bridge | null => {
  const b = typeof window === 'undefined' ? null : (window as unknown as { GlobalBoostMesh?: Bridge }).GlobalBoostMesh;
  return b && b.version === 1 && typeof b.send === 'function' ? b : null;
};

export const hasCompanion = (): boolean => bridge() !== null;

export function companionLink(): MeshLink | null {
  const b = bridge();
  if (!b) return null;
  const link: MeshLink = {
    id: 'companion',
    kind: 'companion',
    maxFrame: Math.max(182, Math.min(b.maxFrame ?? 512, 16_000)),
    onFrame: null,
    onClose: null,
    send: async (f) => b.send(b64.enc(f)),
    close: () => {
      b.onframe = null;
      b.onclose = null;
    },
  };
  b.onframe = (s) => {
    try {
      link.onFrame?.(b64.dec(s));
    } catch {
      /* not base64: ignore */
    }
  };
  b.onclose = () => link.onClose?.();
  return link;
}
