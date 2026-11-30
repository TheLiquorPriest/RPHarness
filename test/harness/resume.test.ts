// Going on with a turn whose run ended unfinished (the owner's word: an hour's turn is not thrown away
// for one failure): a failed, stopped or limited run is offered (`Harness.resumable`) with why it
// ended, its points and its spend; going on with it (`TurnRequest.resume`) makes the failed call
// again and runs nothing it finished again, on another connection, model or effort where asked, from
// an earlier point where asked (what tools wrote after it standing, and counted), with more of the
// turn's limits where asked; and the next run of the session, a swipe or a delete lets it go. On a
// seat the lead's work comes back whole; with `RPH_TEST_DURABLE=0` from the session file, without
// its thinking, and said so. Invented words and tools only.
import { expect, test } from "bun:test";
import type { Answer } from "../../src/testing/rig";
import { gate, request, said, stage, textOf, WatchedSink } from "./support";

const WHOLE = process.env.RPH_TEST_DURABLE !== "0";
// Invented words in the shape of a provider's.
const WORDS = "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.";
const REFUSED: Answer = { pieces: [{ thinking: "Fixture thought." }], end: { error: WORDS, stop: "refusal" } };
/** No wait between tries, and no plain try again of a refusal, so one refusal ends the run. */
const CONFIG = "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n";
const REPLY: Answer = { pieces: [{ text: "<reply>The hall is dark.</reply>" }] };
const APPLY: Answer = { pieces: [{ call: "world_apply", args: {} }] };

/** A write tool and a read tool that count their runs. */
function counted() {
  const runs = { apply: 0, query: 0 };
  const tools = {
    world_apply: { tier: "write" as const, lane: "engine", description: "Fixture: records a change.", run: async () => (runs.apply++, said("recorded")) },
    world_query: { tier: "read" as const, lane: "engine", description: "Fixture: reads the world.", run: async () => (runs.query++, said("The hall is north.")) },
  };
  return { runs, tools };
}

/** The text of the last message of a request a model was sent. */
function lastText(messages: readonly { content: unknown }[]): string {
  const last = messages.at(-1);
  return last === undefined ? "" : textOf(last);
}

test("a lead refused after its tries is offered to go on with; going on makes the failed call again at another effort, and nothing it finished runs again", async () => {
  const { runs, tools } = counted();
  const s = await stage({ drafted: true, config: CONFIG, tools, answers: [APPLY, REFUSED, REPLY] });

  const first = await s.turn(request("t1"));
  expect(first.outcome).toMatchObject({ status: "failed", error: { code: "provider", broke: { failure: "refused" } } });

  const offered = await s.harness.resumable(request("t1").scope);
  expect(offered).toMatchObject({ cause: "failed", calls: 2, points: [{ call: 1, tools: ["world_apply"] }], whole: WHOLE, shown: "", error: { broke: { failure: "refused" } } });
  // A connection none of his names nothing to go on on.
  const wrong = await s.turn(request("t1", { resume: { connection: "kit-no-such-connection" } }));
  expect(wrong.outcome).toMatchObject({ status: "failed", error: { code: "resume", resume: { refused: "connection", connection: "kit-no-such-connection" } } });
  expect(s.model.requests.length).toBe(2);

  const { outcome, sink } = await s.turn(request("t1", { resume: { effort: "low" } }));
  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark.", resumed: { after: "failed" } });
  expect(runs.apply).toBe(1);
  // The call that failed went again on the work as it stood: the change's result in it, and the line it goes on under last.
  const again = s.model.requests[2]?.messages ?? [];
  expect(again.some((message) => message.role === "toolResult" && textOf(message) === "recorded")).toBe(true);
  const line = lastText(again);
  expect(line).toStartWith("Your work on this turn was cut off and now goes on from where it stood.");
  expect(line).toContain("It was cut off when a model call failed after its tries.");
  expect(line).toContain(", at effort low.");
  expect(line.includes("Your earlier thinking could not be kept")).toBe(!WHOLE);
  expect(line).toEndWith("This turn still owes the player its reply.");
  expect(sink.lines.map((one) => one.line)).toContain(`Going on with the turn from where it stopped, on ${s.trace.of("call_started")[0]?.event.connection ?? ""}.`);
  const resumed = s.trace.of("resumed").map((record) => record.event).filter((event) => "run" in event);
  expect(resumed).toEqual([{ kind: "resumed", run: "turn", agents: [expect.any(String)], after: "failed", changed: { connection: expect.any(String), effort: "low" }, ...(WHOLE ? {} : { whole: false }) }]);
  // Released, it is no longer offered.
  expect(await s.harness.resumable(request("t1").scope)).toBeUndefined();
});

