/**
 * What to do next with an offer of ours that nobody has taken yet.
 *
 * The same idea as engine.ts, for the time before it: what the chain shows
 * about the coins set aside, which answers came in, and the clock go in, and
 * exactly one step comes out. It keeps nothing, so a reload changes nothing.
 * As soon as an answer is accepted the offer is a swap, and engine.ts decides.
 *
 *   1. Nothing is done on the strength of a chain or a board that did not answer.
 *   2. An answer counts only when it is this offer, completed, with nothing else
 *      changed, and with enough time left to start: what the wallet checks for
 *      an answer that came by link.
 *   3. Coins that were set aside go into a lock by themselves only for somebody
 *      who holds what they are to pay. Otherwise anybody could tie up every
 *      offer on a board for a day, at no cost, by answering with an empty wallet.
 *   4. Coins are only moved on once they are in a block.
 *   5. When the offer has run out and nobody took it, they come back.
 */
import { NETS } from '../assets';
import { decodeTerms, POLICY, termsMatchOffer, type Policy, type SwapOffer, type SwapTerms } from './terms';

/** What the chain shows about the coin set aside for an offer. */
export interface SetAsideView {
  /** 'none': the chain does not know it (yet). 'spent': it has moved on. 'unknown': the chain could not be read just now. */
  state: 'none' | 'there' | 'spent' | 'unknown';
  /** Of the coin while it is there, and of the transaction that moved it once it is spent. */
  confirmations: number;
  /** Why it could not be read, or why it is not what the offer says. */
  problem?: string;
  /** The transaction that spent it, raw. */
  by?: string;
}

export interface Answer {
  /** The terms, as the taker sent them. */
  text: string;
  /** Whether the taker's key holds what it is to pay. Null: not known right now. */
  funded: boolean | null;
}

export type OfferStep =
  /** Complete the offer with this answer. */
  | { do: 'take'; answer: string; text: string }
  | { do: 'wait'; text: string }
  /** Bring the coins back to the burner. */
  | { do: 'return'; text: string }
  /** Nothing is left to do. */
  | { do: 'over'; text: string };

/** The terms in an answer, when it completes this offer and there is still time to start. Otherwise null. */
export function usableAnswer(o: SwapOffer, text: string, now: number, policy: Policy = POLICY): SwapTerms | null {
  try {
    const t = decodeTerms(text, now);
    return termsMatchOffer(t, o) && now + policy.minTakerWindow < t.takerRefund ? t : null;
  } catch {
    return null;
  }
}

/** `coin` is null for an offer with nothing set aside. `answers` is null when the board could not be asked, or was never told of the offer. */
export function nextOfferStep(o: SwapOffer, seen: { coin: SetAsideView | null; answers: Answer[] | null }, now: number, policy: Policy = POLICY): OfferStep {
  const { coin } = seen;
  const give = NETS[o.give.net].name;
  const want = NETS[o.want.net].name;
  const usable = (seen.answers ?? []).filter((a) => usableAnswer(o, a.text, now, policy));
  const taken = usable.find((a) => a.funded);
  const expired = now >= o.expires;
  if (!coin) {
    if (taken) return { do: 'take', answer: taken.text, text: 'Somebody took your offer.' };
    return expired ? { do: 'over', text: 'This offer has expired. Nothing was locked.' } : { do: 'wait', text: waiting(usable, want) ?? 'Waiting for somebody to take it. Nothing is set aside or locked.' };
  }
  if (coin.state === 'unknown') return { do: 'wait', text: `${give} cannot be read right now${coin.problem ? ` (${coin.problem.replace(/\.$/, '')})` : ''}. Trying again.` };
  if (coin.state === 'spent') return coin.confirmations > 0 ? { do: 'over', text: coin.problem ?? 'The coins set aside for this offer have moved on.' } : { do: 'wait', text: `The coins set aside for this offer are on the move. Waiting for ${give} to put that in a block.` };
  if (coin.state === 'none') return { do: 'wait', text: `Your coins are being set aside. Waiting for ${give} to show it.` };
  if (coin.confirmations < 1) return { do: 'wait', text: `Your coins are set aside. Waiting for ${give} to put that in a block.` };
  if (taken) return { do: 'take', answer: taken.text, text: 'Somebody took your offer. Locking your side for them.' };
  if (expired) return { do: 'return', text: 'Nobody took this offer in time. Bringing your coins back.' };
  return { do: 'wait', text: waiting(usable, want) ?? 'Your coins are set aside. Waiting for somebody to take the offer.' };
}

/** Somebody answered, but there is nothing to go on yet. */
function waiting(usable: Answer[], want: string): string | null {
  if (usable.length === 0) return null;
  return usable.some((a) => a.funded === null)
    ? `Somebody answered. ${want} cannot say right now whether they hold what they are to pay. Trying again.`
    : 'Somebody answered, but their burner does not hold what it is to pay, so nothing is locked for them.';
}
