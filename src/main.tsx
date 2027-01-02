import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import './ui/install';
import { App } from './App';
import { boot } from './state/actions';
import { startConnect } from './state/connect';
import { DEMO_BUILD, setState, toast } from './state/store';
import { startEnergy } from './state/energy';
import { startMarket } from './state/market';
import { startMint } from './state/mint';
import { startOffers } from './state/offers';
import { startSwaps } from './state/swaps';
import { startSync } from './state/sync';

/**
 * The wallet only works on a secure origin: without HTTPS the browser withholds WebCrypto (key storage and signing),
 * the camera and the service worker. A custom domain can also be reached over plain http, so that visit is sent to
 * https before anything starts. Local development hosts count as secure and are left alone.
 */
const plainHttp = !window.isSecureContext && location.protocol === 'http:';

if (plainHttp) {
  location.replace(`https://${location.host}${location.pathname}${location.search}${location.hash}`);
} else {
  start();
}

function start(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

  boot()
    .then(() => {
      startSync();
      startConnect();
      startEnergy();
      startSwaps();
      startOffers();
      startMarket();
      startMint();
    })
    .catch((e: Error) => {
      setState({ phase: 'ready' });
      toast(`The wallet could not start: ${e.message}`, 'error');
    });

  // Offline app shell. Skipped in the preview build and inside frames.
  if ('serviceWorker' in navigator && !DEMO_BUILD && window.top === window.self && import.meta.env.PROD) {
    window.addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => undefined));
  }
}
