/**
 * Keeps the wallet fresh without a server of its own: polls while the page is
 * visible, refreshes on focus and when the network returns, listens to
 * Ordpool GlobalBoost's WebSocket for new blocks, and locks a PIN-protected
 * wallet after a period without input.
 */
import { gatedSocket } from '../chain/gate';
import { lock, refresh } from './actions';
import { getState, setState, subscribe } from './store';

const POLL_MS = 30_000;
let started = false;
let lastInput = Date.now();
let socket: WebSocket | null = null;
let socketUrl = '';
let retry = 0;

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

function connectBlocks(): void {
  const s = getState();
  if (s.settings.demo || s.settings.localOnly || !visible() || s.phase !== 'ready') return;
  const url = s.settings.endpoints.ordpool.replace(/^http/, 'ws').replace(/\/+$/, '') + '/api/v1/ws';
  if (socket && socketUrl === url && socket.readyState <= 1) return;
  try {
    socket?.close();
    socketUrl = url;
    const ws = gatedSocket(url);
    socket = ws;
    let first = true;
    ws.onopen = () => {
      retry = 0;
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string };
        // The server sends the latest blocks once on connect; only later ones are news.
        if (msg.type === 'blocks') {
          if (first) first = false;
          else void refresh(undefined, ['bsty']);
        }
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      retry = Math.min(retry + 1, 6);
      setTimeout(connectBlocks, 2000 * 2 ** retry);
    };
    ws.onerror = () => ws.close();
  } catch {
    /* WebSocket blocked: polling still works */
  }
}

export function startSync(): void {
  if (started) return;
  started = true;
  const tick = () => {
    if (visible() && getState().phase === 'ready' && navigator.onLine) void refresh();
  };
  setInterval(tick, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (visible()) {
      tick();
      connectBlocks();
    }
  });
  window.addEventListener('online', () => {
    setState({ online: true });
    tick();
  });
  window.addEventListener('offline', () => setState({ online: false }));
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, () => (lastInput = Date.now()), { passive: true });
  // Auto-lock.
  setInterval(() => {
    const s = getState();
    if (s.phase === 'ready' && s.hasPin && s.settings.autoLockMin > 0 && Date.now() - lastInput > s.settings.autoLockMin * 60_000) lock();
  }, 10_000);
  // Local mode hangs up on the block feed at once, and picks it up again after.
  let local = getState().settings.localOnly;
  subscribe(() => {
    const now = getState().settings.localOnly;
    if (now === local) return;
    local = now;
    if (local) socket?.close();
    else connectBlocks();
  });
  tick();
  connectBlocks();
}
