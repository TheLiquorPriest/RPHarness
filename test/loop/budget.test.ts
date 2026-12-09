// A budget holds a run to the limits the user set (§10.11): a call's answer room is the least of every
// bound on it and of the tokens left under every limit on what it writes, here and in every budget
// above; under the floor no call is made and the tightest limit is named. Every limit reached is
// given, its own and those above, so no limit hides another (AuLane-PlanHarnessCore-1-1): a spent
// limit before a calls limit, which holds only the next call (R-194). A turn's later run counts on
// from what its earlier runs spent (READINGS N-22).
import { describe, expect, test } from "bun:test";
import type { Usage } from "../../src/contract";
import { Budget, emptyUsage } from "../../src/loop";

const author = { id: "author", definition: "author" };
const job = { id: "job-agent", definition: "archivist" };

function spent(fields: Partial<Usage>): Usage {
  return { ...emptyUsage(), ...fields };
}

describe("a call's room", () => {
  test("a call's room is the least of the model's longest reply, the answer per call and every budget's tokens out left; under the floor no call is made and the limit is named", () => {
    const day = new Budget("day", { tokens: 100_000 }, undefined, { used: spent({ input: 90_500, output: 4_000 }) });
    const turn = new Budget("turn", { tokensOut: 20_000 }, day);
    const agent = new Budget("agent", { tokensOut: 9_000 }, turn);
    agent.count(spent({ calls: 1, input: 1_000, output: 3_000 }));
    // Agent: 6,000 out left; turn: 17,000; the day, sent and written together: 100,000 - (91,500 + 7,000) = 1,500.
    expect(agent.room(author, { floor: 256, bounds: [8_192, undefined, 4_000] })).toEqual({ room: 1_500 });
    // A bound tighter than every budget's room is the room.
    expect(agent.room(author, { floor: 256, bounds: [1_024, undefined, undefined] })).toEqual({ room: 1_024 });
    // No bound and no limit on what is written: nothing bounds the answer.
    expect(new Budget("agent", { calls: 3 }).room(author, { floor: 256, bounds: [undefined] })).toEqual({ room: undefined });
    // A call that leaves the day under the floor: no further call, the day's cap named with what it stands at, and the floor that stopped it, the cap not passed.
    agent.count(spent({ calls: 1, input: 1_300 }));
    expect(agent.room(author, { floor: 256, bounds: [8_192] })).toEqual({ hit: { limit: "tokens", per: "day", max: 100_000, value: 99_800, floor: 256 } });
    // The agent's own limit the tightest under the floor: it is the one named, with whose it is.
    const near = new Budget("agent", { tokensOut: 3_200 }, new Budget("turn", { tokensOut: 20_000 }));
    near.count(spent({ calls: 1, output: 3_000 }));
    expect(near.room(author, { floor: 256, bounds: [] })).toEqual({ hit: { limit: "tokensOut", per: "agent", max: 3_200, value: 3_000, agent: author, floor: 256 } });
    // A limit with nothing left is reached, and its hit names no floor.
    near.count(spent({ calls: 1, output: 200 }));
    expect(near.room(author, { floor: 256, bounds: [] })).toEqual({ hit: { limit: "tokensOut", per: "agent", max: 3_200, value: 3_200, agent: author } });
  });

  test("a turn's later run counts on from what its earlier runs spent", () => {
    const earlier = spent({ calls: 39, input: 50_000, output: 9_800 });
    const turn = new Budget("turn", { calls: 40, tokensOut: 10_000 }, undefined, { used: earlier });
    expect(turn.room(author, { floor: 256, bounds: [] })).toEqual({ hit: { limit: "tokensOut", per: "turn", max: 10_000, value: 9_800, floor: 256 } });
    turn.count(spent({ calls: 1 }));
    expect(turn.reached(author).map((hit) => hit.limit)).toEqual(["calls"]);
    expect(earlier.calls).toBe(40);
  });
});

describe("the limits reached", () => {
  test("at its calls limit and past its token limit, no tool starts and the limit named is the one that stopped it", () => {
    const turn = new Budget("turn", { calls: 40, tokensOut: 2_000 });
    const agent = new Budget("agent", { calls: 1 }, turn);
    agent.count(spent({ calls: 1 }));
    // The calls limit alone holds the next call, not this call's tools.
    expect(agent.reached(author)).toEqual([{ limit: "calls", per: "agent", max: 1, value: 1, agent: author }]);
    expect(agent.reached(author).find((hit) => hit.limit !== "calls")).toBeUndefined();
    agent.count(spent({ input: 3_000, output: 2_100 }));
    const hits = agent.reached(author);
    // Both are given; the spent one first, so it holds the tools and is the limit named.
    expect(hits).toEqual([
      { limit: "tokensOut", per: "turn", max: 2_000, value: 2_100 },
      { limit: "calls", per: "agent", max: 1, value: 1, agent: author },
    ]);
    expect(hits.find((hit) => hit.limit !== "calls")?.limit).toBe("tokensOut");
  });

  test("a job's call that reaches its calls limit and spends the day's cap: its tools do not start and the day's cap is named", () => {
    const day = new Budget("day", { tokens: 10_000 }, undefined, { used: spent({ input: 6_000, output: 1_000 }), cachedWeight: 0.1 });
    const run = new Budget("job", { calls: 1 }, day, { cachedWeight: 0.1 });
    const agent = new Budget("agent", {}, run);
    agent.count(spent({ calls: 1, input: 4_000, cacheRead: 2_000, output: 1_500 }));
    // The day: 7,000 before, then 2,000 sent fresh, 2,000 read again at a tenth and 1,500 written.
    const hits = agent.reached(job);
    expect(hits).toEqual([
      { limit: "tokens", per: "day", max: 10_000, value: 10_700 },
      { limit: "calls", per: "job", max: 1, value: 1 },
    ]);
    expect(hits.find((hit) => hit.limit !== "calls")).toEqual({ limit: "tokens", per: "day", max: 10_000, value: 10_700 });
  });
});

