import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Every file under public/ (icons, manifest, SDK), as paths relative to the site root. */
function publicFiles(dir = 'public', root = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? publicFiles(full, root) : [relative(root, full).split('\\').join('/')];
  });
}

/**
 * Writes sw.js next to the build with the exact list of built files, so the
 * app shell works offline after the first visit (PWA). No third-party PWA
 * tooling: the worker is ~40 lines and lives in this file where it can be read.
 */
function serviceWorker(): Plugin {
  return {
    name: 'burner-service-worker',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = [...Object.keys(bundle).filter((f) => !f.endsWith('.map')), ...publicFiles().filter((f) => f !== 'manifest.webmanifest')];
      const version = createHash('sha256').update(files.join('|')).digest('hex').slice(0, 12);
      const source = `// GlobalBoost Burner service worker (generated at build time).
const CACHE = 'gb-burner-${version}';
const SHELL = ${JSON.stringify(['./', './index.html', './manifest.webmanifest', ...files.map((f) => './' + f)])};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('gb-burner-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
// App shell: cache first. Everything on other origins (chain data, inscription
// content) is never cached here: balances must always come from the network.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).catch(() => caches.match('./index.html'))),
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig(({ mode }) => ({
  // Relative base: the build works from any folder (GitHub Pages project site,
  // a sub-directory on shared hosting, or the root of burner.globalboost.ai).
  base: './',
  plugins: [react(), serviceWorker()],
  define: {
    __DEMO_BUILD__: JSON.stringify(mode === 'demo'),
  },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
}));
