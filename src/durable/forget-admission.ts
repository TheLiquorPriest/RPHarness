// §5.1. A standing writer can be waiting for its Pi seat or the host listing.
// Count from the synchronous start to final release, including these gaps.
import type { HeldSeat, SeatOwner, Seats, SeatSettings, HoldFor } from "./seats";
import { pendingStanding } from "./forget-intent";
import { StandingRefusal } from "./forget-standing";

type Uses = { using: Map<string, number>; locked?: Set<string> };
export class StandingAdmissions {
  readonly #chats = new Map<string, Uses>();

  readonly #pending = new Map<string, Set<string>>();

  pending(user: string, chat: string, names: readonly string[]) {
    const id = JSON.stringify([user, chat]);
    const pending = new Set(names);
    this.#pending.set(id, pending);
    return () => {
      if (this.#pending.get(id) === pending) this.#pending.delete(id);
    };
  }

  #unresolved(user: string, chat: string, key: string) {
    const pending = this.#pending.get(JSON.stringify([user, chat]));
    return !!pending && (pending.has(key) || (key.startsWith("@") && pending.has(key.slice(1))));
  }

  blocked(user: string, chat: string, key: string) {
    const lock = this.#chats.get(JSON.stringify([user, chat]))?.locked;
    return this.#unresolved(user, chat, key) || (!!lock && (lock.has(key) || (key.startsWith("@") && lock.has(key.slice(1)))));
  }

  check(user: string, chat: string, key: string) {
    if (this.#unresolved(user, chat, key)) throw new StandingRefusal("unresolved");
    if (this.blocked(user, chat, key)) throw new StandingRefusal("at-work");
  }

  // Ordinary opening may recover a pending cut. A copy may neither do so
  // nor accept an absent or replaced source as evidence of completion.
  checkCopy(user: string, chat: string) {
    if (this.#pending.has(JSON.stringify([user, chat]))) throw new StandingRefusal("unresolved");
  }

  enter(user: string, chat: string, keys: readonly string[], exclusive = false) {
    const id = JSON.stringify([user, chat]);
    if (this.#pending.has(id) && keys.some(key => this.#unresolved(user, chat, key))) throw new StandingRefusal("unresolved");
    const state: Uses = this.#chats.get(id) ?? { using: new Map() };
    const names = new Set(keys.length ? keys : [""]);
    for (const key of keys) if (key.startsWith("@")) names.add(key.slice(1));
    if (state.locked && (exclusive || !keys.length || [...names].some(k => state.locked!.has(k)))) throw new StandingRefusal("at-work");
    if (exclusive) {
      if (state.using.has("") || [...names].some(k => state.using.has(k))) throw new StandingRefusal("at-work");
      state.locked = names;
    } else {
      for (const k of names) state.using.set(k, (state.using.get(k) ?? 0) + 1);
    }
    this.#chats.set(id, state);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (exclusive) delete state.locked;
      else for (const k of names) {
        const n = state.using.get(k)!;
        if (n === 1) state.using.delete(k);
        else state.using.set(k, n - 1);
      }
      if (!state.using.size && !state.locked) this.#chats.delete(id);
    };
  }

  async use<T>(user: string, chat: string, keys: readonly string[], work: () => Promise<T>) {
    const end = this.enter(user, chat, keys);
    try { return await work(); } finally { end(); }
  }
}

/** A stretch retains this admission through its existing work hold. */
export async function standingHold(seats: Seats, owner: SeatOwner & { names?: string[] }, settings: SeatSettings,
  mode: HoldFor = "step"): Promise<HeldSeat> {
  const { names = [], ...address } = owner;
  const guard = seats.standingAdmissions;
  if (!guard || address.chat === undefined) return seats.hold(address, settings, mode);
  const end = guard.enter(address.user, address.chat, names);
  let held: HeldSeat | undefined;
  try {
    const handle = held = await seats.hold(address, settings, mode);
    const intent = await pendingStanding(handle.seat);
    if (intent && (!names.length || names.some(k => intent.aliases.includes(k)))) throw new StandingRefusal("unresolved");
    return {
      ...handle,
      release() { try { handle.release(); } finally { end(); } },
      async letGo() { try { await handle.letGo(); } finally { end(); } },
      async close() { try { await handle.close(); } finally { end(); } },
    };
  } catch (error) {
    held?.release();
    end();
    throw error;
  }
}
