/**
 * Pair link: two browsers talking directly after scanning each other's code.
 *
 * WebRTC normally needs a server to introduce the two sides. Here the two QR
 * codes are the introduction, and no STUN or TURN server is used, so nothing
 * leaves the local network: the devices must share Wi-Fi or a phone's hotspot
 * (which needs no internet). This is the way in for browsers without Web
 * Bluetooth, iPhones above all.
 *
 * A full session description is far too long for a comfortable QR code, but all
 * of it that matters is a fingerprint, two short secrets and an address or two.
 * Those are packed into about 100 bytes and the rest is rebuilt on arrival.
 */
import { b64url, concat, text } from '../../core/crypto';
import { hexToBytes, bytesToHex } from '../../core/keys';
import type { MeshLink } from '../link';

const VERSION = 1;

export interface PairInfo {
  role: 'offer' | 'answer';
  fingerprint: Uint8Array;
  ufrag: string;
  pwd: string;
  hosts: { address: string; port: number }[];
}

/** Picks the parts that matter out of a session description. */
export function readSdp(sdp: string, role: PairInfo['role']): PairInfo {
  const line = (re: RegExp) => re.exec(sdp)?.[1]?.trim();
  const fp = line(/^a=fingerprint:sha-256 (.+)$/im);
  const ufrag = line(/^a=ice-ufrag:(.+)$/m);
  const pwd = line(/^a=ice-pwd:(.+)$/m);
  if (!fp || !ufrag || !pwd) throw new Error('This browser gave an unexpected connection offer.');
  const hosts = [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)].map((m) => ({ address: m[1].toLowerCase(), port: Number(m[2]) }));
  // Private addresses first: those are the ones a neighbour can reach.
  const rank = (a: string) => (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) ? 0 : a.endsWith('.local') ? 1 : a.includes(':') ? 3 : 2);
  hosts.sort((a, b) => rank(a.address) - rank(b.address));
  return { role, fingerprint: hexToBytes(fp.replace(/:/g, '').toLowerCase()), ufrag, pwd, hosts: hosts.slice(0, 4) };
}

/** Rebuilds a description that every WebRTC browser accepts for a single data channel. */
export function writeSdp(p: PairInfo): string {
  const fp = bytesToHex(p.fingerprint).toUpperCase().match(/../g)!.join(':');
  return [
    'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    ...p.hosts.map((h, i) => `a=candidate:${i + 1} 1 udp ${2113937151 - i} ${h.address} ${h.port} typ host`),
    `a=ice-ufrag:${p.ufrag}`, `a=ice-pwd:${p.pwd}`, `a=fingerprint:sha-256 ${fp}`, `a=setup:${p.role === 'offer' ? 'actpass' : 'active'}`,
    'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', '',
  ].join('\r\n');
}

const short = (s: string) => {
  const b = text.enc(s);
  return concat(new Uint8Array([b.length]), b);
};

/** Packs a description for a QR code or link. */
export function packPair(p: PairInfo): string {
  const hosts = p.hosts.map(({ address, port }) => {
    const tail = new Uint8Array([port >> 8, port & 0xff]);
    const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
    if (v4) return concat(new Uint8Array([4, ...v4.slice(1).map(Number)]), tail);
    const mdns = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.local$/.exec(address);
    if (mdns) return concat(new Uint8Array([1]), hexToBytes(mdns[1].replace(/-/g, '')), tail);
    return concat(new Uint8Array([0]), short(address), tail);
  });
  return b64url.enc(concat(new Uint8Array([VERSION, p.role === 'offer' ? 0 : 1]), p.fingerprint, short(p.ufrag), short(p.pwd), new Uint8Array([hosts.length]), ...hosts));
}

export function unpackPair(payload: string): PairInfo | null {
  try {
    const d = b64url.dec(payload.trim());
    if (d[0] !== VERSION || d[1] > 1) return null;
    let at = 2;
    const take = (n: number) => {
      if (at + n > d.length) throw new Error('short');
      return d.slice(at, (at += n));
    };
    const str = () => text.dec(take(take(1)[0]));
    const fingerprint = take(32);
    const ufrag = str();
    const pwd = str();
    // These end up in a session description, so nothing may break out of its line.
    if (!/^[\w+/=-]{4,256}$/.test(ufrag) || !/^[\w+/=-]{22,256}$/.test(pwd)) return null;
    const hosts = Array.from({ length: Math.min(8, take(1)[0]) }, () => {
      const kind = take(1)[0];
      const address = kind === 4 ? [...take(4)].join('.') : kind === 1 ? bytesToHex(take(16)).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') + '.local' : str();
      if (!/^[0-9a-z.:-]{3,64}$/.test(address)) throw new Error('address');
      const port = take(2);
      return { address, port: (port[0] << 8) | port[1] };
    });
    return { role: d[1] === 0 ? 'offer' : 'answer', fingerprint, ufrag, pwd, hosts };
  } catch {
    return null;
  }
}

