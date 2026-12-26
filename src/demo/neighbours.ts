/**
 * The people of the demo. They are not drawn on: each one is a full mesh node
 * with a wallet key of their own, connected through in-memory links, and every
 * announce, handshake, card, payment and pledge is the real thing. Only the
 * radio and the coins are made up.
 *
 *   you --- Anna's phone (plain Bitchat) --- three burners --- one more, two hops on
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { demoGrant } from '../chain/demo';
import { b64url, randomBytes, text } from '../core/crypto';
import { addressesFor, bytesToHex, hexToBytes, publicKey, taprootOutputKey } from '../core/keys';
import { sealLinkNote } from '../core/messaging';
import { burnerHue, burnerName } from '../core/names';
import { buildPayment, type KeyPair } from '../core/tx';
import { signCard } from '../energy/card';
import { coinFor, createPool, encodePledge, encodePool, makePledge, type Pledge, type Pool } from '../energy/pool';
import { decodeEnergy, encodeEnergy, ENERGY_TYPE, type Energy } from '../energy/protocol';
import { memoryPair, type MeshLink } from '../mesh/link';
import { MeshNode } from '../mesh/node';
import { decodeTlv, encodeTlv } from '../mesh/tlv';

const COIN = 100_000_000;
const REPLIES = ['Ha, same here.', 'On my way over.', 'Save me a seat?', 'Got it. See you at the front.'];

class Neighbour {
  readonly key: KeyPair;
  readonly outputKey: string;
  readonly address: string;
  readonly name: string;
  readonly node: MeshNode;
  /** Your burner's key and mesh ID, once it has shown its card. */
  you: { id: string; key: string } | null = null;
  private replies = 0;

  constructor(
    seed: string,
    private warmth: number,
    private say: { thanks: string },
    private world: World,
  ) {
    const priv = sha256(text.enc('gbb-demo-neighbour:' + seed));
    this.key = { priv, pub: publicKey(priv) };
    this.outputKey = bytesToHex(taprootOutputKey(this.key.pub));
    this.address = addressesFor(this.key.pub, 'bsty').tr;
    this.name = burnerName(this.key.pub);
    this.node = new MeshNode({
      nickname: this.name,
      burner: { open: true },
      onSession: (id, open) => open && this.present(id),
      onPayload: (id, type, body) => type === ENERGY_TYPE && this.hear(id, decodeEnergy(body)),
    });
  }

  private present(id: string): void {
    const hash = this.node.sessionHash(id);
    if (hash) this.tell(id, { kind: 'card', key: this.outputKey, name: this.name, hue: burnerHue(this.key.pub), warmth: this.warmth, sig: signCard(this.key, hash, this.node.me.noisePub) });
  }
  private tell(id: string, m: Energy): void {
    this.node.send(id, ENERGY_TYPE, encodeEnergy(m));
  }
  private seal(words: string): Uint8Array {
    return b64url.dec(sealLinkNote(this.key.priv, this.key.pub, hexToBytes(this.you!.key), words));
  }
  note(words: string): void {
    if (this.you) this.tell(this.you.id, { kind: 'note', sealed: this.seal(words) });
  }
  ask(amount: number, words: string): void {
    if (this.you) this.tell(this.you.id, { kind: 'ask', id: bytesToHex(randomBytes(8)), chain: 'bsty', amount, sealed: this.seal(words) });
  }
  async give(amount: number, words?: string, id = bytesToHex(randomBytes(8))): Promise<void> {
    if (!this.you) return;
    const coin = demoGrant('bsty', this.address, amount + 3 * COIN);
    const plan = await buildPayment({ chain: 'bsty', key: this.key, utxos: [coin], to: this.world.addressOf(this.you.key), amount, feeRate: 1, getRawTx: async () => '' });
    this.tell(this.you.id, { kind: 'give', id, chain: 'bsty', amount, tx: hexToBytes(plan.hex), sent: false, ...(words ? { sealed: this.seal(words) } : {}) });
  }

  private hear(id: string, m: Energy | null): void {
    if (!m) return;
    const later = (ms: number, f: () => void) => this.world.later(ms, f);
    switch (m.kind) {
      case 'card':
        if (this.world.isNeighbour(m.key)) return;
        this.you = { id, key: m.key };
        return this.world.met(this);
      case 'give':
        later(500, () => this.tell(id, { kind: 'receipt', id: m.id, status: 'received' }));
        if (this.replies++ < 2) later(1900, () => this.note(this.say.thanks));
        return;
      case 'note':
        return later(1600, () => this.note(REPLIES[this.replies++ % REPLIES.length]));
      case 'ask':
        return m.amount <= 20 * COIN ? later(2600, () => void this.give(m.amount, 'Here you go.', m.id)) : later(2600, () => this.tell(id, { kind: 'receipt', id: m.id, status: 'declined' }));
      case 'tab':
        if (m.open) (later(3500, () => this.ask(Math.min(m.perPayment, 2 * COIN), 'First round')), later(11_000, () => this.ask(Math.min(m.perPayment, 3 * COIN), 'And one for your friend')));
        return;
      case 'have':
        return this.world.share(this, m, (x) => this.tell(id, x));
    }
  }
}

