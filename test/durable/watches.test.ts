// Resumable watches, paginated transcripts, task graph updates, and durable run/turn trace
// records across drops and restarts (RPH 4.95). Everything here is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ConversationEntryRecord, ConversationLiveState, ConversationViewSnapshot, LiveItem, TaskGraphSnapshot, TraceRecord, WatchSubscription } from "../../src/contract";
import { type Answer, gate } from "../../src/testing/rig";
import { all, whose } from "../standing/support";
import { CHARACTER, CHAT, request, said, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD_WITH_PROBE = [
  "---",
  "name: lead",
  "description: Fixture lead with probe.",
  "model: default",
  "tools: [probe]",
  "given:",
  "  - briefing",
  "---",
  "Fixture lead: call tools when inspecting the lighthouse.",
].join("\n");

function waitUntil(check: () => boolean, label: string, timeoutMs = 1500): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = setInterval(() => {
      if (check()) {
        clearInterval(poll);
        resolve();
      } else if (Date.now() > deadline) {
        clearInterval(poll);
        reject(new Error(`Timed out waiting for: ${label}`));
      }
    }, 10);
  });
}

function withTimeout<T>(promise: Promise<T>, label: string, ms = 1500): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Timed out at step: ${label}`)), ms)),
  ]);
}

describe("harness.watches", () => {
  test("live, late and resumed watches agree on parallel helpers while one still needs approval", async () => {
    let asked = "";
    let dispatched = false;
    let started = false;
    const pieces = ["East", "West", "North"].map((name) => ({ name, brief: `Inspect ${name}` }));
    const answer: Answer = (r) => {
      if (whose(r).includes("Chief fixture.")) {
        if (dispatched) return { pieces: [{ text: "<reply>Ready.</reply>" }] };
        dispatched = true;
        return { pieces: [{ call: "say", args: { to: "@gm", text: "Inspect.", wait: true }, id: "dispatch" }] };
      }
      if (whose(r).includes("GM fixture.")) {
        if (started) return { pieces: [{ text: "Checks ended." }] };
        started = true;
        return { pieces: [{ call: "task", args: { agent: "scribe", pieces }, id: "checks" }] };
      }
      if (all(r).includes("Inspect West")) return { pieces: [], end: { error: "Fixture failure." } };
      if (all(r).includes("Inspect North")) {
        if (asked) return { pieces: [{ text: "North marked." }] };
        return { pieces: [{ thinking: "Private notes." }, { call: "mark", args: {}, id: "mark-north" }] };
      }
      const signature = JSON.stringify({ type: "reasoning", summary: [{ type: "summary_text", text: "Checked the east door." }], content: [{ type: "reasoning_text", text: "Private content." }] });
      return { pieces: [{ thinking: "Private notes.", signature }, { text: "East clear." }] };
    };
    const s = (open = await stage({
      durable: true,
      config: "calls:\n  retries: 0\n",
      speaks: { api: "openai-codex-responses", compat: {} },
      files: {
        ".agents/chief.md": "---\nname: chief\ndescription: Fixture.\nmodel: default\ntools: [say]\n---\nChief fixture.",
        ".agents/gm.md": "---\nname: gm\ndescription: Fixture.\nmodel: default\nstanding: true\ntools: [task]\n---\nGM fixture.",
        ".agents/scribe.md": "---\nname: scribe\ndescription: Fixture.\nmodel: default\ntools: [mark]\n---\nScribe fixture.",
      },
      tools: { mark: { tier: "write", lane: "ledger", description: "Fixture mark.", run: async () => said("Marked.") } },
      approvals: {
        permission: async () => "confirm",
        asked: async (_, ask) => { asked = ask.id; },
        settled: async () => {},
      },
      answers: Array(10).fill(answer),
    }));
    const scope = { user: USER, chat: CHAT, turn: "t1" };
    const live: TraceRecord[] = [];
    const collect = (records: TraceRecord[]) => (item: LiveItem) => {
      if (item.type === "event") records.push(item.record);
    };
    const watch = await s.harness.watches.watchTrace({ user: USER }, collect(live));
    const playing = s.turn(request(scope.turn, { lead: "chief" }));
    await waitUntil(() => asked !== "" && live.some((r) => r.event.kind === "approval_asked") && live.filter((r) => r.event.kind === "agent_ended").length === 2, "two helpers ended and one held");
    s.clock.advance(1250);

    // All runs started at the same instant. A seq on the second run cannot order it before its caller.
    const parent = live.find((r) => r.event.kind === "tool_started" && r.event.tool === "task")!;
    const dispatch = live.find((r) => r.event.kind === "tool_started" && r.event.tool === "say")!;
    expect(dispatch.run).not.toBe(parent.run);
    expect(dispatch.event).toMatchObject({ args: { to: "@gm", wait: true } });
    expect(parent.event).toMatchObject({ callId: "checks", args: { agent: "scribe", pieces } });
    expect(s.clock.now() - parent.at).toBe(1250);
    const helpers = live.filter((r) => r.event.kind === "agent_started" && r.agent?.definition === "scribe");
    expect(new Set(helpers.map((r) => r.agent!.id)).size).toBe(3);
    for (const helper of helpers) expect(helper.parent).toEqual({ run: parent.run, agent: parent.agent!.id, call: "checks" });
    const east = live.find((r) => r.event.kind === "call_ended" && r.event.text === "East clear.")!;
    const west = live.find((r) => r.event.kind === "call_failed")!;
    const north = live.find((r) => r.event.kind === "approval_asked")!;
    expect(east.event).toMatchObject({ thinkingSummary: "Checked the east door." });
    expect(north.event).toMatchObject({ tool: "mark", callId: "mark-north" });
    const endOf = (agent: TraceRecord) => live.find((r) => r.run === agent.run && r.agent?.id === agent.agent?.id && r.event.kind === "agent_ended")?.event;
    expect(endOf(east)).toMatchObject({ status: "done" });
    expect(endOf(west)).toMatchObject({ status: "failed" });
    expect(endOf(north)).toBeUndefined();
    expect(endOf(parent)).toBeUndefined();
    expect(live.some((r) => r.event.kind === "approval_answered")).toBe(false);
    expect(live.filter((r) => r.event.kind === "call_ended" && r.event.thinkingSummary !== undefined)).toEqual([east]);

    const late: TraceRecord[] = [];
    const lateWatch = await s.harness.watches.watchTrace({ user: USER }, collect(late));
    expect(late).toEqual(live);
    expect(await s.harness.watches.turnRecords(scope)).toEqual(live);
    const split = live.indexOf(parent) + 1;
    const after = Object.fromEntries(live.slice(0, split).map((r) => [r.run, r.seq]));
    const resumed: TraceRecord[] = [];
    const resumedWatch = await s.harness.watches.watchTrace({ user: USER, after }, collect(resumed));
    expect(resumed).toEqual(live.slice(split));

    expect(await s.harness.approvals.answer(USER, asked, { go: true })).toEqual({ answered: true });
    expect((await playing).outcome.status).toBe("released");
    await waitUntil(() => resumed.some((r) => r.event.kind === "turn_settled"), "settled after approval");
    await Promise.all([watch.close(), lateWatch.close(), resumedWatch.close()]);
    expect(late).toEqual(live);
    expect(resumed).toEqual(live.slice(split));
    expect(endOf(north)).toMatchObject({ status: "done" });
    const answered = live.find((r) => r.event.kind === "approval_answered")!;
    expect(answered.at - north.at).toBe(1250);
    expect(answered.event).toMatchObject({ callId: "mark-north" });
    expect(live.find((r) => r.event.kind === "tool_ended" && r.event.callId === "mark-north")?.event).toMatchObject({ result: { content: [{ type: "text", text: "Marked." }] } });

    const reader = await s.restart("read");
    expect(await reader.watches.turnRecords(scope)).toEqual(live);
    expect(await reader.watches.runRecords(USER, { chat: CHAT, run: parent.run })).toEqual(live.filter((r) => r.run === parent.run));
    const kept = await reader.watches.turnRecords(scope, { traffic: false });
    expect(kept.some((r) => "thinkingSummary" in r.event)).toBe(false);
    const tail: TraceRecord[] = [];
    const replay = await reader.watches.watchTrace({ ...scope, after }, collect(tail));
    expect(tail).toEqual(resumed);
    await replay.close();
  });

  test("a talk twice taken up keeps the finished helpers, one question and one answer in order even when the clock goes back", async () => {
    const scope = { user: USER, chat: CHAT, session: "talk-checks" };
    const told: string[] = [];
    let written = 0;
    let sent = false;
    const answer: Answer = (r) => {
      if (whose(r).includes("Chief fixture.")) {
        if (sent) return { pieces: [{ text: "Ready." }] };
        sent = true;
        const pieces = ["East", "West", "North"].map((name) => ({ brief: `Inspect ${name}` }));
        return { pieces: [{ call: "task", args: { agent: "scribe", pieces }, id: "checks" }] };
      }
      if (all(r).includes("Inspect West")) return { pieces: [], end: { error: "Fixture failure." } };
      if (all(r).includes("Inspect North")) return written ? { pieces: [{ text: "North marked." }] } : { pieces: [{ call: "mark", args: {}, id: "write" }] };
      return { pieces: [{ text: "East clear." }] };
    };
    const s = (open = await stage({
      durable: true,
      config: "calls:\n  retries: 0\n",
      files: {
        ".agents/chief.md": "---\nname: chief\ndescription: Fixture.\nmodel: default\ntools: [task]\n---\nChief fixture.",
        ".agents/scribe.md": "---\nname: scribe\ndescription: Fixture.\nmodel: default\ntools: [mark]\n---\nScribe fixture.",
      },
      tools: { mark: { tier: "write", lane: "ledger", description: "Fixture mark.", run: async () => { written++; return said("Marked."); } } },
      approvals: {
        permission: async () => "confirm",
        asked: async (_, ask) => { told.push(ask.id); },
        settled: async () => {},
      },
      answers: Array(12).fill(answer),
    }));
    s.clock.advance(2000);
    const start = () => s.harness.talk!(scope, "chief", "Inspect.", new WatchedSink());
    const observed: TraceRecord[] = [];
    const collect = (item: LiveItem) => {
      if (item.type === "event") observed.push(item.record);
    };
    await s.harness.watches.watchTrace(scope, collect);
    const first = start();
    await waitUntil(() => s.trace.of("approval_asked").length === 1 && s.trace.of("agent_ended").length === 2, "two finished helpers");
    const finished = s.trace.of("agent_ended");
    expect(finished.map((r) => r.event.status).sort()).toEqual(["done", "failed"]);
    const original = s.trace.of("approval_asked")[0]!;
    const question = told[0]!;
    expect(original.event.question).toBe(question);
    // Closing the seat under parked work can tell the live port it broke off after the last
    // durable commit. Compare every record through the park; account for those endings separately.
    const parked = new Map<string, number>();
    const closeParked = async (run: string) => {
      const live = s.trace.records.filter((r) => r.run === run);
      expect(await s.harness.watches.runRecords(USER, { chat: CHAT, run })).toEqual(live);
      parked.set(run, live.at(-1)!.seq);
      await s.restart(true);
    };
    await closeParked(original.run);
    await first;
    await s.harness.watches.watchTrace({ ...scope, after: { [original.run]: s.trace.records.at(-1)!.seq } }, collect);
    const second = start();
    await waitUntil(() => s.trace.of("approval_asked").length === 2, "first re-telling");
    await closeParked(s.trace.of("approval_asked")[1]!.run);
    await second;
    const going = start();
    await waitUntil(() => s.trace.of("approval_asked").length === 3, "second re-telling");
    expect(told).toEqual([question, question, question]);
    const runs = s.trace.of("run_started").map((r) => r.run);
    expect(new Set(runs).size).toBe(3);
    const links = s.trace.of("resumed").filter((r) => "run" in r.event && r.event.run === "talk");
    expect(links.map((r) => r.run)).toEqual(runs.slice(1));
    for (const [i, link] of links.entries()) expect(link.event).toMatchObject({ after: "restart", agents: [link.agent!.id], previousRun: runs[i] });
    expect(s.trace.of("approval_asked").map((r) => [r.run, r.event.question])).toEqual(runs.map((run) => [run, question]));
    expect(s.trace.of("approval_answered")).toEqual([]);
    expect(written).toBe(0);
    const late: TraceRecord[] = [];
    const watch = await s.harness.watches.watchTrace(scope, (item) => {
      if (item.type === "event") late.push(item.record);
    });
    for (const [run, seq] of parked) {
      const live = s.trace.records.filter((r) => r.run === run);
      const committed = late.filter((r) => r.run === run);
      expect(observed.filter((r) => r.run === run)).toEqual(live);
      expect(committed.length).toBeGreaterThanOrEqual(seq);
      expect(committed).toEqual(live.slice(0, committed.length));
      const interrupted = live.slice(seq);
      expect(interrupted.map((r) => r.agent!.id).sort()).toEqual([original.agent!.id, original.parent!.agent].sort());
      for (const [index, ending] of interrupted.entries()) {
        expect(ending).toMatchObject({ run, seq: seq + index + 1, event: { kind: "agent_ended", status: "failed" } });
        expect(ending.parent).toEqual(ending.agent!.id === original.agent!.id ? original.parent : undefined);
      }
    }
    expect(late.filter((r) => r.event.kind === "approval_asked").map((r) => r.run)).toEqual(runs);
    const through = late.at(-1)!;
    const cursor = Object.fromEntries(late.map((r) => [r.run, r.seq]));
    const current = (r: TraceRecord) => r.run === through.run;
    expect(late.filter(current)).toEqual(s.trace.records.filter(current));
    s.clock.advance(-1250);
    expect(await s.harness.approvals.answer(USER, question, { go: true })).toEqual({ answered: true });
    await going;
    await waitUntil(() => late.at(-1)?.seq === s.trace.records.at(-1)?.seq, "completion on the live tail");
    await watch.close();
    expect(written).toBe(1);
    expect(s.trace.of("approval_answered").map((r) => [r.run, r.event.question])).toEqual([[through.run, question]]);
    expect(s.trace.of("tool_ended").filter((r) => r.event.callId === "write")).toHaveLength(1);
    for (const helper of finished) expect(s.trace.of("agent_started").filter((r) => r.agent!.id === helper.agent!.id)).toHaveLength(1);
    const run = late.filter(current);
    expect(run).toEqual(s.trace.records.filter(current));
    const reader = await s.restart("read");
    expect(run.at(-1)!.at).toBeLessThan(through.at);
    expect(await reader.watches.runRecords(USER, { chat: CHAT, run: through.run })).toEqual(run);
    const partial = { [through.run]: through.seq };
    for (const after of [undefined, cursor, partial]) {
      const replay: TraceRecord[] = [];
      const sub = await reader.watches.watchTrace({ ...scope, after }, (item) => {
        if (item.type === "event") replay.push(item.record);
      });
      await sub.close();
      const expected = late.filter((r) => r.seq > (after?.[r.run] ?? 0));
      if (after === partial) {
        // This cursor omits two writers and cuts out the third's previousRun link. Only
        // the order within each run can be checked when the clock moved back between them.
        expect(replay).toHaveLength(expected.length);
        for (const id of runs) expect(replay.filter((r) => r.run === id)).toEqual(expected.filter((r) => r.run === id));
      } else {
        expect(replay).toEqual(expected);
      }
    }
  });

  test("two talks in one chat can reuse the agent and tool call without sharing an approval", async () => {
    const told: string[] = [];
    const written: string[] = [];
    const s = (open = await stage({
      durable: true,
      files: { ".agents/chief.md": "---\nname: chief\ndescription: Fixture.\nmodel: default\ntools: [mark]\n---\nChief fixture." },
      tools: { mark: { tier: "write", lane: "ledger", description: "Fixture mark.", run: async (_, ctx) => { written.push(ctx.scope.session); return said("Marked."); } } },
      approvals: {
        permission: async () => "confirm",
        asked: async (_, ask) => { told.push(ask.id); },
        settled: async () => {},
      },
      answers: [
        { pieces: [{ call: "mark", args: {}, id: "write" }] },
        { pieces: [{ call: "mark", args: {}, id: "write" }] },
        { pieces: [{ text: "Marked." }] },
        { pieces: [{ text: "Declined." }] },
      ],
    }));
    const first = s.harness.talk!({ user: USER, chat: CHAT, session: "one" }, "chief", "Mark.", new WatchedSink());
    await waitUntil(() => s.trace.of("approval_asked").length === 1, "first question");
    const second = s.harness.talk!({ user: USER, chat: CHAT, session: "two" }, "chief", "Mark.", new WatchedSink());
    await waitUntil(() => s.trace.of("approval_asked").length === 2, "second question");
    const asks = s.trace.of("approval_asked");
    expect(asks[0]!.agent!.id).toBe(asks[1]!.agent!.id);
    expect(asks.map((r) => [r.event.callId, r.event.question])).toEqual([["write", told[0]], ["write", told[1]]]);
    expect(told[0]).not.toBe(told[1]);
    expect(await s.harness.approvals.answer(USER, told[1]!, { go: true })).toEqual({ answered: true });
    await second;
    expect(await s.harness.approvals.answer(USER, told[0]!, { go: false })).toEqual({ answered: true });
    await first;
    expect(written).toEqual(["two"]);
    expect(s.trace.of("approval_answered").map((r) => [r.scope.session, r.event.question])).toEqual([["two", told[1]], ["one", told[0]]]);
    expect(s.trace.of("resumed").filter((r) => "run" in r.event && r.event.run === "talk")).toEqual([]);
  });

  test("drops and resumes watchConversation and watchTrace mid-run with zero missed or duplicated entries and records", async () => {
    const inProbe1 = gate();
    const holdProbe1 = gate();
    const holdCall3 = gate();
    let probeCalls = 0;

    const s = (open = await stage({
      durable: true,
      files: { ".agents/lead.md": LEAD_WITH_PROBE },
      tools: {
        probe: {
          tier: "read",
          description: "Inspect a fixture target.",
          parameters: {
            type: "object",
            properties: { target: { type: "string" } },
            required: ["target"],
          },
          async run(input) {
            probeCalls += 1;
            const target = String((input as { target?: unknown }).target ?? "");
            if (probeCalls === 1) {
              inProbe1.open();
              await holdProbe1.opened;
            }
            return said(`inspected:${target}`);
          },
        },
      },
      answers: [
        {
          pieces: [
            { thinking: "Checking the main lamp first." },
            { text: "Opening the lamp housing." },
            { call: "probe", args: { target: "lamp" } },
          ],
        },
        {
          pieces: [
            { thinking: "Checking the foghorn next." },
            { text: "Testing the horn valve." },
            { call: "probe", args: { target: "horn" } },
          ],
        },
        {
          pieces: [
            { hold: holdCall3 },
            { thinking: "Summarizing both inspections." },
            { text: "<reply>Both lamp and horn are ready.</reply>" },
          ],
        },
      ],
    }));

    const sink = new WatchedSink(s.clock);
    const turnPromise = s.turn(request("t1", { lead: "lead" }), sink);

    await s.trace.seen((r) => r.event.kind === "run_started");
    const runId = s.trace.records.find((r) => r.event.kind === "run_started")!.run;

    const tracePhase1: TraceRecord[] = [];
    const traceSub1 = await withTimeout(
      s.harness.watches.watchTrace(
        { user: USER, chat: CHAT, session: "s1", turn: "t1", run: runId },
        (item: LiveItem) => {
          if (item.type === "event") tracePhase1.push(item.record);
        },
      ),
      "watchTrace 1",
    );

    await withTimeout(s.trace.seen((r) => r.event.kind === "agent_started"), "agent_started");
    const convViews1: ConversationViewSnapshot[] = [];
    const convEntriesSeen = new Map<number, ConversationEntryRecord>();

    const convSub1 = await withTimeout(
      s.harness.watches.watchConversation(
        { user: USER, chat: CHAT, session: "s1", run: runId, agent: "lead" },
        (view) => {
          convViews1.push(view);
          for (const entry of view.entries) convEntriesSeen.set(entry.id, entry);
        },
      ),
      "watchConversation 1",
    );

    await withTimeout(inProbe1.opened, "inProbe1.opened");
    await waitUntil(
      () =>
        tracePhase1.some((r) => r.event.kind === "tool_started" && r.event.tool === "probe") &&
        convEntriesSeen.size >= 2,
      "initial conversation entries and probe #1 tool_started",
    );

    const lastEntryIdBeforeDrop = Math.max(...convEntriesSeen.keys());
    const lastSeqBeforeDrop = Math.max(...tracePhase1.map((r) => r.seq));
    const phase1ConvIds = [...convEntriesSeen.keys()].sort((a, b) => a - b);

    // Drop both watches while tool #1 is still in flight.
    await withTimeout(convSub1.stop(), "convSub1.stop");
    await withTimeout(traceSub1.stop(), "traceSub1.stop");

    // Advance tool #1 -> call #2 -> tool #2 -> hold inside call #3.
    holdProbe1.open();
    await withTimeout(s.trace.seen((r) => r.run === runId && r.event.kind === "call_started" && r.event.call === 3), "call 3 started");
    await withTimeout(s.trace.seen((r) => r.run === runId && r.event.kind === "tool_ended"), "tool_ended");

    // Resume both watches from their durable cursors while call #3 is held.
    const convEntriesPhase2: ConversationEntryRecord[] = [];
    const tracePhase2: TraceRecord[] = [];

    const convSub2 = await withTimeout(
      s.harness.watches.watchConversation(
        { user: USER, chat: CHAT, session: "s1", run: runId, agent: "lead" },
        (view) => {
          for (const entry of view.entries) {
            if (!convEntriesPhase2.some((existing) => existing.id === entry.id)) {
              convEntriesPhase2.push(entry);
            }
          }
        },
        { window: { from: lastEntryIdBeforeDrop + 1 } },
      ),
      "watchConversation 2",
    );

    const traceSub2 = await withTimeout(
      s.harness.watches.watchTrace(
        { user: USER, chat: CHAT, session: "s1", turn: "t1", run: runId, after: { [runId]: lastSeqBeforeDrop } },
        (item: LiveItem) => {
          if (item.type === "event") tracePhase2.push(item.record);
        },
      ),
      "watchTrace 2",
    );

    holdCall3.open();
    const { outcome } = await withTimeout(turnPromise, "turnPromise");
    expect(outcome.status).toBe("released");

    await waitUntil(
      () =>
        tracePhase2.some((r) => r.event.kind === "run_ended") &&
        convEntriesPhase2.length > 0,
      "resumed watches receiving through run_ended",
    );

    await convSub2.close();
    await traceSub2.close();

    // Conversation entries from phase 1 + phase 2 must have zero overlap and zero missed entries.
    const phase2ConvIds = convEntriesPhase2.map((e) => e.id).sort((a, b) => a - b);
    expect(phase2ConvIds.length).toBeGreaterThan(0);
    expect(Math.min(...phase2ConvIds)).toBeGreaterThan(lastEntryIdBeforeDrop);
    const combinedConvIds = [...phase1ConvIds, ...phase2ConvIds];
    expect(new Set(combinedConvIds).size).toBe(combinedConvIds.length);
    const fullTranscript = await s.harness.watches.transcript(
      { user: USER, chat: CHAT, session: "s1", run: runId, agent: "lead" },
      { limit: 200, order: "ascending" },
    );
    expect(combinedConvIds).toEqual(fullTranscript.entries.map((e) => e.id));

    // Trace records from phase 1 + phase 2 must cover seq 1..N contiguously with zero duplicates.
    const combinedTrace = [...tracePhase1, ...tracePhase2];
    const combinedSeqs = combinedTrace.map((r) => r.seq);
    expect(combinedSeqs[0]).toBe(1);
    expect(new Set(combinedSeqs).size).toBe(combinedSeqs.length);
    for (let i = 1; i < combinedSeqs.length; i++) {
      expect(combinedSeqs[i]).toBe(combinedSeqs[i - 1]! + 1);
    }
    const storedRunRecords = await s.harness.watches.runRecords(USER, { chat: CHAT, session: "s1", run: runId });
    expect(combinedTrace.map((r) => r.seq)).toEqual(storedRunRecords.map((r) => r.seq));
    expect(combinedTrace.at(-1)?.event.kind).toBe("run_ended");
  });

  test("watchLive and watchTaskGraph observe live generation, tool execution, and idle settle", async () => {
    const callHold = gate();
    const callEntered = gate();
    const toolEntered = gate();
    const toolHold = gate();

    const s = (open = await stage({
      durable: true,
      files: { ".agents/lead.md": LEAD_WITH_PROBE },
      tools: {
        probe: {
          tier: "read",
          description: "Inspect a fixture target.",
          parameters: {
            type: "object",
            properties: { target: { type: "string" } },
          },
          async run(input) {
            toolEntered.open();
            await toolHold.opened;
            return said(`live:${String((input as { target?: unknown }).target ?? "")}`);
          },
        },
      },
      answers: [
        {
          pieces: [
            { text: "Halfway through " },
            { hold: callHold },
            { text: "reading the gauge." },
            { call: "probe", args: { target: "gauge" } },
          ],
        },
        {
          pieces: [{ text: "<reply>Gauge pressure nominal.</reply>" }],
        },
      ],
      async modelAsked(count) {
        if (count === 1) callEntered.open();
      },
    }));

    const sink = new WatchedSink(s.clock);
    const turnPromise = s.turn(request("t1", { lead: "lead" }), sink);

    await s.trace.seen((r) => r.event.kind === "agent_started");
    const runId = s.trace.records.find((r) => r.event.kind === "run_started")!.run;

    const liveStates: ConversationLiveState[] = [];
    const graphSnapshots: TaskGraphSnapshot[] = [];

    const liveSub: WatchSubscription = await s.harness.watches.watchLive(
      { user: USER, chat: CHAT, session: "s1", run: runId, agent: "lead" },
      (state) => liveStates.push(state),
    );
    const graphSub: WatchSubscription = await s.harness.watches.watchTaskGraph(
      { user: USER, chat: CHAT },
      (graph) => graphSnapshots.push(graph),
    );

    await callEntered.opened;
    await waitUntil(
      () =>
        liveStates.some((st) => st.generation !== undefined || st.run !== undefined) &&
        graphSnapshots.some((g) => Object.keys(g.tasks).length > 0),
      "watchLive and watchTaskGraph active generation snapshot",
    );

    const activeGraphDuringCall = graphSnapshots.find((g) => Object.keys(g.tasks).length > 0)!;
    expect(Object.keys(activeGraphDuringCall.tasks).length).toBeGreaterThan(0);

    // Let the first model call finish into the tool call and hold inside probe.
    callHold.open();
    await toolEntered.opened;

    await waitUntil(
      () =>
        graphSnapshots.some((g) =>
          Object.values(g.tasks).some((task) => task.kind === "pi.tool" || task.kind === "pi.generation"),
        ),
      "watchTaskGraph tool/generation nodes",
    );

    // Finish tool & final reply.
    toolHold.open();
    const { outcome } = await turnPromise;
    expect(outcome.status).toBe("released");

    await waitUntil(
      () => {
        const last = liveStates.at(-1);
        return last !== undefined && last.run === undefined && last.generation === undefined;
      },
      "watchLive settled at idle",
    );

    expect(liveStates.some((st) => st.run !== undefined)).toBe(true);
    expect(liveStates.at(-1)?.run).toBeUndefined();
    expect(liveStates.at(-1)?.generation).toBeUndefined();

    await liveSub.stop();
    await graphSub.stop();
  });

  test("transcript pages by (run, agent) handle with limit, cursor, and kinds without filesystem transcripts", async () => {
    const s = (open = await stage({
      durable: true,
      files: { ".agents/lead.md": LEAD_WITH_PROBE },
      tools: {
        probe: {
          tier: "read",
          description: "Inspect a fixture target.",
          parameters: {
            type: "object",
            properties: { target: { type: "string" } },
          },
          async run(input) {
            return said(`check:${String((input as { target?: unknown }).target ?? "")}`);
          },
        },
      },
      answers: [
        { pieces: [{ text: "Step one." }, { call: "probe", args: { target: "one" } }] },
        { pieces: [{ text: "Step two." }, { call: "probe", args: { target: "two" } }] },
        { pieces: [{ text: "<reply>All steps checked.</reply>" }] },
      ],
    }));

    const { outcome } = await s.turn(request("t1", { lead: "lead" }));
    expect(outcome.status).toBe("released");

    const runId = s.trace.records.find((r) => r.event.kind === "run_started")!.run;
    const allEntries: ConversationEntryRecord[] = [];
    let cursor: string | undefined;
    let pageCount = 0;

    do {
      const page = await s.harness.watches.transcript(
        { user: USER, chat: CHAT, session: "s1", run: runId, agent: "lead" },
        { limit: 2, order: "ascending", ...(cursor !== undefined ? { cursor } : {}) },
      );
      pageCount += 1;
      expect(page.conversation).toBeDefined();
      expect(page.entries.length).toBeLessThanOrEqual(2);
      allEntries.push(...page.entries);
      cursor = page.next;
    } while (cursor !== undefined);

    expect(pageCount).toBeGreaterThanOrEqual(2);
    expect(allEntries.length).toBeGreaterThanOrEqual(5);
    const ids = allEntries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i]!).toBeGreaterThan(ids[i - 1]!);
    }

    // Kinds filtering & descending order.
    const messageOnly = await s.harness.watches.transcript(
      { user: USER, chat: CHAT, session: "s1", run: runId, agent: "lead" },
      { kinds: ["pi.assistant"], order: "descending", limit: 20 },
    );
    expect(messageOnly.entries.length).toBeGreaterThan(0);
    expect(messageOnly.entries.every((e) => e.kind === "pi.assistant")).toBe(true);

    // No filesystem transcript file is required or written by this API.
    expect(existsSync(join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "transcripts"))).toBe(false);
  });

  test("runRecords and turnRecords survive across writable and readOnly restarts with traffic and kept modes", async () => {
    const s = (open = await stage({
      durable: true,
      files: { ".agents/lead.md": LEAD_WITH_PROBE },
      tools: {
        probe: {
          tier: "read",
          description: "Inspect a fixture target.",
          parameters: {
            type: "object",
            properties: { target: { type: "string" } },
          },
          async run(input) {
            return said(`found:${String((input as { target?: unknown }).target ?? "")}`);
          },
        },
      },
      answers: [
        {
          pieces: [
            { thinking: "Secret lighthouse thought." },
            { text: "Probing the bell." },
            { call: "probe", args: { target: "bell" } },
          ],
        },
        {
          pieces: [
            { thinking: "Finalizing the log entry." },
            { text: "<reply>The bell is clear.</reply>" },
          ],
        },
      ],
    }));

    const { outcome } = await s.turn(request("t1", { lead: "lead" }));
    expect(outcome.status).toBe("released");

    const liveRecords = s.trace.records;
    const runId = liveRecords.find((r) => r.event.kind === "run_started")!.run;

    // Verify expected harness & traffic events ran originally.
    expect(liveRecords.some((r) => r.event.kind === "run_started")).toBe(true);
    expect(liveRecords.some((r) => r.event.kind === "agent_started")).toBe(true);
    expect(liveRecords.some((r) => r.event.kind === "run_ended")).toBe(true);

    // Restart as a fresh writable process.
    const writable2 = await s.restart(true);
    const w2Run = await writable2.watches.runRecords(USER, { chat: CHAT, session: "s1", run: runId });
    expect(w2Run.map((r) => r.seq)).toEqual(liveRecords.filter((r) => r.run === runId).map((r) => r.seq));

    // Restart as a readOnly viewer process.
    const reader = await s.restart("read");
    const roRunFull = await reader.watches.runRecords(USER, { chat: CHAT, session: "s1", run: runId }, { traffic: true });
    const roTurnFull = await reader.watches.turnRecords({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, { traffic: true });
    const roRunKept = await reader.watches.runRecords(USER, { chat: CHAT, session: "s1", run: runId }, { traffic: false });
    const roTurnKept = await reader.watches.turnRecords({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, { traffic: false });

    expect(roTurnFull.length).toBeGreaterThanOrEqual(roRunFull.length);
    expect(roTurnFull.map((r) => r.event.kind)).toEqual(liveRecords.map((r) => r.event.kind));
    expect(roRunFull.map((r) => r.event.kind)).toEqual(liveRecords.filter((r) => r.run === runId).map((r) => r.event.kind));

    // Full traffic preserves text, thinking, toolCalls.args, tool_started.args, tool_ended.result.content, and harness events.
    const firstCallEnded = roRunFull.find((r) => r.event.kind === "call_ended")!;
    if (firstCallEnded.event.kind !== "call_ended") throw new Error("unreachable");
    expect(firstCallEnded.event.text).toContain("Probing the bell.");
    expect(firstCallEnded.event.thinking).toContain("Secret lighthouse thought.");
    expect(firstCallEnded.event.toolCalls[0]?.args).toEqual({ target: "bell" });

    const toolStarted = roRunFull.find((r) => r.event.kind === "tool_started")!;
    if (toolStarted.event.kind !== "tool_started") throw new Error("unreachable");
    expect(toolStarted.event.args).toEqual({ target: "bell" });

    const toolEnded = roRunFull.find((r) => r.event.kind === "tool_ended")!;
    if (toolEnded.event.kind !== "tool_ended") throw new Error("unreachable");
    expect(toolEnded.event.result.content).toEqual([{ type: "text", text: "found:bell" }]);

    // Kept (traffic: false) clears heavy traffic fields cleanly while preserving event sequence and metadata.
    expect(roRunKept.length).toBe(roRunFull.length);
    expect(roTurnKept.length).toBe(roTurnFull.length);

    const keptCallEnded = roRunKept.find((r) => r.event.kind === "call_ended")!;
    if (keptCallEnded.event.kind !== "call_ended") throw new Error("unreachable");
    expect(keptCallEnded.event.text).toBe("");
    expect(keptCallEnded.event.thinking).toBeUndefined();
    expect(keptCallEnded.event.toolCalls[0]?.args).toBeNull();

    const keptToolStarted = roRunKept.find((r) => r.event.kind === "tool_started")!;
    if (keptToolStarted.event.kind !== "tool_started") throw new Error("unreachable");
    expect(keptToolStarted.event.args).toBeNull();

    const keptToolEnded = roRunKept.find((r) => r.event.kind === "tool_ended")!;
    if (keptToolEnded.event.kind !== "tool_ended") throw new Error("unreachable");
    expect(keptToolEnded.event.result.content).toEqual([]);
    expect(keptToolEnded.event.result.reports).toBeUndefined();
    expect(keptToolEnded.event.result.error).toBeUndefined();

    // Resumable watchTrace in readOnly mode replays committed tail records from cursor.
    const replayed: TraceRecord[] = [];
    const replaySub = await reader.watches.watchTrace(
      { user: USER, chat: CHAT, session: "s1", turn: "t1", run: runId, after: { [runId]: 2 } },
      (item) => {
        if (item.type === "event") replayed.push(item.record);
      },
    );
    await waitUntil(() => replayed.length === roRunFull.length - 2, "readOnly trace replay after seq 2");
    expect(replayed.map((r) => r.seq)).toEqual(roRunFull.filter((r) => r.seq > 2).map((r) => r.seq));
    await replaySub.stop();
  });
});
