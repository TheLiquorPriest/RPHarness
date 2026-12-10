// Counts model calls, tool rounds and tokens against the limits the user set (§10.11), and what the
// calls cost beside them, which no limit reads: one agent's,
// or a whole turn's or job's shared by all its agents; for a job another job's agents started, the
// starter's too; for the run of a piece of a session's work, the turn it is tagged with while that
// turn's own run is open; and for every job, what all of the user's jobs spent in the user's day. A turn's
// counts run across its runs (its first, a continue, a run that settles: READINGS N-22) where its
// maker hands the new run's budget what the earlier ones spent (`BudgetCount.used`, `rounds`; the
// turn's limits, made with the turn, as they are given their limits: `Budget.hold`).
// Limits are the only thing code holds an agent to: a budget says which limits are reached and how
// much room the next answer has left, and the runner holds the work to that.
import type { Usage as PiUsage } from "@earendil-works/pi-ai";
import type { AgentRef, FactValue, LimitHit, Usage } from "../contract";

/** What a budget may hold to a limit: calls, answers that call tools, tokens sent, tokens written, and tokens sent and written together. */
type Counted = "calls" | "toolRounds" | "tokensIn" | "tokensOut" | "tokens";

/** What is left under each limit a budget holds, of those an agent can be told: absent, no such limit here. */
export type Left = Partial<Record<"calls" | "toolRounds" | "tokensIn" | "tokensOut", number>>;