/** Waits until the browser has listed its addresses. On a local network that takes well under a second. */
function gathered(pc: RTCPeerConnection): Promise<string> {
  return new Promise((resolve) => {
    const finish = () => resolve(pc.localDescription!.sdp);
    if (pc.iceGatheringState === 'complete') return finish();
    const timer = setTimeout(finish, 2500);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') (clearTimeout(timer), finish());
    });
  });
}

function linkOf(pc: RTCPeerConnection, ch: RTCDataChannel): Promise<MeshLink> {
  ch.binaryType = 'arraybuffer';
  const link: MeshLink = {
    id: 'pair-' + Math.random().toString(36).slice(2, 10),
    kind: 'pair',
    maxFrame: 16_000,
    onFrame: null,
    onClose: null,
    send: async (f) => {
      if (ch.readyState !== 'open' || ch.bufferedAmount > 1_000_000) throw new Error('Not connected.');
      ch.send(f as unknown as ArrayBufferView<ArrayBuffer>);
    },
    close: () => {
      ch.close();
      pc.close();
    },
  };
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    link.onClose?.('The other device is out of reach.');
    pc.close();
  };
  // Messages can arrive before the node has taken the link over: keep them.
  const early: Uint8Array[] = [];
  ch.onmessage = (ev) => {
    const f = new Uint8Array(ev.data as ArrayBuffer);
    if (link.onFrame) {
      early.splice(0).forEach((e) => link.onFrame!(e));
      link.onFrame(f);
    } else if (early.length < 16) early.push(f);
  };
  ch.onclose = end;
  pc.onconnectionstatechange = () => ['failed', 'closed'].includes(pc.connectionState) && end();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (pc.close(), reject(new Error('The two devices could not reach each other. Put both on the same Wi-Fi, or one on the hotspot of the other.'))), 30_000);
    const ready = () => (clearTimeout(timer), resolve(link));
    if (ch.readyState === 'open') ready();
    else ch.onopen = ready;
  });
}

const connection = () => new RTCPeerConnection({ iceServers: [] });

export interface PairStart {
  /** What the other person scans. */
  offer: string;
  /** Feed it what they show in return. */
  complete(answer: string): Promise<MeshLink>;
  cancel(): void;
}

/** First side: shows a code, then scans the reply. */
export async function startPairing(): Promise<PairStart> {
  const pc = connection();
  const ch = pc.createDataChannel('mesh');
  await pc.setLocalDescription(await pc.createOffer());
  const offer = packPair(readSdp(await gathered(pc), 'offer'));
  return {
    offer,
    cancel: () => pc.close(),
    async complete(payload) {
      const info = unpackPair(payload);
      if (!info || info.role !== 'answer') throw new Error('That is not the reply code. Scan the code their screen shows after they scanned yours.');
      await pc.setRemoteDescription({ type: 'answer', sdp: writeSdp(info) });
      return linkOf(pc, ch);
    },
  };
}

/** Second side: scanned the first code, shows the reply. `link` resolves once the first side has scanned it. */
export async function answerPairing(payload: string): Promise<{ answer: string; link: Promise<MeshLink>; cancel(): void }> {
  const info = unpackPair(payload);
  if (!info || info.role !== 'offer') throw new Error('That is not a pairing code.');
  const pc = connection();
  const channel = new Promise<RTCDataChannel>((resolve) => (pc.ondatachannel = (ev) => resolve(ev.channel)));
  await pc.setRemoteDescription({ type: 'offer', sdp: writeSdp(info) });
  await pc.setLocalDescription(await pc.createAnswer());
  const answer = packPair(readSdp(await gathered(pc), 'answer'));
  return { answer, link: channel.then((ch) => linkOf(pc, ch)), cancel: () => pc.close() };
}

export const canPair = (): boolean => typeof RTCPeerConnection !== 'undefined';