interface World {
  later(ms: number, f: () => void): void;
  addressOf(key: string): string;
  isNeighbour(key: string): boolean;
  met(n: Neighbour): void;
  share(n: Neighbour, have: Extract<Energy, { kind: 'have' }>, tell: (m: Energy) => void): void;
}

/** Who is who in the room last opened: the giver, the asker, the pool's steward, the drummer. Tests look here. */
export const DEMO_CAST: string[] = [];

export interface Room {
  link: MeshLink;
  leave(): void;
}

/** Fills a room and returns the link that leads into it. `addressOf` turns an output key into an address. */
export function openRoom(addressOf: (key: string) => string): Room {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let greeted = 0;
  const people: Neighbour[] = [];
  let pool: Pool | null = null;
  let pledges: Pledge[] = [];
  const world: World = {
    later: (ms, f) => {
      const t = setTimeout(() => (timers.delete(t), f()), ms);
      timers.add(t);
    },
    addressOf,
    isNeighbour: (key) => people.some((p) => p.outputKey === key),
    met(n) {
      // A little life, once: somebody asks, somebody gives.
      if (n === people[1] && !(greeted & 1)) (greeted |= 1), world.later(9000, () => n.ask(3 * COIN, 'Two coffees at the red booth'));
      if (n === people[0] && !(greeted & 2)) (greeted |= 2), world.later(20_000, () => void n.give(2 * COIN, 'Great talk earlier. This one is for the idea.'));
    },
    share(n, have, tell) {
      if (n !== people[2] || !pool) return;
      if (!have.pools.includes(pool.id)) tell({ kind: 'pool', body: encodePool(pool) });
      pledges.filter((p) => !have.pledges.includes(p.id)).forEach((p, i) => world.later(400 + i * 700, () => tell({ kind: 'pledge', body: encodePledge(p) })));
    },
  };
  people.push(
    new Neighbour('fern', 2, { thanks: 'You did not have to. Thank you!' }, world),
    new Neighbour('booth', 3, { thanks: 'Thanks! Coming right up.' }, world),
    new Neighbour('shelter', 1, { thanks: 'This helps. Thank you.' }, world),
    new Neighbour('drummer', 0, { thanks: 'Legend. Next song is yours.' }, world),
  );

  // A pool that is halfway there, with real pledges on made-up coins.
  DEMO_CAST.splice(0, 4, ...people.map((p) => p.outputKey));
  const steward = people[2];
  pool = createPool(steward.key, { chain: 'bsty', title: 'Water and batteries for the shelter', to: steward.address, goal: 60 * COIN, feeRate: 1, deadline: Math.floor(Date.now() / 1000) + 5 * 3600 });
  pledges = people.slice(0, 3).map((p, i) => {
    const value = coinFor(pool!, [15, 10, 8][i] * COIN);
    return makePledge(p.key, pool!, demoGrant('bsty', p.address, value));
  });

  const phone = new MeshNode({ nickname: 'anna', burner: null, greet: 0, onPayload: (id, type, body) => chat(phone, id, type, body) });
  const second = new MeshNode({ nickname: 'milo', burner: null, greet: 0, onPayload: (id, type, body) => chat(second, id, type, body) });
  const wire = (a: MeshNode, b: MeshNode) => {
    const [x, y] = memoryPair('demo', 512, 30);
    a.addLink(x);
    b.addLink(y);
  };
  const chat = (n: MeshNode, id: string, type: number, body: Uint8Array) => {
    const r = type === 1 ? decodeTlv(body, 1) : null;
    const msg = r?.find(([t]) => t === 0)?.[1];
    if (!msg) return;
    n.send(id, 0x03, msg);
    world.later(1800, () => n.send(id, 0x01, encodeTlv([[0, text.enc(bytesToHex(randomBytes(6)))], [1, text.enc('hey! no wallet here, but I can read you fine')]], 1)));
  };
  // The room is already warm when you walk in.
  for (const p of people.slice(0, 3)) wire(phone, p.node);
  wire(people[1].node, people[3].node);
  wire(phone, second);

  const [ours, theirs] = memoryPair('demo', 512, 30);
  phone.addLink(theirs);
  return {
    link: ours,
    leave() {
      timers.forEach(clearTimeout);
      for (const n of [phone, second, ...people.map((p) => p.node)]) n.stop();
    },
  };
}