export function emptyUsage(): Usage {
  return { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

/** A call's tokens as the contract counts them, from pi-ai's report, what was sent including what the cache read and wrote, its calls none; and where it is priced, or its provider billed it, what it cost as pi-ai reckoned it, a bill counted as one call billed. */
export function usageOf(usage: PiUsage, priced: boolean): Usage {
  const { input, output, cacheRead, cacheWrite, reasoning, imageOutput, cost } = usage;
  const billed = cost.totalFromProvider === true;
  const costs = priced || billed ? { cost: { input: cost.input, output: cost.output, cacheRead: cost.cacheRead, cacheWrite: cost.cacheWrite, total: cost.total, ...(billed ? { totalFromProvider: true as const, billed: 1 } : {}) } } : {};
  return { calls: 0, input: input + cacheRead + cacheWrite, cacheRead, cacheWrite, output, ...(reasoning !== undefined ? { reasoning } : {}), ...(imageOutput !== undefined ? { imageOutput } : {}), ...costs };
}

/** Of a usage's `calls`, those their provider billed: its count, or, in a usage kept before the count was, all of them where it says it was billed throughout. */
function billedOf(usage: Usage): number {
  const cost = usage.cost;
  if (cost === undefined) return 0;
  return cost.billed ?? (cost.totalFromProvider === true ? usage.calls : 0);
}

/**
 * Adds `usage` into `into`. What the calls cost is summed where they were priced; a usage with calls
 * and no cost is of calls no price was known for, so where the other side has a cost they are its
 * `unpriced` (and where neither has one, nothing is known of either's cost). The calls their
 * providers billed are counted (`billed`), and the sum is billed throughout (`totalFromProvider`)
 * where every one of its calls was. `ended` is how many of `into`'s calls had ended before this one
 * (all of them unless a count holds calls still under way, as a budget's does: `Budget.begin`), the
 * calls a first cost finds unpriced.
 */
export function addUsage(into: Usage, usage: Usage, ended = into.calls): void {
  const { cost } = usage;
  if (cost !== undefined) {
    const was = into.cost;
    const unpriced = (was === undefined ? ended : (was.unpriced ?? 0)) + (cost.unpriced ?? 0);
    const billed = (was === undefined ? 0 : billedOf({ ...into, calls: ended })) + billedOf(usage);
    into.cost = {
      input: (was?.input ?? 0) + cost.input,
      output: (was?.output ?? 0) + cost.output,
      cacheRead: (was?.cacheRead ?? 0) + cost.cacheRead,
      cacheWrite: (was?.cacheWrite ?? 0) + cost.cacheWrite,
      total: (was?.total ?? 0) + cost.total,
      ...(billed > 0 && billed === ended + usage.calls ? { totalFromProvider: true as const } : {}),
      ...(billed > 0 ? { billed } : {}),
      ...(unpriced > 0 ? { unpriced } : {}),
    };
  } else if (into.cost !== undefined && usage.calls > 0) {
    const { totalFromProvider: _billedThroughout, ...was } = into.cost;
    const billed = billedOf({ ...into, calls: ended });
    into.cost = { ...was, ...(billed > 0 ? { billed } : {}), unpriced: (into.cost.unpriced ?? 0) + usage.calls };
  }
  into.calls += usage.calls;
  into.input += usage.input;
  into.cacheRead += usage.cacheRead;
  into.cacheWrite += usage.cacheWrite;
  into.output += usage.output;
  if (usage.reasoning !== undefined) into.reasoning = (into.reasoning ?? 0) + usage.reasoning;
  if (usage.imageOutput !== undefined) into.imageOutput = (into.imageOutput ?? 0) + usage.imageOutput;
  // The harness's estimate of calls no provider reported, summed apart.
  if (usage.estimated !== undefined) into.estimated = { calls: (into.estimated?.calls ?? 0) + usage.estimated.calls, input: (into.estimated?.input ?? 0) + usage.estimated.input, output: (into.estimated?.output ?? 0) + usage.estimated.output };
}

/** A usage without its cost: what a count that holds limits alone is given (`BudgetCount.limits`). */
export function costless(usage: Usage): Usage {
  if (usage.cost === undefined) return usage;
  const { cost: _cost, ...counts } = usage;
  return counts;
}

/**
 * What a count holds beyond what it held before (`before`, an earlier state of the same count): its
 * calls and tokens, and the cost of its calls since, where any of them was priced. Its calls with no
 * price are those of `used`'s unpriced calls that came since (all of `before`'s calls were, where it
 * had no cost), and its calls billed those of `used`'s billed calls that came since: where every
 * call since was billed, the part is billed throughout, whatever the whole was.
 */
export function usageSince(used: Usage, before: Usage): Usage {
  const counts: Usage = { calls: used.calls - before.calls, input: used.input - before.input, cacheRead: used.cacheRead - before.cacheRead, cacheWrite: used.cacheWrite - before.cacheWrite, output: used.output - before.output, ...(used.reasoning !== undefined ? { reasoning: used.reasoning - (before.reasoning ?? 0) } : {}), ...(used.imageOutput !== undefined ? { imageOutput: used.imageOutput - (before.imageOutput ?? 0) } : {}) };
  const cost = used.cost;
  if (cost === undefined) return counts;
  const was = before.cost;
  const unpriced = (cost.unpriced ?? 0) - (was === undefined ? before.calls : (was.unpriced ?? 0));
  const billed = billedOf(used) - billedOf(before);
  // None of the calls since was priced: nothing is known of what they cost.
  if (counts.calls - unpriced <= 0 && cost.total === (was?.total ?? 0)) return counts;
  return {
    ...counts,
    cost: {
      input: cost.input - (was?.input ?? 0),
      output: cost.output - (was?.output ?? 0),
      cacheRead: cost.cacheRead - (was?.cacheRead ?? 0),
      cacheWrite: cost.cacheWrite - (was?.cacheWrite ?? 0),
      total: cost.total - (was?.total ?? 0),
      ...(billed > 0 && billed === counts.calls ? { totalFromProvider: true as const } : {}),
      ...(billed > 0 ? { billed } : {}),
      ...(unpriced > 0 ? { unpriced } : {}),
    },
  };
}

/**
 * How a budget counts, where not as its own: `used` and `rounds`, counts that budgets of the same
 * spend share (a turn's later run, what its earlier runs spent and their answers that called
 * tools); `spent`, a count kept elsewhere that the budget reads as it stands and never counts into
 * (the user's spend over the last 24 hours, which the usage book counts as each call ends);
 * `cachedWeight`, the share of a token that a token read again from a provider's cache counts as
 * against every limit on tokens sent (`limits.cachedWeight`; 1 when absent); `under`, a budget
 * whose limits hold here too and which what is counted here counts into, for as long as it answers
 * one, asked at each count and each check (a turn's, over the run of a piece of work tagged with
 * that turn while the turn's own run is open); `ended`, told as each call counted into it ends,
 * whoever's call it is (`callEnded`): what keeps a record of its count keeps it then; and `limits`, a
 * count that exists to hold limits alone (a turn's limits, a job's `counted`, and every budget another
 * counts into through `under`): calls and tokens, all a limit reads, and never a cost, whatever is
 * counted into it or it is made from. What a thing cost is told where its own spending is: a turn's
 * own count, a job's `usage`, a piece's own run, an agent's, the day's book.
 */
export interface BudgetCount {
  used?: Usage;
  rounds?: number;
  spent?: () => Usage;
  cachedWeight?: number;
  under?: () => Budget | undefined;
  ended?: () => void;
  limits?: true;
}

/** What the next call is asked about its answer's room. */
export interface RoomAsk {
  /** The least room an answer is given (`limits.minAnswerTokens`): with less left under a limit, no call is made. */
  floor: number;
  /** The other bounds on the answer, each absent where there is none: the model's longest reply (or the connection's entry), the call's own, the agent's answer per call. */
  bounds: readonly (number | undefined)[];
  /**
   * The call's prompt, as estimated: its tokens, and of them those its provider will likely read
   * again from its cache (what it held of the last request). A limit on tokens sent and written
   * together counts it before the answer's room, the cached part at the weight that limit counts a
   * cached token at, so the room is what the answer can take and the call is never refused where
   * that weighting allows it. Absent: counted as nothing.
   */
  prompt?: { tokens: number; cached: number };
}

/**
 * The next answer's room: the least of every bound on it and of the tokens left under every limit on
 * what it writes (absent: nothing bounds it); or, where a limit has less than the floor left, that
 * limit, the tightest, and no call: with the floor on the hit (`LimitHit.floor`) where some was left.
 */
export type Room = { room: number | undefined } | { hit: LimitHit };

export class Budget {
  readonly per: LimitHit["per"];
  readonly used: Usage;
  #max: Readonly<Partial<Record<Counted, number>>>;
  /** The budget whatever is counted here counts against too, and whose limits hold here as well. */
  #over: Budget | undefined;
  #cachedWeight: number;
  readonly #spent: (() => Usage) | undefined;
  readonly #under: (() => Budget | undefined) | undefined;
  readonly #ended: (() => void) | undefined;
  #rounds: number;
  /** It holds limits alone: no cost is summed into it (`BudgetCount.limits`). */
  readonly #limitsOnly: boolean;
  /** The calls counted here as they began (`begin`) whose end is still to be counted. */
  #flying = 0;
  /** The calls counted here that no limit on calls holds (`aside`: a warm read), which its cost's marks count among its calls. */
  #aside = 0;

  /** Each limit absent is no limit. */
  constructor(per: LimitHit["per"], max: Readonly<Partial<Record<Counted, number>>>, over?: Budget, count: BudgetCount = {}) {
    this.per = per;
    this.#max = max;
    this.#over = over;
    this.#limitsOnly = count.limits === true;
    // A count it is made from brings its calls and tokens, and no cost where it holds limits alone.
    this.used = count.used === undefined ? emptyUsage() : this.#limitsOnly ? costless(count.used) : count.used;
    this.#rounds = count.rounds ?? 0;
    this.#spent = count.spent;
    this.#under = count.under;
    this.#ended = count.ended;
    this.#cachedWeight = count.cachedWeight ?? 1;
  }

  /**
   * Its limits, the budget it counts into and the weight of a cached token, where they are read only
   * after it may have begun to count (a turn's, made with the turn, which the pieces tagged with it
   * count into as soon as it is open, and given its limits as its run reads them): what it has counted
   * stands.
   */
  hold(max: Readonly<Partial<Record<Counted, number>>>, over: Budget | undefined, count: Pick<BudgetCount, "cachedWeight">): void {
    this.#max = max;
    this.#over = over;
    this.#cachedWeight = count.cachedWeight ?? 1;
  }

  /** What the runs it goes on from counted, added to what it has counted: a turn's, as soon as its earlier runs' marks are read. */
  carry(earlier: { used: Usage; rounds: number }): void {
    this.#add(earlier.used);
    this.#rounds += earlier.rounds;
  }

  /** The answers that called tools counted here. */
  get rounds(): number {
    return this.#rounds;
  }

  /**
   * Every limit reached, this budget's own and those of every budget it counts against, so that no
   * limit hides another. A limit spent (tokens) comes before a count of calls or of tool rounds,
   * nearest budget first: a count is reached by the very call (or answer) that was within it, and
   * holds only the next model call (R-194), while a spent limit holds that call's tools too.
   */
  reached(agent: AgentRef): LimitHit[] {
    const hits: LimitHit[] = [];
    for (const budget of this.#line()) hits.push(...budget.#reachedHere(agent));
    return [...hits.filter((hit) => !countLimit(hit)), ...hits.filter(countLimit)];
  }

  /**
   * What is left under this budget's own limits on calls, tool rounds, and tokens sent and written,
   * and under those of the budget it counts under while it does (`under`: a turn's, over a piece of
   * work tagged with it while the turn's run is open), each the fewest left where both set it; none
   * where they set none.
   */
  left(): Left {
    const left: Left = {};
    for (const budget of [this, this.#under?.()]) {
      if (budget === undefined) continue;
      const used = budget.#counted();
      const counts: [keyof Left, number][] = [
        ["calls", used.calls],
        ["toolRounds", budget.#rounds],
        ["tokensIn", budget.#sent(used)],
        ["tokensOut", used.output],
      ];
      for (const [limit, value] of counts) {
        const max = budget.#max[limit];
        if (max === undefined) continue;
        const now = Math.max(0, max - value);
        left[limit] = Math.min(left[limit] ?? now, now);
      }
    }
    return left;
  }

  /**
   * The room of the next call's answer (§10.11; AuHarness-R43): the least of `ask.bounds` and of the
   * tokens left under every limit on what is written, here and in every budget above (`tokensOut`,
   * and `tokens`, sent and written together, as it counts now with the call's own prompt counted in
   * at its weight). Under the floor, the tightest such limit.
   */
  room(agent: AgentRef, ask: RoomAsk): Room {
    let tightest: { left: number; hit: LimitHit } | undefined;
    for (const budget of this.#line()) {
      const used = budget.#counted();
      const prompt = ask.prompt === undefined ? 0 : budget.#sent({ ...emptyUsage(), input: ask.prompt.tokens, cacheRead: Math.min(ask.prompt.cached, ask.prompt.tokens) });
      const written: [Counted, number, number][] = [
        ["tokensOut", used.output, 0],
        ["tokens", budget.#tokens(used), prompt],
      ];
      for (const [limit, value, coming] of written) {
        const max = budget.#max[limit];
        if (max === undefined) continue;
        const left = max - value - coming;
        if (tightest === undefined || left < tightest.left) tightest = { left, hit: budget.#hit(limit, max, value + coming, agent) };
      }
    }
    // Some left, but less than an answer is given at least: the limit is not passed, and the hit says why the call is not made.
    if (tightest !== undefined && tightest.left < ask.floor) return { hit: tightest.left > 0 ? { ...tightest.hit, floor: ask.floor } : tightest.hit };
    const bounds = [...ask.bounds, tightest?.left].filter((bound): bound is number => bound !== undefined);
    return { room: bounds.length > 0 ? Math.min(...bounds) : undefined };
  }

  /**
   * Counts a call as it begins, before anything of what it spent is known, here and in every budget
   * this one counts into now: their limits hold it from then on. Answers those budgets, the line as it
   * stood: the call's end makes the count its own there (`end`), wherever this budget counts by then.
   */
  begin(): readonly Budget[] {
    const line = this.#line();
    for (const budget of line) {
      if (budget.#spent !== undefined) continue;
      budget.used.calls += 1;
      budget.#flying += 1;
    }
    return line;
  }

  /**
   * A call begun in `begun` (`begin`'s answer) has ended, having spent `usage` (its `calls` 1, or 0 for
   * a call that was never made). In each budget it began in, the count made as it began becomes the
   * call's own, or is given back; what it spent counts where this budget counts now. A budget it began
   * in and no longer counts into keeps the call and none of its tokens; one it counts into now and did
   * not begin in takes its tokens, and no call. Only budgets that hold limits alone are entered or left
   * so (`under`), and they hold no cost. Answers every budget the call's end counted into.
   */
  end(usage: Usage, begun: readonly Budget[]): readonly Budget[] {
    const now = this.#line();
    for (const budget of begun) {
      if (budget.#spent !== undefined) continue;
      budget.used.calls -= 1;
      budget.#flying -= 1;
      budget.#add(now.includes(budget) ? usage : { ...emptyUsage(), calls: usage.calls });
    }
    for (const budget of now) if (budget.#spent === undefined && !begun.includes(budget)) budget.#add({ ...usage, calls: 0 });
    return [...new Set([...now, ...begun])];
  }

  /** Counts a usage of no call begun here (a warm read, its `calls` 0) here, where this budget keeps its own count, and in every budget it counts into now: its tokens, and its cost beside them where a count keeps cost. Gives those budgets, as the line stood. */
  count(usage: Usage): readonly Budget[] {
    const line = this.#line();
    for (const budget of line) if (budget.#spent === undefined) budget.#add(usage);
    return line;
  }

  /**
   * Counts a call made beside the work (a warm read, its own call among its `calls`) here, where this
   * budget keeps its own count, and in every budget it counts into now: its tokens, and its cost beside
   * them where a count keeps cost, its call among those its cost's marks count (unpriced or billed),
   * and never among the calls a limit holds. Gives those budgets, as the line stood.
   */
  aside(usage: Usage): readonly Budget[] {
    const line = this.#line();
    for (const budget of line) {
      if (budget.#spent !== undefined) continue;
      budget.#add(usage);
      budget.used.calls -= usage.calls;
      budget.#aside += usage.calls;
    }
    return line;
  }

  /** Adds `usage` to this budget's own count: its cost too, unless it holds limits alone; the calls still under way are no calls a first cost finds unpriced, and the calls counted aside are. */
  #add(usage: Usage): void {
    addUsage(this.used, this.#limitsOnly ? costless(usage) : usage, this.used.calls - this.#flying + this.#aside);
  }

  /**
   * A call counted here has ended and been counted: each budget it was counted into that listens
   * (`BudgetCount.ended`) is told, once, nearest first. Those of this budget's line as it stands,
   * then those of `also`, the line the call was counted into as it began, whose count of it its end
   * settled too (`end`).
   */
  callEnded(also: readonly Budget[] = []): void {
    const told = new Set<Budget>();
    for (const budget of [...this.#line(), ...also]) {
      if (budget.#ended === undefined || told.has(budget)) continue;
      told.add(budget);
      budget.#ended();
    }
  }

  /** Counts an answer that called tools, here and in every budget it counts into. */
  round(): void {
    for (const budget of this.#line()) budget.#rounds += 1;
  }

  /** This budget and every budget it counts into, each once, nearest first: where `under` answers one, that one and those above it come before this one's own above. */
  #line(): Budget[] {
    const line: Budget[] = [];
    const walk = (from: Budget | undefined): void => {
      for (let at = from; at !== undefined && !line.includes(at); at = at.#over) {
        line.push(at);
        walk(at.#under?.());
      }
    };
    walk(this);
    return line;
  }

  /** What this budget holds to its limits: its own count, or the one kept elsewhere as it stands. */
  #counted(): Usage {
    return this.#spent?.() ?? this.used;
  }

  /** This budget's own limits reached, in the order they are counted. */
  #reachedHere(agent: AgentRef): LimitHit[] {
    const used = this.#counted();
    const counts: [Counted, number][] = [
      ["calls", used.calls],
      ["toolRounds", this.#rounds],
      ["tokensIn", this.#sent(used)],
      ["tokensOut", used.output],
      ["tokens", this.#tokens(used)],
    ];
    return counts.flatMap(([limit, value]) => {
      const max = this.#max[limit];
      return max !== undefined && value >= max ? [this.#hit(limit, max, value, agent)] : [];
    });
  }

  /** Tokens sent without the cache in full, a token read again from the cache at its weight; in whole tokens. */
  #sent({ input, cacheRead }: Usage): number {
    return Math.round(input - cacheRead + cacheRead * this.#cachedWeight);
  }

  /** Tokens sent, at the cache's weight, and written; in whole tokens. */
  #tokens(used: Usage): number {
    return this.#sent(used) + used.output;
  }

  #hit(limit: Counted, max: number, value: number, agent: AgentRef): LimitHit {
    return { limit, per: this.per, max, value, ...(this.per === "agent" ? { agent } : {}) };
  }
}

/** A count of calls or of tool rounds: reached by the call (or answer) within it, it holds the next model call and not that call's tools. */
export function countLimit(hit: LimitHit): boolean {
  return hit.limit === "calls" || hit.limit === "toolRounds";
}

/**
 * The fact `limits.left` (§5.4 "Facts"): what is left to an agent under its own limits and its run's
 * (a turn's or a job's), each group the fewest left of that limit where either sets it, the count
 * the fewest of all; none where neither sets any.
 */
export function leftFact(agent: Left, run: Left): FactValue | undefined {
  const by: Record<string, number> = {};
  for (const limit of ["calls", "toolRounds", "tokensIn", "tokensOut"] as const) {
    const left = [agent[limit], run[limit]].filter((value): value is number => value !== undefined);
    if (left.length > 0) by[limit] = Math.min(...left);
  }
  const counts = Object.values(by);
  if (counts.length === 0) return undefined;
  return { count: Math.min(...counts), by, fields: { agent: { ...agent }, run: { ...run } } };
}
