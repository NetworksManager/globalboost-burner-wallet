/**
 * Local mode, enforced in one place.
 *
 * While the gate is shut nothing in this wallet opens a connection to a
 * server: no balances, no pictures, no relays, no broadcasts. Every request
 * passes through here, so a screen that forgets about local mode fails instead
 * of leaking. tests/local-mode.test.ts reads the source and fails when
 * something new reaches for the network by itself.
 *
 * Links to people nearby (Bluetooth, a paired device) are not servers and are
 * not affected.
 */
let shut = false;

/** Called by the store whenever the setting changes. Nothing else should. */
export function setGate(localOnly: boolean): void {
  shut = localOnly;
}
export const isLocal = (): boolean => shut;

export const LOCAL_MESSAGE = 'Local mode is on, so nothing leaves this device.';

/** fetch, unless local mode is on. */
export function gatedFetch(input: string, init?: RequestInit): Promise<Response> {
  if (shut) return Promise.reject(new TypeError(LOCAL_MESSAGE));
  return fetch(input, init);
}

/** A WebSocket, unless local mode is on. */
export function gatedSocket(url: string): WebSocket {
  if (shut) throw new TypeError(LOCAL_MESSAGE);
  return new WebSocket(url);
}

/** The address of a picture or a page to embed, or null when loading it would go online. data: and blob: are on this device already. */
export function gatedUrl(url: string): string | null {
  return shut && !/^(data|blob):/.test(url) ? null : url;
}
