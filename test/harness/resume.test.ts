// Going on with a turn whose run ended unfinished (the owner's word: an hour's turn is not thrown away
// for one failure): a failed, stopped or limited run is offered (`Harness.resumable`) with why it
// ended, its points and its spend; going on with it (`TurnRequest.resume`) makes the failed call
// again and runs nothing it finished again, on another connection, model or effort where asked, from
// an earlier point where asked (what tools wrote after it standing, and counted), with more of the
// turn's limits where asked; and the next run of the session, a swipe or a delete lets it go. On a
// seat the lead's work comes back whole; with `RPH_TEST_DURABLE=0` from the session file, with the
// thinking and the task's batches the turn's folder kept. Invented words and tools only.
import { expect, test } from "bun:test";
import type { Answer } from "../../src/testing/rig";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import { Seat } from "../../src/durable/seat";
import { CHARACTER, CHAT, gate, request, said, stage, textOf, WatchedSink } from "./support";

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
  // Each run's first record says what it goes on with: none for the first and for the refused one, the cause and the point for the one that went on.
  const starts = s.trace.of("run_started").map((record) => (record.event.kind === "run_started" ? record.event.resumes : undefined));
  expect(starts).toEqual([undefined, undefined, { after: "failed", from: 1 }]);
  const own = s.trace.records.filter((record) => record.run === s.trace.of("run_started")[2]?.run);
  expect(own[0]?.event.kind).toBe("run_started");
});

test("a lead that goes back to a point is told, in the shipped words, each write of a tool after it that stands and what came back to it", async () => {
  const clerk = "---\nname: clerk\ndescription: Fixture clerk of the hall.\nmodel: default\ntools: [world_apply]\n---\nFixture clerk: you record changes, then answer between <reply> and </reply>.\n";
  const { tools, runs } = counted();
  const s = await stage({ config: CONFIG, tools, files: { ".agents/clerk.md": clerk }, answers: [APPLY, APPLY, REFUSED, REPLY] });
  await s.turn(request("t1", { lead: "clerk" }));
  expect((await s.turn(request("t1", { lead: "clerk", resume: { from: 1 } }))).outcome.status).toBe("released");
  expect(runs.apply).toBe(2);
  expect(lastText(s.model.requests[3]?.messages ?? [])).toContain("The player chose to go on from your call 1, so the calls you made after it are no longer in your work above. What those calls wrote still stands, 1 writes in all: world_apply (it answered: recorded); none of it is to be written a second time.");
});

test("a lead goes on with its thinking, on a seat or off one, and is not told it was lost", async () => {
  const clerk = "---\nname: clerk\ndescription: Fixture clerk of the hall.\nmodel: default\ntools: [world_apply]\n---\nFixture clerk: you record changes, then answer between <reply> and </reply>.\n";
  const thought: Answer = { pieces: [{ thinking: "Fixture: the hall first." }, { call: "world_apply", args: {} }] };
  const s = await stage({ config: CONFIG, tools: counted().tools, files: { ".agents/clerk.md": clerk }, answers: [thought, REFUSED, REPLY] });
  await s.turn(request("t1", { lead: "clerk" }));
  await s.turn(request("t1", { lead: "clerk", resume: {} }));
  const again = s.model.requests[2]?.messages ?? [];
  const answered = again.find((message) => message.role === "assistant");
  expect(answered?.role === "assistant" ? answered.content.filter((part) => part.type === "thinking").map((part) => part.thinking) : []).toEqual(["Fixture: the hall first."]);
  expect(lastText(again)).not.toContain("Your earlier thinking could not be kept");
});

