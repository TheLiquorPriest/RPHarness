// Resumable watches, paginated transcripts, task graph updates, and durable run/turn trace
// records across drops and restarts (RPH 4.95). Everything here is invented.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ConversationEntryRecord, ConversationLiveState, ConversationViewSnapshot, LiveItem, TaskGraphSnapshot, TraceRecord, WatchSubscription } from "../../src/contract";
import { gate } from "../../src/testing/rig";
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