test("going back to a point leaves what tools wrote after it standing, counts it, and a point the work does not hold is refused", async () => {
  const { runs, tools } = counted();
  const s = await stage({ drafted: true, config: CONFIG, tools, answers: [APPLY, APPLY, REFUSED, REPLY] });

  await s.turn(request("t1"));
  expect((await s.harness.resumable(request("t1").scope))?.points.map((point) => point.call)).toEqual([1, 2]);
  const far = await s.turn(request("t1", { resume: { from: 5 } }));
  expect(far.outcome).toMatchObject({ error: { code: "resume", resume: { refused: "point", call: 5 } } });

  const { outcome } = await s.turn(request("t1", { resume: { from: 1 } }));
  expect(outcome).toMatchObject({ status: "released", resumed: { after: "failed", back: { call: 1, writes: 1 } } });
  expect(runs.apply).toBe(2);
  const again = s.model.requests[3]?.messages ?? [];
  expect(again.filter((message) => message.role === "toolResult").length).toBe(1);
  expect(lastText(again)).toContain("It goes on from your call 1. What your tools wrote after that call stands, 1 writes in all: read what the record holds before you write any of it again.");
});

test("a turn at one of its limits ends there again unless the resume gives more of it, and with more goes on", async () => {
  const s = await stage({ drafted: true, config: `${CONFIG}limits:\n  turn:\n    calls: 1\n`, tools: counted().tools, answers: [APPLY, REPLY] });

  expect((await s.turn(request("t1"))).outcome).toMatchObject({ status: "limit" });
  expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "limit", limit: { limit: "calls" } });
  expect((await s.turn(request("t1", { resume: {} }))).outcome).toMatchObject({ status: "limit", resumed: { after: "limit" } });
  expect(s.model.requests.length).toBe(1);

  const { outcome } = await s.turn(request("t1", { resume: { more: { calls: 1 } } }));
  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark." });
});

test("a run stopped in the middle of a tool call goes on with that call answered as cut off, and is told so", async () => {
  const held = gate();
  const s = await stage({
    drafted: true,
    config: CONFIG,
    tools: { world_query: { tier: "read", lane: "engine", description: "Fixture: reads the world.", run: async () => (await held, said("never")) } },
    answers: [{ pieces: [{ call: "world_query", args: {} }] }, REPLY],
  });
  const stop = new AbortController();
  const turn = s.turn(request("t1"), new WatchedSink(s.clock), stop.signal);
  await s.trace.seen((record) => record.event.kind === "tool_started");
  stop.abort();
  expect((await turn).outcome.status).toBe("stopped");
  expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "stopped", points: [{ call: 1, tools: ["world_query"] }] });

  const { outcome } = await s.turn(request("t1", { resume: {} }));
  expect(outcome).toMatchObject({ status: "released", resumed: { after: "stopped" } });
  const line = lastText(s.model.requests[1]?.messages ?? []);
  expect(line).toContain("It was cut off when the player stopped it.");
  expect(line).toContain("A call that was under way when the work was cut off is answered as cut off: make it again if you still need what it was for.");
});

test("a later turn of the session, the turn leaving the path, and the setting switched off each let it go", async () => {
  const later = await stage({ drafted: true, config: CONFIG, answers: [REFUSED, REPLY] });
  await later.turn(request("t1"));
  await later.turn(request("t2"));
  expect(await later.harness.resumable(request("t2").scope)).toBeUndefined();
  expect((await later.turn(request("t1", { resume: {} }))).outcome).toMatchObject({ error: { code: "resume", resume: { refused: "left" } } });

  const left = await stage({ drafted: true, config: CONFIG, answers: [REFUSED] });
  await left.turn(request("t1"));
  expect(await left.harness.resumable(request("t1").scope)).toBeDefined();
  await left.harness.turnLeft(request("t1").scope);
  expect(await left.harness.resumable(request("t1").scope)).toBeUndefined();
  expect((await left.turn(request("t1", { resume: {} }))).outcome).toMatchObject({ error: { code: "resume", resume: { refused: "left" } } });

  const off = await stage({ drafted: true, config: `${CONFIG}resume:\n  turns: false\n`, answers: [REFUSED] });
  await off.turn(request("t1"));
  expect(await off.harness.resumable(request("t1").scope)).toBeUndefined();
  expect((await off.turn(request("t1", { resume: {} }))).outcome).toMatchObject({ error: { code: "resume", resume: { refused: "none" } } });
});