const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`.trim();
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tide log.\nmodel: default\ntools: [tide_table, window]\n---\nFixture keeper: you read the tides, then answer between <reply> and </reply>.\n";
const TIDE_TOOL = { tide_table: { tier: "read" as const, lane: "engine", description: "Fixture: gives the tide table.", run: async () => said(TIDES) } };
/** The keeper reads the table, lets it go, and is refused. */
const LET_GO: Answer[] = [
  { pieces: [{ call: "tide_table", args: {}, id: "c1" }] },
  { pieces: [{ call: "window", args: { let_go: [{ name: "call:c1", note: "Fixture: high water at six." }] }, id: "w1" }] },
  REFUSED,
  REPLY,
];

test("a resumed turn's lead lets go at its first request what the stopped run had let go, and one gone back to a point before it let go holds it whole again", async () => {
  const s = await stage({ drafted: true, config: CONFIG, tools: TIDE_TOOL, files: { ".agents/keeper.md": KEEPER }, answers: LET_GO });
  await s.turn(request("t1", { lead: "keeper" }));
  expect(s.model.requests.length).toBe(3);
  expect(s.model.requests[2]!.messages.map(textOf).join("\n")).not.toContain(TIDES);
  const { outcome } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
  expect(outcome).toMatchObject({ status: "released", resumed: { after: "failed" } });
  const first = s.model.requests[3]!.messages.map(textOf).join("\n");
  expect(first).not.toContain(TIDES);
  expect(first).toContain("Fixture: high water at six.");

  // Off a seat the work comes back from the session file, whole, and the window as it stood at the point. (On a seat the conversation keeps a result it let go as its line.)
  if (WHOLE) return;
  const back = await stage({ drafted: true, config: CONFIG, tools: TIDE_TOOL, files: { ".agents/keeper.md": KEEPER }, answers: LET_GO });
  await back.turn(request("t1", { lead: "keeper" }));
  await back.turn(request("t1", { lead: "keeper", resume: { from: 1 } }));
  expect(back.model.requests[3]!.messages.map(textOf).join("\n")).toContain(TIDES);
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
    shipped: { ".prompts/notices.md": await Bun.file(SHIPPED_GUIDANCE + "/.prompts/notices.md").text() },
    config: CONFIG,
    tools: { world_query: { tier: "read", lane: "engine", description: "Fixture: reads the world.", run: async () => (await held.opened, said("never")) } },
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
  expect(line).toContain("A call that was under way when the work was cut off is answered as cut off. Its answer may have been lost after the work took effect. Check what the call changed and use any result already recorded. Repeat a change only if you can verify that it never took effect. If you cannot tell, leave that change pending and say what remains uncertain.");
  held.open();
});

const RESET = "The connection was closed or reset: The socket connection was closed unexpectedly.";
/** No try again of a broken call, so the first break ends the run. */
const NO_RETRY = "calls:\n  retries: 0\n  retryWaitSeconds: 0\n";
const BROKE: Answer = { pieces: [{ text: "<intent>Calm first.</intent><reply>The hall is dark. Her candle gutters. Something " }], end: { error: RESET } };

test("a run whose call broke while its reply went out goes on, under keep, from the break: the sink is given only what follows, and the reply is the shown text and the new together, once", async () => {
  const s = await stage({ config: NO_RETRY, answers: [BROKE, { pieces: [{ text: "<reply>Her candle gutters. Something moves.</reply>" }] }] });

  const first = await s.turn(request("t1", { lead: "lead" }));
  expect(first.outcome.status).toBe("failed");
  const shown = first.sink.text;
  expect(shown).toBe("The hall is dark. Her candle gutters. Something ");
  expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "failed", shown });

  const { outcome, sink } = await s.turn(request("t1", { lead: "lead", resume: { shown: "keep" } }));
  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark. Her candle gutters. Something moves.", resumed: { after: "failed" } });
  expect(sink.text).toBe("moves.");
  expect(await Bun.file(`${s.dir}/files/chats/${CHARACTER}/${CHAT}/sessions/s1/turns/t1/output/reply.md`).text()).toBe("The hall is dark. Her candle gutters. Something moves.");
  // The lead was told where the reply broke, after the line it goes on under.
  const again = s.model.requests[1]!.messages;
  expect(textOf(again.at(-2)!)).toStartWith("Your work on this turn was cut off");
  expect(textOf(again.at(-1)!)).toContain("Something");
});

test("the same run gone on with under drop (the default) writes its reply whole again", async () => {
  const s = await stage({ config: NO_RETRY, answers: [BROKE, { pieces: [{ text: "<reply>The hall is dark. Something moves.</reply>" }] }] });
  await s.turn(request("t1", { lead: "lead" }));

  const { outcome, sink } = await s.turn(request("t1", { lead: "lead", resume: {} }));
  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark. Something moves." });
  expect(sink.text).toBe("The hall is dark. Something moves.");
  expect(await Bun.file(`${s.dir}/files/chats/${CHARACTER}/${CHAT}/sessions/s1/turns/t1/output/reply.md`).text()).toBe("The hall is dark. Something moves.");
  // Its last message is the line it goes on under: nothing tells it of a break.
  expect(lastText(s.model.requests[1]!.messages)).toStartWith("Your work on this turn was cut off");
});

const WARDEN = "---\nname: warden\ndescription: Fixture keeper of the hall.\nmodel: default\ntools: [delegate]\n---\nFixture warden: you send a scout, then answer between <reply> and </reply>.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout of the hall.\nmodel: default\ntools: [world_query]\n---\nFixture scout: you look, then say what you found.\n";
const SCOUT_BRIEF = "Fixture brief: find the hall.";

test("a turn stopped while its sub-agent worked goes on with that sub-agent made again under its handle, from its own work, and the lead's call answered as it ends", async () => {
  const held = gate();
  let scoutAsked = 0;
  const route: Answer = async (req) => {
    if (req.messages.some((message) => message.role === "user" && textOf(message).includes(SCOUT_BRIEF))) {
      scoutAsked += 1;
      if (scoutAsked === 1) return { pieces: [{ call: "world_query", args: {}, id: "q-1" }] };
      if (scoutAsked === 2 && !held.isOpen) await held.opened;
      return { pieces: [{ text: "The hall is north, past the stair." }] };
    }
    if (req.messages.some((message) => message.role === "toolResult" && message.toolName === "delegate")) return REPLY;
    return { pieces: [{ call: "delegate", args: { agent: "scout", brief: SCOUT_BRIEF }, id: "d-1" }] };
  };
  const s = await stage({ config: CONFIG, tools: counted().tools, files: { ".agents/warden.md": WARDEN, ".agents/scout.md": SCOUT }, answers: Array.from({ length: 8 }, () => route) });
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "warden" }), new WatchedSink(s.clock), stop.signal);
  await s.trace.seen(() => s.trace.of("call_started").filter((record) => record.agent?.definition === "scout").length === 2);
  stop.abort();
  expect((await turn).outcome.status).toBe("stopped");
  held.open();
  const before = s.model.requests.length;

  const { outcome } = await s.turn(request("t1", { lead: "warden", resume: {} }));

  expect(outcome).toMatchObject({ status: "released", reply: "The hall is dark.", resumed: { after: "stopped" } });
  // The scout went on from its own work: what its call found was in its request, and it was not asked to look again.
  const scout = s.model.requests[before]!.messages;
  expect(scout.some((message) => message.role === "toolResult" && textOf(message) === "The hall is north.")).toBe(true);
  expect(s.trace.of("agent_started").filter((record) => record.agent?.id === "scout-1").map((record) => record.event.resumed)).toEqual([undefined, true]);
  expect(s.trace.of("resumed").find((record) => "run" in record.event)?.event).toMatchObject({ agents: [expect.any(String), "scout-1"] });
  // The lead's call went on where it stood: its answer is the scout's, and it is not told of a call cut off.
  const lead = s.model.requests[before + 1]!.messages;
  expect(lead.find((message) => message.role === "toolResult" && message.toolName === "delegate")?.content).toEqual([expect.objectContaining({ text: expect.stringContaining("The hall is north, past the stair.") })]);
  expect(lastText(lead)).not.toContain("answered as cut off");
});

const BOSS = "---\nname: boss\ndescription: Fixture keeper of the lighthouse's log.\nmodel: default\ntools: [task]\n---\nFixture boss: you split the log among pieces, then answer between <reply> and </reply>.\n";
const BATCHES = ["the north lamp", "the south lamp", "the fog bell"];

test("a turn stopped while some of its task's pieces had ended goes on, on a seat or off one: its stopped task is answered as cut off, and asking again completes every piece", async () => {
  const held = gate();
  const asked = [0, 0, 0];
  /** The batch a request is a piece of, counted from 1; 0 for the lead. */
  const batchOf = (messages: readonly { role: string; content: unknown }[]): number => BATCHES.findIndex((_, at) => messages.some((message) => message.role === "user" && textOf(message).includes(`Batch ${at + 1}:`))) + 1;
  const route: Answer = async (req) => {
    const batch = batchOf(req.messages);
    if (batch === 0) {
      const answered = req.messages.some((message) => message.role === "toolResult" && message.toolName === "task" && !message.isError);
      if (answered) return { pieces: [{ text: "<reply>Every lamp is logged.</reply>" }] };
      const again = req.messages.some((message) => message.role === "toolResult" && message.toolName === "task");
      return { pieces: [{ call: "task", args: { pieces: BATCHES.map((entry, at) => ({ brief: `Batch ${at + 1}: log ${entry}.`, name: `batch ${at + 1}` })) }, id: again ? "t-2" : "t-1" }] };
    }
    asked[batch - 1]! += 1;
    if (batch === 3 && !held.isOpen) await held.opened;
    return { pieces: [{ text: `Batch ${batch} logged.` }] };
  };
  const s = await stage({ config: CONFIG, files: { ".agents/boss.md": BOSS }, answers: Array.from({ length: 12 }, () => route) });
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "boss" }), new WatchedSink(s.clock), stop.signal);
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.event.status === "done").length >= 2 && asked[2] === 1);
  stop.abort();
  expect((await turn).outcome.status).toBe("stopped");
  held.open();
  expect(asked).toEqual([1, 1, 1]);

  const { outcome } = await s.turn(request("t1", { lead: "boss", resume: {} }));
  expect(outcome).toMatchObject({ status: "released", reply: "Every lamp is logged.", resumed: { after: "stopped" } });
  expect(asked).toEqual([2, 2, 2]);
  const answer = s.trace.of("tool_ended").find((record) => record.event.callId === "t-2")?.event.result;
  const text = answer === undefined ? "" : textOf(answer);
  for (const at of [1, 2, 3]) expect(text).toContain(`Batch ${at} logged.`);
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

test("going back to a point, an answer counted before it keeps the size it was first counted at, though the connection's ratio moved since", async () => {
  const clerk = "---\nname: clerk\ndescription: Fixture clerk of the hall.\nmodel: default\ntools: [ledger]\n---\nFixture clerk: you read the ledger, then answer between <reply> and </reply>.\n";
  const LEDGER = "Fixture ledger: the hall's lamps were trimmed at dusk, the stair swept at dawn. ".repeat(40);
  const tools = { ledger: { tier: "read" as const, description: "Fixture: reads the ledger.", run: async () => said(LEDGER) } };
  /** A call whose provider counts a token for every `per` characters sent, so the connection's ratio is heard at `per`. */
  const at = (per: number, id: string): Answer => (req) => ({ pieces: [{ call: "ledger", args: {}, id }], usage: { input: Math.ceil(JSON.stringify(req.messages).length / per), output: 5 } });
  const s = await stage({ config: CONFIG, tools, files: { ".agents/clerk.md": clerk }, answers: [at(6, "l-1"), at(1, "l-2"), REFUSED, REPLY] });
  // What the lead's window kept in its conversation's record, read once nothing holds the chat's database: the stage started again over it.
  const sizes = async (): Promise<Record<string, number>> => {
    await s.restart(true);
    const [file] = [...new Bun.Glob("files/chats/*/*/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
    const seat = await Seat.open({ file: file!, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
    try {
      const conversation = await seat.find(request("t1").scope.session, seat.own);
      return (conversation === undefined ? undefined : (await seat.windowKept(conversation, undefined, seat.own))?.sizes) ?? {};
    } finally {
      await seat.close();
    }
  };
  await s.turn(request("t1", { lead: "clerk" }));
  // Counted at the next request after it came, at the ratio heard then; the next call's report moves the ratio.
  const first = (await sizes())["call:l-1"];
  expect(first).toBeGreaterThan(0);
  expect((await s.turn(request("t1", { lead: "clerk", resume: { from: 1 } }))).outcome.status).toBe("released");
  expect((await sizes())["call:l-1"]).toBe(first!);
});

test("a sub-agent gone on with that is past its room is not made again, and the lead's call is answered with the sizes, as a new one's would be", async () => {
  const held = gate();
  let scoutAsked = 0;
  const tools = counted().tools;
  const route: Answer = async (req) => {
    if (req.messages.some((message) => message.role === "user" && textOf(message).includes(SCOUT_BRIEF))) {
      scoutAsked += 1;
      if (scoutAsked === 1) return { pieces: [{ call: "world_query", args: {}, id: "q-1" }] };
      if (scoutAsked === 2 && !held.isOpen) await held.opened;
      return { pieces: [{ text: "The hall is north, past the stair." }] };
    }
    if (req.messages.some((message) => message.role === "toolResult" && message.toolName === "delegate")) return REPLY;
    return { pieces: [{ call: "delegate", args: { agent: "scout", brief: SCOUT_BRIEF }, id: "d-1" }] };
  };
  const s = await stage({ config: CONFIG, tools, files: { ".agents/warden.md": WARDEN, ".agents/scout.md": SCOUT }, answers: Array.from({ length: 8 }, () => route) });
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "warden" }), new WatchedSink(s.clock), stop.signal);
  await s.trace.seen(() => s.trace.of("call_started").filter((record) => record.agent?.definition === "scout").length === 2);
  stop.abort();
  expect((await turn).outcome.status).toBe("stopped");
  held.open();
  // A room smaller than the scout's first request, its opening and its brief.
  await Bun.write(`${s.dir}/files/config.yml`, `${CONFIG}compaction:\n  reserveTokens: 63950\n`);
  const before = s.model.requests.length;

  await s.turn(request("t1", { lead: "warden", resume: {} }));

  expect(s.trace.of("agent_started").filter((record) => record.agent?.id === "scout-1").map((record) => record.event.resumed)).toEqual([undefined]);
  // The lead's call answered with the sizes: what its work holds from then on (summarized at once, the lead itself past so small a room).
  const sent = s.model.requests.slice(before).flatMap((one) => one.messages.map((message) => textOf(message))).join("\n");
  expect(sent).toContain("scout was not started");
  expect(sent).toContain("has room for 50");
});
