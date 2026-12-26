/**
 * Burner Connect: let a game or app ask a GlobalBoost Burner for a session
 * and then pay inside that session's limits, with no prompt per payment.
 *
 *   import { BurnerConnect } from './sdk/burner-connect.js';
 *
 *   const burner = new BurnerConnect('https://burner.globalboost.ai/');
 *   await burner.open();                              // opens the wallet in a tab
 *   const session = await burner.requestSession({     // the person approves this in the wallet
 *     label: 'Boost Arcade',
 *     chain: 'bsty',                                  // 'bsty' or 'btc'
 *     budget: BurnerConnect.coins(5),                 // total, fees included, in boosts (or sats)
 *     perPayment: BurnerConnect.coins(0.25),
 *     minutes: 30,
 *     allow: ['gb1p...'],                             // optional: the only addresses that can be paid
 *                                                     // ('self' stands for the burner's own address)
 *     near: 'gb1p...',                                // optional: only while this burner is within
 *                                                     // reach of the local mesh (a table, a stall)
 *   });
 *   const { txid } = await burner.pay('gb1p...', BurnerConnect.coins(0.1));
 *
 * The wallet shows the person this page's real origin, enforces every limit
 * itself and never hands out a key. A payment outside the session is refused
 * with a reason. The wallet tab has to stay open: that is where the key lives.
 */
export class BurnerConnect {
  /** @param {string} walletUrl Where GlobalBoost Burner is hosted. */
  constructor(walletUrl) {
    const url = new URL(walletUrl, location.href);
    this.walletUrl = url.origin + url.pathname;
    this.walletOrigin = url.origin;
    this.win = null;
    this.session = null;
    this.waiting = new Map();
    this.ready = null;
    this.onMessage = (ev) => {
      if (ev.origin !== this.walletOrigin || ev.source !== this.win || !ev.data) return;
      if (ev.data.type === 'gbb:ready') this.ready?.();
      if (ev.data.type === 'gbb:response') {
        const w = this.waiting.get(ev.data.id);
        if (!w) return;
        this.waiting.delete(ev.data.id);
        if (ev.data.error) w.reject(new Error(ev.data.error));
        else w.resolve(ev.data.result);
      }
    };
  }

  /** Whole coins to the smallest unit: coins(1.5) is 150000000 boosts. */
  static coins(n) {
    return Math.round(n * 1e8);
  }

  /** Opens the wallet. Call this from a click, or the browser blocks the new tab. */
  open() {
    window.addEventListener('message', this.onMessage);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The wallet did not open. Allow pop-ups for this page and try again.')), 60000);
      this.ready = () => {
        clearTimeout(timer);
        resolve();
      };
      this.win = window.open(this.walletUrl + '#/connect', 'globalboost-burner');
      if (!this.win) {
        clearTimeout(timer);
        reject(new Error('The browser blocked the wallet tab. Allow pop-ups for this page and try again.'));
      }
    });
  }

  request(method, params, timeoutMs = 180000) {
    if (!this.win || this.win.closed) return Promise.reject(new Error('The wallet tab is closed. Open it again.'));
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(id), reject(new Error('The wallet did not answer.'))), timeoutMs);
      this.waiting.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      this.win.postMessage({ type: 'gbb:request', id, method, params }, this.walletOrigin);
    });
  }

  /** Asks for a session. Resolves once the person allows it, rejects if they decline. */
  async requestSession(scope) {
    this.session = await this.request('session', scope);
    return this.session;
  }

  /** Pays `amount` (smallest unit) to `to` under the current session. */
  pay(to, amount) {
    if (!this.session) return Promise.reject(new Error('Ask for a session first.'));
    return this.request('pay', { sessionId: this.session.sessionId, to, amount }, 60000);
  }

  /** How much of the session is used and whether it is still running. */
  status() {
    if (!this.session) return Promise.reject(new Error('Ask for a session first.'));
    return this.request('status', { sessionId: this.session.sessionId }, 15000);
  }

  close() {
    window.removeEventListener('message', this.onMessage);
    this.win?.close();
    this.win = null;
    this.session = null;
  }
}
