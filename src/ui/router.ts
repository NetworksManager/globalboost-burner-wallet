/** A tiny hash router. Hash routes work from any folder and never reach a server. */
import { useSyncExternalStore } from 'react';

export interface Route {
  /** "/send" */
  path: string;
  /** ["ordinals", "bsty", "<id>"] */
  parts: string[];
  query: URLSearchParams;
}

function parse(hash: string): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  const clean = path.startsWith('/') ? path : '/' + path;
  return { path: clean, parts: clean.split('/').filter(Boolean), query: new URLSearchParams(qs) };
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
/** How many in-app steps deep we are, so "back" never leaves the app by accident. */
let index = 0;

/**
 * Inside a frame (the hosted preview) the address bar is not ours to change,
 * so routes are kept in memory there instead of in the URL.
 */
const inMemory = typeof window !== 'undefined' && window.top !== window.self;
const stack: string[] = ['#/'];

if (typeof window !== 'undefined' && !inMemory) {
  index = (history.state as { i?: number } | null)?.i ?? 0;
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', (e) => {
    index = (e.state as { i?: number } | null)?.i ?? 0;
    notify();
  });
}

let cached = { hash: '\u0000', route: parse('') };
function snapshot(): Route {
  const h = inMemory ? stack[stack.length - 1] : typeof location === 'undefined' ? '' : location.hash;
  if (h !== cached.hash) cached = { hash: h, route: parse(h) };
  return cached.route;
}

export function useRoute(): Route {
  return useSyncExternalStore((cb) => (listeners.add(cb), () => listeners.delete(cb)), snapshot);
}

export function go(path: string, replace = false): void {
  if (inMemory) {
    if (replace) stack[stack.length - 1] = '#' + path;
    else stack.push('#' + path);
    if (stack.length > 50) stack.splice(0, stack.length - 50);
  } else if (replace) history.replaceState({ i: index }, '', '#' + path);
  else history.pushState({ i: ++index }, '', '#' + path);
  notify();
  window.scrollTo(0, 0);
}

/** Goes back when there is an in-app page to go back to, otherwise to `fallback`. */
export function back(fallback = '/'): void {
  if (inMemory) {
    if (stack.length > 1) {
      stack.pop();
      notify();
    } else go(fallback, true);
  } else if (index > 0) history.back();
  else go(fallback, true);
}