describe("what calls cost, summed", () => {
  const priced = (total: number): Usage => spent({ calls: 1, input: 100, output: 10, cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total } });
  const unpriced = (): Usage => spent({ calls: 1, input: 100, output: 10 });

  test("calls of several agents under way at once, priced and unpriced, sum alike in every order they end in: a call still under way is never counted as one no price was known for", () => {
    const spends: Record<string, Usage> = { P1: priced(0.25), U: unpriced(), P2: priced(0.125) };
    const orders = [
      ["P1", "U", "P2"],
      ["P1", "P2", "U"],
      ["U", "P1", "P2"],
      ["U", "P2", "P1"],
      ["P2", "P1", "U"],
      ["P2", "U", "P1"],
    ];
    for (const order of orders) {
      const turn = new Budget("turn", {});
      const agents: Record<string, Budget> = { P1: new Budget("agent", {}, turn), U: new Budget("agent", {}, turn), P2: new Budget("agent", {}, turn) };
      const begun: Record<string, readonly Budget[]> = {};
      for (const name of ["P1", "U", "P2"]) begun[name] = agents[name]?.begin() ?? [];
      for (const name of order) agents[name]?.end(spends[name] ?? unpriced(), begun[name] ?? []);
      expect([order.join(">"), turn.used.calls, turn.used.cost]).toEqual([order.join(">"), 3, { input: 0.1875, output: 0.1875, cacheRead: 0, cacheWrite: 0, total: 0.375, unpriced: 1 }]);
    }
    // Two unpriced calls end while a priced one is under way, then it ends: two unpriced, never three.
    const turn = new Budget("turn", {});
    const long = new Budget("agent", {}, turn);
    const short = new Budget("agent", {}, turn);
    const longBegun = long.begin();
    short.end(unpriced(), short.begin());
    short.end(unpriced(), short.begin());
    long.end(priced(0.25), longBegun);
    expect([turn.used.calls, turn.used.cost?.total, turn.used.cost?.unpriced]).toEqual([3, 0.25, 2]);
  });

  test("a piece whose waker's run ends between a call's beginning and its end: the call stays its waker's, which counts its calls and tokens alone; the call's tokens and cost are the piece's; and no call is left under way in either", () => {
    // A waker's count holds its limits alone: calls and tokens, never a cost.
    const waker = new Budget("job", {}, undefined, { limits: true });
    let open: Budget | undefined = waker;
    const piece = new Budget("job", {}, undefined, { under: () => open });
    const begun = piece.begin();
    expect([piece.used.calls, waker.used.calls]).toEqual([1, 1]);
    open = undefined;
    piece.end(priced(0.25), begun);
    expect([piece.used, waker.used]).toEqual([
      { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 10, cost: { input: 0.125, output: 0.125, cacheRead: 0, cacheWrite: 0, total: 0.25 } },
      { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    ]);
    // Neither holds the call as under way: an unpriced call after it is the piece's one unpriced call; the waker counts it, with no cost.
    open = waker;
    piece.end(unpriced(), piece.begin());
    expect([piece.used.cost?.unpriced, waker.used.calls, waker.used.cost]).toEqual([1, 2, undefined]);
    // A call never made, begun while its waker's run was open and ended after, is given back in both.
    const never = piece.begin();
    open = undefined;
    piece.end(spent({ calls: 0 }), never);
    expect([piece.used.calls, waker.used.calls]).toEqual([2, 2]);
  });

  test("a piece whose waker's run opens between a call's beginning and its end: the call is the piece's alone, its tokens the waker's too and its cost the piece's alone; no call is taken out of the waker that never began in it", () => {
    const waker = new Budget("job", {}, undefined, { limits: true });
    let open: Budget | undefined;
    const piece = new Budget("job", {}, undefined, { under: () => open });
    const begun = piece.begin();
    open = waker;
    piece.end(priced(0.25), begun);
    expect([piece.used.calls, piece.used.cost?.total, waker.used.calls, waker.used.input, waker.used.cost]).toEqual([1, 0.25, 0, 100, undefined]);
    // A call never made, begun before the run opened and ended in it: nothing is given back where it never began.
    open = undefined;
    const never = piece.begin();
    open = waker;
    piece.end(spent({ calls: 0 }), never);
    expect([piece.used.calls, waker.used.calls]).toEqual([1, 0]);
  });

  test("a count that holds limits alone takes no cost, whatever it is made from, carried on with or counted into it", () => {
    const limits = new Budget("turn", {}, undefined, { limits: true, used: priced(0.25) });
    expect(limits.used).toEqual(spent({ calls: 1, input: 100, output: 10 }));
    limits.carry({ used: priced(0.5), rounds: 0 });
    const own = new Budget("turn", {}, limits);
    own.end(priced(0.125), own.begin());
    own.count({ ...priced(0.0625), calls: 0 });
    expect(limits.used).toEqual(spent({ calls: 3, input: 400, output: 40 }));
    expect([own.used.calls, own.used.cost?.total]).toEqual([1, 0.1875]);
  });
});
