/**
 * Bluetooth link: this page connects to a nearby phone running Bitchat and
 * joins its mesh as one more neighbour.
 *
 * Web Bluetooth lets a page be a "central" only: it can connect out, but it
 * cannot advertise itself. So two browsers never find each other directly. Any
 * phone running stock Bitchat closes the gap, because it relays private packets
 * for everyone whether or not it can read them.
 *
 * The browser shows its own device list and only after a tap, and the page
 * learns nothing about devices the person did not pick.
 */
import { FrameReader, type MeshLink } from '../link';

/** Bitchat's service and its one characteristic (BLEService.swift, AppConstants.kt). */
const SERVICE = 'f47b5e2d-4a9e-4c5a-9b3f-8e1d2c3a4b5c';
const CHARACTERISTIC = 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d';

/** Largest value a characteristic may hold. */
const FULL = 512;
/** What fits one write on a link that kept a small packet size (185, less 3 bytes of overhead). */
const SMALL = 182;

/* The few Web Bluetooth types used here; TypeScript does not ship them. */
interface Characteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<Characteristic>;
  writeValueWithResponse?(v: BufferSource): Promise<void>;
  writeValue(v: BufferSource): Promise<void>;
}
interface Gatt {
  connected: boolean;
  connect(): Promise<Gatt>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<Characteristic> }>;
}
interface Device extends EventTarget {
  id: string;
  gatt?: Gatt;
}
interface Bluetooth {
  requestDevice(o: { filters: { services: string[] }[] }): Promise<Device>;
  getAvailability?(): Promise<boolean>;
}
const api = (): Bluetooth | undefined => (typeof navigator === 'undefined' ? undefined : (navigator as unknown as { bluetooth?: Bluetooth }).bluetooth);

export type BluetoothState = 'ready' | 'off' | 'unsupported';

export async function bluetoothState(): Promise<BluetoothState> {
  const b = api();
  if (!b || !window.isSecureContext) return 'unsupported';
  try {
    return b.getAvailability && !(await b.getAvailability()) ? 'off' : 'ready';
  } catch {
    return 'ready';
  }
}

const within = <T>(p: Promise<T>, ms: number, message: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);

/**
 * Opens the browser's device list and connects to the phone that is picked.
 * Must be called from a tap. Resolves to null when the person closes the list.
 */
export async function connectBluetooth(onState?: (s: 'connecting' | 'open' | 'reconnecting') => void): Promise<MeshLink | null> {
  const b = api();
  if (!b) throw new Error('This browser cannot use Bluetooth.');
  let device: Device;
  try {
    device = await b.requestDevice({ filters: [{ services: [SERVICE] }] });
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'NotFoundError' || name === 'AbortError') return null;
    if (name === 'SecurityError' || name === 'NotAllowedError') throw new Error('Bluetooth is not allowed for this page. Check the site permissions in your browser.');
    throw new Error('Bluetooth did not answer. Check that it is on.');
  }
  onState?.('connecting');

  let characteristic: Characteristic | null = null;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();
  let maxFrame = FULL;
  const reader = new FrameReader((f) => link.onFrame?.(f));
  const onValue = (ev: Event) => {
    const v = (ev.target as Characteristic).value;
    if (v) reader.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice());
  };

  const open = async () => {
    const gatt = await within(device.gatt!.connect(), 15_000, 'The phone did not answer. Move closer and try again.');
    const service = await gatt.getPrimaryService(SERVICE);
    const c = await service.getCharacteristic(CHARACTERISTIC);
    c.addEventListener('characteristicvaluechanged', onValue);
    await c.startNotifications();
    characteristic = c;
  };

  const link: MeshLink = {
    id: 'bt-' + Math.random().toString(36).slice(2, 10),
    kind: 'bluetooth',
    get maxFrame() {
      return maxFrame;
    },
    onFrame: null,
    onClose: null,
    onReopen: null,
    // One write at a time: the radio takes the next only after the phone confirmed the last.
    send(frame) {
      const job = queue.then(async () => {
        const c = characteristic;
        if (!c) throw new Error('Not connected.');
        const data = frame as unknown as BufferSource;
        try {
          await (c.writeValueWithResponse ? c.writeValueWithResponse(data) : c.writeValue(data));
        } catch (e) {
          // Some phones refuse a write that needs splitting underneath. Use smaller frames from now on.
          if (frame.length > SMALL && device.gatt?.connected) maxFrame = SMALL;
          throw e;
        }
      });
      queue = job.catch(() => undefined);
      return job;
    },
    close() {
      closed = true;
      characteristic = null;
      device.removeEventListener('gattserverdisconnected', onDrop);
      device.gatt?.disconnect();
    },
  };

  /** People move: try to come back for about a minute before giving the link up. */
  let dropping = false;
  const onDrop = () => {
    characteristic = null;
    if (dropping || closed) return;
    dropping = true;
    void comeBack().finally(() => (dropping = false));
  };
  const comeBack = async () => {
    for (const wait of [500, 1500, 4000, 8000, 15_000, 25_000]) {
      if (closed) return;
      onState?.('reconnecting');
      await new Promise((r) => setTimeout(r, wait));
      if (closed) return;
      try {
        await open();
        onState?.('open');
        link.onReopen?.();
        return;
      } catch {
        /* try again */
      }
    }
    if (!closed) {
      closed = true;
      link.onClose?.('The phone is out of reach.');
    }
  };

  try {
    await open();
  } catch (e) {
    device.gatt?.disconnect();
    throw new Error((e as Error).message || 'Could not connect to that phone.');
  }
  device.addEventListener('gattserverdisconnected', onDrop);
  onState?.('open');
  return link;
}
