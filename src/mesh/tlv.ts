/** Type-length-value records: one-byte lengths as Bitchat's announce uses, two-byte lengths for our own payloads. */
import { concat } from '../core/crypto';

export type Tlv = [type: number, value: Uint8Array];

export function encodeTlv(records: Tlv[], lengthBytes: 1 | 2): Uint8Array {
  const max = lengthBytes === 1 ? 0xff : 0xffff;
  return concat(
    ...records.flatMap(([type, value]) => {
      if (value.length > max) throw new Error('This is too long to send.');
      const head = lengthBytes === 1 ? [type, value.length] : [type, value.length >> 8, value.length & 0xff];
      return [new Uint8Array(head), value];
    }),
  );
}

/** Null when a length runs past the end. Unknown types are returned too: the caller skips them. */
export function decodeTlv(d: Uint8Array, lengthBytes: 1 | 2): Tlv[] | null {
  const out: Tlv[] = [];
  let at = 0;
  while (at + 1 + lengthBytes <= d.length) {
    const type = d[at];
    const length = lengthBytes === 1 ? d[at + 1] : (d[at + 1] << 8) | d[at + 2];
    at += 1 + lengthBytes;
    if (at + length > d.length) return null;
    out.push([type, d.slice(at, at + length)]);
    at += length;
  }
  return out;
}
