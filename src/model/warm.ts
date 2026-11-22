// The warm read (series 1.2's plan, its section 5.1): when an agent's call has run, or the agent
// has waited on others, to within a margin of the lifetime its provider keeps its last request
// for, that request is read once more, asked for one token, so that the agent's next call still
// reads the cache: one read of it against one write of it. When a read is due and whether a
// request can be replayed are pi-ai's own rules (`getCacheWarmingDelayMs`,
// `isCacheWarmingReplayable`), unless the user's `calls.cacheWarmMarginSeconds` names the margin;
// whether one pays for itself is not asked of pi-ai's prices: the user's `calls.cacheWarm` says
// whether they are made. One read for each request that went out. The agent's next request lets go
// of a read not yet made; the end of its session stops one under way; an agent whose work has
// ended by the time one is due is read no more. Nothing of it is silent: the agent's run is told
// of each read with what it used (`warm`), and once a session that none can be made (`warm_unmade`).
import type { Api, AssistantMessage, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { getCacheWarmingDelayMs, getCacheWarmingRequestOptions, isCacheWarmingReplayable } from "@earendil-works/pi-ai";
import type { LayerEvent } from "./source";
import { errorWords } from "./words";

export interface WarmDeps {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** A request that went out, as a warm read of it needs it. */
export interface Warmable {
  /** The agent session the request belongs to, as the provider's cache knows it (`sessionKey`). */
  session: string;
  /** How soon the first of what it asked to keep lapses, in milliseconds from now. */
  soonest: number;
  /** How long before that the read is made, in milliseconds; absent: pi-ai's own rule. */
  margin?: number;
  model: Model<Api>;
  /** The options the request went out with: what a read is replayable by, and what it is made with but for its one token and its signal. */
  options: SimpleStreamOptions;
  /** Makes the read under the options given, to its end. */
  read(options: SimpleStreamOptions): Promise<AssistantMessage>;
  /** Whether the agent's work is still under way. */
  working(): boolean;
  /** Where the agent's run is told. */
  heard(event: LayerEvent): void;
}

/** What is set for a session: the read due for its last request, and the reads under way. */
interface Held {
  due?: unknown;
  reading: Set<AbortController>;
}

/** One user's warm reads, by agent session. */
export class Warmer {
  readonly #d: WarmDeps;
  readonly #held = new Map<string, Held>();
  /** The sessions told that no read can be made of their requests: each is told once. */
  readonly #told = new Set<string>();

  constructor(deps: WarmDeps) {
    this.#d = deps;
  }

  /** A request of a session went out: the read due for the one before it is let go, and one is set for this. */
  sent(request: Warmable): void {
    const held = this.#held.get(request.session) ?? { reading: new Set() };
    if (held.due !== undefined) this.#d.clearTimeout(held.due);
    delete held.due;
    this.#held.set(request.session, held);
    if (!isCacheWarmingReplayable(request.model, request.options)) {
      if (!this.#told.has(request.session)) {
        this.#told.add(request.session);
        request.heard({ kind: "warm_unmade", why: "unreplayable" });
      }
      return;
    }
    const after = request.margin !== undefined ? request.soonest - request.margin : getCacheWarmingDelayMs(request.soonest);
    if (after === undefined || after <= 0) return;
    held.due = this.#d.setTimeout(() => {
      delete held.due;
      void this.#read(request, held, after);
    }, after);
  }

  async #read(request: Warmable, held: Held, after: number): Promise<void> {
    if (!request.working()) return;
    const stop = new AbortController();
    held.reading.add(stop);
    const from = this.#d.now();
    const told = (usage: { input: number; cacheRead: number; cacheWrite: number; output: number }, error?: string): void => {
      // A read stopped because its session ended is told to nobody: its run is over.
      if (!stop.signal.aborted) request.heard({ kind: "warm", model: request.model.id, usage, ms: this.#d.now() - from, after, ...(error !== undefined ? { error } : {}) });
    };
    try {
      const answer = await request.read(getCacheWarmingRequestOptions(request.options, stop.signal));
      const { input, cacheRead, cacheWrite, output } = answer.usage;
      told({ input, cacheRead, cacheWrite, output }, answer.stopReason === "error" || answer.stopReason === "aborted" ? (answer.errorMessage ?? "") : undefined);
    } catch (error) {
      told({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, errorWords(error));
    } finally {
      held.reading.delete(stop);
    }
  }

  /** A session ended: the read due for it is let go, and each under way is stopped. */
  ended(session: string): void {
    const held = this.#held.get(session);
    if (held !== undefined) {
      if (held.due !== undefined) this.#d.clearTimeout(held.due);
      for (const stop of held.reading) stop.abort();
      this.#held.delete(session);
    }
    this.#told.delete(session);
  }

  /** Every session's: the layer is closing. */
  close(): void {
    for (const session of [...this.#held.keys()]) this.ended(session);
  }
}
