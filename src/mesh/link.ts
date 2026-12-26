/**
 * A link is one pipe to one neighbour. The node does not care what carries it:
 * Bluetooth to a phone running Bitchat, a direct browser-to-browser channel,
 * the native companion's radio, or memory in tests and the demo.
 */
import { concat } from '../core/crypto';
import { frameLength } from './packet';

export type LinkKind = 'bluetooth' | 'pair' | 'companion' | 'demo';

export interface MeshLink {
  readonly id: string;
  readonly kind: LinkKind;
  /** Largest frame one send can carry. Longer packets are split into fragments. */
  readonly maxFrame: number;
  send(frame: Uint8Array): Promise<void>;
  close(): void;
  /** Set by the node. Called with one whole frame at a time. */
  onFrame: ((frame: Uint8Array) => void) | null;
  onClose: ((reason?: string) => void) | null;
  /** Called when a link that dropped is back, so the node introduces itself again. */
  onReopen?: (() => void) | null;
}

/**
 * Turns notifications back into frames. A phone normally sends one frame per
 * notification, but a slow link can cut a frame across several.
 */
export class FrameReader {
  private buffer: Uint8Array = new Uint8Array();
  private last = 0;

  constructor(private emit: (frame: Uint8Array) => void) {}

  push(chunk: Uint8Array, now = Date.now()): void {
    // A frame that never finished must not swallow the ones after it.
    if (this.buffer.length && now - this.last > 3000) this.buffer = new Uint8Array();
    this.last = now;
    if (!this.buffer.length) {
      const n = frameLength(chunk);
      // The whole notification is one frame, possibly with padding after it.
      if (typeof n === 'number' && n <= chunk.length) return this.emit(chunk.slice());
      if (n === null) return;
    }
    this.buffer = concat(this.buffer, chunk);
    const n = frameLength(this.buffer);
    if (n === null || this.buffer.length > 80 * 1024) this.buffer = new Uint8Array();
    else if (typeof n === 'number' && n <= this.buffer.length) {
      const whole = this.buffer;
      this.buffer = new Uint8Array();
      this.emit(whole);
    }
  }
}

/** Two links joined back to back, for tests and the demo. Delivery is asynchronous, like a real radio. */
export function memoryPair(kind: LinkKind = 'demo', maxFrame = 512, delayMs = 0): [MeshLink, MeshLink] {
  let n = 0;
  const make = (id: string): MeshLink & { peer: MeshLink | null } => {
    const l: MeshLink & { peer: MeshLink | null } = {
      id, kind, maxFrame, onFrame: null, onClose: null, peer: null,
      send(frame) {
        if (frame.length > maxFrame) return Promise.reject(new Error(`Frame of ${frame.length} bytes on a ${maxFrame} byte link`));
        const to = l.peer;
        const copy = frame.slice();
        return new Promise((resolve) => setTimeout(() => (to?.onFrame?.(copy), resolve()), delayMs));
      },
      close() {
        const to = l.peer;
        l.peer = null;
        l.onClose?.();
        if (to) (to as typeof l).peer = null, to.onClose?.();
      },
    };
    return l;
  };
  const tag = Math.random().toString(36).slice(2, 8);
  const a = make(`${kind}-${tag}-${n++}`);
  const b = make(`${kind}-${tag}-${n++}`);
  a.peer = b;
  b.peer = a;
  return [a, b];
}
