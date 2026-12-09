// The warm read (series 1.2's plan, its section 5.1): when an agent's call has run, or the agent
// has waited on others, to within a margin of the lifetime its provider keeps its last request
// for, that request is read once more, asked for one token, so that the agent's next call still
// reads the cache: one read of it against one write of it. When a read is due and whether a
// request can be replayed are pi-ai's own rules (`getCacheWarmingDelayMs`,
// `isCacheWarmingReplayable`), unless the user's `calls.cacheWarmMarginSeconds` names the margin;
// whether one pays for itself is asked of pi-ai's own reckoning (`evaluateCacheWarming`) where the
// user's `calls.cacheWarmWhen` is `pays`, as the read falls due: on the request's size as its
// provider counted it where its answer has come, else as the layer counted it, against
// `calls.cacheWarmMinSavingUsd`; in pi-ai's streaming phase, since every read is made while the run
// that sent the request is under way, so pi-ai's chance of a request while idle is never asked and
// stays its own. Where nobody knows the model's price the read is made as it always is. The user's
// `calls.cacheWarm` says whether any are made. One read for each request that went out. The agent's next request lets go
// of a read not yet made; the end of its session stops one under way; an agent whose work has
// ended by the time one is due is read no more. Nothing of it is silent: the agent's run is told
// of each read with what it used (`warm`), of each reckoning (`warm_judged`), and once a session that
// none can be made (`warm_unmade`) or reckoned (`warm_unjudged`).
import type { Api, AssistantMessage, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { evaluateCacheWarming, getCacheWarmingDelayMs, getCacheWarmingRequestOptions, isCacheWarmingReplayable } from "@earendil-works/pi-ai";
import type { JsonValue, UsageCost } from "../contract";
import type { LayerEvent } from "./source";
import { errorWords } from "./words";

export interface WarmDeps {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** The layer's log at warn. */
  warn(text: string, fields?: Record<string, JsonValue>): void;
}

/** A request that went out, as a warm read of it needs it. */
export interface Warmable {
  /** The agent session the request belongs to, as the provider's cache knows it (`sessionKey`). */
  session: string;
  /** The agent whose request it is, where several send under one session (a fork sends under its caller's); absent: the session's one. */
  by?: string;
  /** How soon the first of what it asked to keep lapses, in milliseconds from now. */
  soonest: number;
  /** How long before that the read is made, in milliseconds; absent: pi-ai's own rule. */
  margin?: number;
  model: Model<Api>;
  /** Whether anybody knows `model`'s price: a read is then told with its cost. */
  priced: boolean;
  /** The options the request went out with: what a read is replayable by, and what it is made with but for its one token and its signal. */
  options: SimpleStreamOptions;
  /** Makes the read under the options given, to its end. */
  read(options: SimpleStreamOptions): Promise<AssistantMessage>;
  /**
   * The user's settings for warm reads as they stand when the read falls due: none made (`calls.cacheWarm` off), always, or
   * only where pi-ai reckons it saves at least `least` US dollars (`calls.cacheWarmWhen: pays`).
   */
  when(): Promise<"off" | "always" | { least: number }>;
  /** The request's size in tokens, for that reckoning: its provider's count where its answer has come, else the layer's. */
  size(): { tokens: number; counted: "reported" | "estimated" };
  /** Whether the agent's work is still under way. */
  working(): boolean;
  /** Where the agent's run is told. */
  heard(event: LayerEvent): void;
}

/** What is set for a session: the read due for the last request of each agent that sends under it, and the reads under way. */
interface Held {
  due: Map<string, unknown>;
  reading: Set<AbortController>;
}

/** One user's warm reads, by agent session. */
export class Warmer {
  readonly #d: WarmDeps;
  readonly #held = new Map<string, Held>();
  /** The sessions told that no read can be made of their requests: each is told once. */
  readonly #told = new Set<string>();
  /** The sessions told that a read could not be reckoned, its model having no known price: each is told once. */
  readonly #unjudged = new Set<string>();
  /** The sessions whose settings could not be read as a read fell due, said in the log: each is said once. */
  readonly #unread = new Set<string>();

  constructor(deps: WarmDeps) {
    this.#d = deps;
  }

  /**
   * A request of a session went out: the read due for its agent's request before it is let go, and one is set for this. A request of
   * another agent under the same session (a fork's, under its caller's) leaves that read as it is: its caller still waits, and its
   * own last request is still the one its next call reads.
   */
  sent(request: Warmable): void {
    const held = this.#held.get(request.session) ?? { due: new Map<string, unknown>(), reading: new Set<AbortController>() };
    const by = request.by ?? "";
    const was = held.due.get(by);
    if (was !== undefined) this.#d.clearTimeout(was);
    held.due.delete(by);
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
    const due = this.#d.setTimeout(() => {
      if (held.due.get(by) === due) held.due.delete(by);
      void this.#read(request, held, after);
    }, after);
    held.due.set(by, due);
  }

  async #read(request: Warmable, held: Held, after: number): Promise<void> {
    if (!request.working()) return;
    const stop = new AbortController();
    held.reading.add(stop);
    try {
      // Judged by the settings as they stand now, not as they stood when the request went out; where they cannot be read, none is made.
      const when = await request.when().catch((error: unknown) => {
        if (!this.#unread.has(request.session)) {
          this.#unread.add(request.session);
          this.#d.warn("The settings could not be read as a warm read fell due, so the read was not made.", { error: errorWords(error) });
        }
        return "off" as const;
      });
      if (stop.signal.aborted || when === "off" || !request.working()) return;
      if (when !== "always" && !this.#pays(request, when.least)) return;
      const from = this.#d.now();
      const told = (usage: { input: number; cacheRead: number; cacheWrite: number; output: number }, cost: UsageCost | undefined, error?: string): void => {
        // A read stopped because its session ended is told to nobody: its run is over.
        if (!stop.signal.aborted) request.heard({ kind: "warm", model: request.model.id, usage, ...(cost !== undefined ? { cost } : {}), ms: this.#d.now() - from, after, ...(error !== undefined ? { error } : {}) });
      };
      try {
        const answer = await request.read(getCacheWarmingRequestOptions(request.options, stop.signal));
        const { input, cacheRead, cacheWrite, output, cost } = answer.usage;
        const billed = cost.totalFromProvider === true;
        const costs = request.priced || billed ? { input: cost.input, output: cost.output, cacheRead: cost.cacheRead, cacheWrite: cost.cacheWrite, total: cost.total, ...(billed ? { totalFromProvider: true as const } : {}) } : undefined;
        told({ input, cacheRead, cacheWrite, output }, costs, answer.stopReason === "error" || answer.stopReason === "aborted" ? (answer.errorMessage ?? "") : undefined);
      } catch (error) {
        told({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, request.priced ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } : undefined, errorWords(error));
      }
    } finally {
      held.reading.delete(stop);
    }
  }

  /**
   * Whether a read pays, by pi-ai's reckoning, told to the agent's run: made where it saves at least `least`, and where
   * nobody knows the model's price, made as it always is, which its session is told once. The streaming phase alone is
   * reckoned in: every read falls while the run that sent the request is under way.
   */
  #pays(request: Warmable, least: number): boolean {
    const { tokens, counted } = request.size();
    const judged = evaluateCacheWarming(request.model, tokens, "streaming", { minimumExpectedSavings: least });
    if (!request.priced || !judged.economicsAvailable) {
      if (!this.#unjudged.has(request.session)) {
        this.#unjudged.add(request.session);
        request.heard({ kind: "warm_unjudged", why: "unpriced" });
      }
      return true;
    }
    const made = judged.action === "warm";
    request.heard({ kind: "warm_judged", made, tokens, counted, warmCost: judged.warmCost, missCost: judged.missCost, savings: judged.expectedSavings, least });
    return made;
  }

  /** A session ended: each read due for it is let go, and each under way is stopped. */
  ended(session: string): void {
    const held = this.#held.get(session);
    if (held !== undefined) {
      for (const due of held.due.values()) this.#d.clearTimeout(due);
      for (const stop of held.reading) stop.abort();
      this.#held.delete(session);
    }
    this.#told.delete(session);
    this.#unjudged.delete(session);
    this.#unread.delete(session);
  }

  /** Every session's: the layer is closing. */
  close(): void {
    for (const session of [...this.#held.keys()]) this.ended(session);
  }
}
