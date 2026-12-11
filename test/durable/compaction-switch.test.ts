// Pi Durable compaction switch (4.86, Q2, Q5, Q6, Q9, Q10, Q11, Q12, Q13):
// background compaction & stale unplaced reporting, keepRecentShare clamping via modelOverrides,
// fork-based save without double-counting, piece memoization across restarts, uncompacted runs,
// codemode nested calls excluded from summaries, and clean provider-refused termination when an
// asked overflow compaction places no summary and rescue made no room. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationRecord } from "@earendil-works/pi-durable";
import type { JsonValue, SwitchesPort } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { keepRecentFor, Summarizer } from "../../src/sessions/compact";
import { CODEMODE_SWITCH } from "../../src/tools/codemode";
import { RunTrace } from "../../src/loop/trace";
import { FakeClock, TraceRecorder } from "../loop/support";
import { gate, type Reply } from "../../src/testing/rig";
import { call, REPLY } from "../harness/door-support";
import { CHARACTER, CHAT, type RecordedRequest, request, said, type Stage, stage, textOf } from "../harness/support";
import { PI_WORDS } from "../harness/wire-record";
import { SAVE, SAVE_RULE, SAVE_TEXT } from "../sessions/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const NOTE = "Fixture note: the harbour wall has a crack below the third bollard, the keeper wants a mason. ".repeat(30);
const noted = (n: number): Reply => call("todo", { items: [{ text: `${NOTE}n${n}`, done: false }] }, `c-${n}`);
const SUMMARY = "Fixture summary: earlier harbour wall notes were checked.";
const all = (req: RecordedRequest): string => req.messages.map((message) => textOf(message)).join("\n");

test("background compaction (Q5, Q11): triggers ahead of blocking threshold, emits compacted with reason 'background' when carried, and keeps zero Pi words", async () => {
  // Blocking threshold = 64000 - 48000 = 16000; background threshold = 16000 - 4000 = 12000.
  // Call 3 is ~12,100 tokens (above background 12,000, below blocking 16,000): starts a background compaction while Call 3 runs.
  // Delay Call 3's stream slightly so the background compaction finishes and lands at Call 3's boundary before Call 4 goes out.
  let summaryDone = false;
  let step = 0;
  const holdCall3 = gate();
  const s = (open = await stage({
    durable: true,
    config: "compaction:\n  reserveTokens: 48000\n  keepRecentTokens: 500\n  backgroundTokens: 4000\n",
    answers: Array.from({ length: 8 }, () => (req: RecordedRequest): Reply => {
      if (req.tools.length === 0) {
        summaryDone = true;
        return { pieces: [{ text: SUMMARY }] };
      }
      step += 1;
      if (step === 1) return noted(1);
      if (step === 2) return noted(2);
      if (step === 3) return { pieces: [{ hold: holdCall3 }, { call: "todo", args: { items: [{ text: "Short follow-up.", done: false }] }, id: "c-short" }] };
      return REPLY;
    }),
  }));

  const running = s.turn(request("t1", { lead: "lead" }));
  await s.model.received((req) => req.tools.length === 0);
  expect(summaryDone).toBe(true);
  await Bun.sleep(150);
  holdCall3.open();
  const { outcome } = await running;
  expect(outcome.status).toBe("released");

  const compacted = s.trace.of("compacted").map((record) => record.event);
  expect(compacted.length).toBeGreaterThanOrEqual(1);
  expect(compacted[0]).toMatchObject({ of: "run", reason: "background" });
  expect(compacted[0]!.after).toBeLessThan(compacted[0]!.before);

  const lastReq = s.model.requests.at(-1)!;
  expect(all(lastReq)).toContain(SUMMARY);
  expect(JSON.stringify(lastReq.messages)).not.toContain(`${NOTE}n1`);
  for (const req of s.model.requests) for (const words of PI_WORDS) expect(all(req)).not.toContain(words);
});

test("stale background compaction (Q5): a background compaction invalidated by a handoff before placement emits compaction_unplaced and no compacted event", async () => {
  // Chief with `todo` and `window` starts at ~2,400 tokens; two `noted` calls push Call 3 to ~4,300 tokens.
  // Blocking threshold = 64000 - 58000 = 6000; background threshold = 6000 - 2500 = 3500.
  // Call 3 starts a delayed background compaction AND executes `window` handoff, which resets the context before the background summary submits its write.
  const CHIEF = "---\nname: chief\ndescription: Fixture chief.\nmodel: default\ntools: [todo, window]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n";
  let sawSummary = false;
  let sawPostHandoff = false;
  let step = 0;
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF },
    config: "compaction:\n  reserveTokens: 58000\n  keepRecentTokens: 500\n  backgroundTokens: 2500\n",
    answers: Array.from({ length: 8 }, () => (req: RecordedRequest): Reply => {
      if (req.tools.length === 0) {
        sawSummary = true;
        // Delay so the handoff reset commits before this background summary submits its write.
        return { pieces: [{ wait: 50 }, { text: SUMMARY }] };
      }
      step += 1;
      if (step === 1) return noted(1);
      if (step === 2) return noted(2);
      if (step === 3) return call("window", { handoff: { note: "Fresh start on the harbour wall.", keep: [] } }, "w-h");
      sawPostHandoff = true;
      return { pieces: [{ wait: 200 }, { text: "<reply>The crates are counted.</reply>" }] };
    }),
  }));

  const running = s.turn(request("t1", { lead: "chief" }));
  // Wait for both the background summary call and the post-handoff Call 4 to be in flight.
  for (let i = 0; i < 500 && !(sawSummary && sawPostHandoff); i += 1) await Bun.sleep(10);
  expect(sawSummary).toBe(true);
  expect(sawPostHandoff).toBe(true);
  // Release the delayed background summary while Call 4 is still running (after the handoff reset committed).
  s.clock.advance(60);
  await Bun.sleep(150);
  // Finish Call 4 so Pi processes the boundary and settles the stale background write.
  s.clock.advance(200);
  const { outcome } = await running;
  expect(outcome.status).toBe("released");
  await s.trace.seen(() => s.trace.of("compaction_unplaced").length > 0);

  expect(s.trace.of("compacted")).toEqual([]);
  expect(s.trace.of("compaction_unplaced").map((record) => record.event)).toEqual([expect.objectContaining({ reason: "background", of: "run" })]);
});

test("compaction.keepRecentShare (Q6): clamps keepRecentTokens per model via modelOverrides so a small room still compacts", async () => {
  expect(keepRecentFor(64_000, { reserveTokens: 51_400, keepRecentTokens: 20_000, keepRecentShare: 0.1 })).toBe(1_260);
  expect(keepRecentFor(64_000, { reserveTokens: 16_384, keepRecentTokens: 20_000, keepRecentShare: 0.5 })).toBe(20_000);
  expect(keepRecentFor(undefined, { reserveTokens: 16_384, keepRecentTokens: 20_000, keepRecentShare: 0.5 })).toBe(20_000);

  // Without keepRecentShare clamping, keepRecentTokens: 20000 would keep all work and compact nothing on a 12,600-token room.
  const s = (open = await stage({
    durable: true,
    config: "compaction:\n  reserveTokens: 51400\n  keepRecentTokens: 20000\n  keepRecentShare: 0.1\n",
    answers: [noted(1), noted(2), noted(3), (req: RecordedRequest) => (req.tools.length === 0 ? { pieces: [{ text: SUMMARY }] } : REPLY), REPLY],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");
  expect(s.trace.of("compacted").map((record) => [record.event.of, record.event.reason])).toEqual([["run", "would-not-fit"]]);
});

test("fork-based save (Q10): mid-run save before compaction runs on a Pi Conversation.fork owned by the compaction task", async () => {
  const s = (open = await stage({
    durable: true,
    config: "compaction:\n  reserveTokens: 51400\n  keepRecentTokens: 1000\n",
    files: { [SAVE_RULE]: SAVE },
    answers: [
      noted(1),
      noted(2),
      noted(3),
      (req: RecordedRequest) =>
        all(req).includes(SAVE_TEXT) ? { pieces: [{ text: "Saved." }] } : req.tools.length === 0 ? { pieces: [{ text: SUMMARY }] } : REPLY,
      (req: RecordedRequest) =>
        all(req).includes(SAVE_TEXT) ? { pieces: [{ text: "Saved." }] } : req.tools.length === 0 ? { pieces: [{ text: SUMMARY }] } : REPLY,
      REPLY,
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe("released");

  const saveReq = s.model.requests.find((req) => all(req).includes(SAVE_TEXT));
  expect(saveReq).toBeDefined();
  // Save fork shares the parent lead's cache session.
  expect(saveReq!.options.sessionId).toBe(s.model.requests[0]!.options.sessionId);

  const file = join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite");
  await s.harness.close();
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const conversations: readonly ConversationRecord[] = await seat.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
    const forked = conversations.filter((c) => c.parent !== undefined && c.owner !== undefined);
    expect(forked.length).toBeGreaterThanOrEqual(1);
  } finally {
    await seat.close();
  }
});

test("uncompacted runs (Q9): save and summary conversations configure compaction disabled on Pi", async () => {
  const s = (open = await stage({
    durable: true,
    config: "compaction:\n  reserveTokens: 51400\n  keepRecentTokens: 1000\n",
    files: { [SAVE_RULE]: SAVE },
    answers: [
      noted(1),
      noted(2),
      noted(3),
      (req: RecordedRequest) =>
        all(req).includes(SAVE_TEXT) ? { pieces: [{ text: "Saved." }] } : req.tools.length === 0 ? { pieces: [{ text: SUMMARY }] } : REPLY,
      (req: RecordedRequest) =>
        all(req).includes(SAVE_TEXT) ? { pieces: [{ text: "Saved." }] } : req.tools.length === 0 ? { pieces: [{ text: SUMMARY }] } : REPLY,
      REPLY,
    ],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const file = join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite");
  await s.harness.close();
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const conversations: readonly ConversationRecord[] = await seat.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
    // Lead conversation has compaction enabled; save fork and summary side conversations have compaction explicitly disabled.
    let enabledCount = 0;
    let disabledCount = 0;
    for (const c of conversations) {
      const handle = await seat.harness.conversation(c.id, BACKGROUND_CONTEXT);
      const agent = await handle?.agent(BACKGROUND_CONTEXT);
      if (agent?.compaction?.enabled === true) enabledCount += 1;
      if (agent?.compaction?.enabled === false) disabledCount += 1;
    }
    expect(enabledCount).toBeGreaterThanOrEqual(1);
    expect(disabledCount).toBeGreaterThanOrEqual(2);
  } finally {
    await seat.close();
  }
});

test("asked overflow compaction placing nothing with no rescue ends cleanly as provider-refused (Q2)", async () => {
  const TOO_LONG: Reply = { pieces: [], end: { error: "prompt is too long: 70000 tokens > 64000 maximum" } };
  const s = (open = await stage({
    durable: true,
    // Empty compaction part makes beforeCompact decline cleanly without producing a summary.
    files: { ".prompts/compaction.md": "---\ndescription: Fixture - emptied.\n---\n" },
    config: "compaction:\n  keepRecentTokens: 1000\n",
    answers: [noted(1), noted(2), TOO_LONG, REPLY],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome).toMatchObject({ status: "failed", error: { code: "provider", detail: "prompt is too long: 70000 tokens > 64000 maximum", broke: { failure: "too-long" } } });
  // Did not retry the refused request after compaction declined.
  expect(s.model.requests).toHaveLength(3);
  expect(s.trace.of("compacted")).toEqual([]);
});

test("piece memoization (Q12): Summarizer skips already-memoized pieces and resumes at the next piece", async () => {
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, { user: "u", chat: "c", session: "s1", turn: "t1" }, "run-1", clock);
  const store = new Map<string, JsonValue>([["rph.compact.piece.0", "Cached summary of piece zero."]]);
  const calls: string[] = [];

  const summarizer = new Summarizer({
    agent: { id: "lead-1", definition: "lead" },
    trace,
    model: {
      model: { id: "m", name: "m", api: "anthropic-messages", provider: "test", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64_000, maxTokens: 4_000 },
      thinkingLevel: "off",
      streamFn: (_model, context) => {
        const text = context.messages.map((m) => textOf(m)).join("\n");
        calls.push(text);
        throw new Error("should not reach real stream");
      },
      limits: { contextWindow: { tokens: 64_000, from: "pi" }, maxTokens: { tokens: 4_000, from: "pi" }, pictures: null, audio: null, video: null, cost: null, asked: [] },
    },
    connection: "default",
    terms: { charsPerToken: 4, pictureTokens: 1372, answerFloor: 256 },
    texts: { continueAfterRule: () => "" },
    ids: () => "id-1",
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    ended: () => {},
    loop: async () => {
      throw new Error("should not start loop when all pieces are memoized");
    },
    track: () => () => {},
  });

  // Single piece fits easily -> reads `rph.compact.piece.0` from memo and returns it without making any model call!
  const result = await summarizer.summarize({
    reason: "would-not-fit",
    parts: {
      compaction: { render: () => ({ text: "Summarize.", missing: [] }) } as never,
      carried: { render: (fields: unknown) => ({ text: JSON.stringify(fields), missing: [] }) } as never,
    },
    layout: (before, turns) => ({ summary: before ?? "", turns: [...turns] }),
    summary: undefined,
    turns: [{ n: 1, items: [{ intent: "Check the tide." }] }],
    fits: 10_000,
    memo: {
      get: async <T extends JsonValue>(name: string) => store.get(name) as T | undefined,
      set: async (name: string, value: JsonValue) => void store.set(name, value),
    },
  });

  expect(result).toBe("Cached summary of piece zero.");
  expect(calls).toEqual([]);
});

test("codemode nested calls (Q9): script tool calls stay out of the run's compaction summary material, which sees only the outer codemode call and what it printed", async () => {
  const switches: SwitchesPort = {
    state: async (_user, thing) => (thing.kind === CODEMODE_SWITCH.kind && thing.name === CODEMODE_SWITCH.name && thing.target === CODEMODE_SWITCH.target ? "on" : "waiting"),
  };
  const CODEMODE_LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [codemode, todo, tide_read]\ngiven: [prompt:*, briefing]\n---\nFixture lead: you run the turn.\n";
  let summaryMaterial = "";
  let step = 0;
  const s = (open = await stage({
    durable: true,
    switches,
    files: { ".agents/lead.md": CODEMODE_LEAD },
    config: "compaction:\n  reserveTokens: 59500\n  keepRecentTokens: 400\n",
    tools: {
      tide_read: {
        tier: "read",
        description: "Fixture: reads the tide table.",
        dataSchema: { type: "object", properties: { high: { type: "string" } }, required: ["high"] },
        run: async () => ({ ...said("raw-nested-tide-secret-payload"), data: { high: "six" } }),
      },
    },
    answers: Array.from({ length: 8 }, () => (req: RecordedRequest): Reply => {
      if (req.tools.length === 0) {
        summaryMaterial = all(req);
        return { pieces: [{ text: SUMMARY }] };
      }
      step += 1;
      if (step === 1) return call("codemode", { code: 'const r = await tools.tide_read({});\ntext(`script summary: high at ${r.high}`);' }, "cm-1");
      if (step === 2) return noted(1);
      if (step === 3) return noted(2);
      if (step === 4) return noted(3);
      return REPLY;
    }),
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(s.trace.of("tool_started").filter((r) => r.event.via === "codemode").map((r) => r.event.tool)).toEqual(["tide_read"]);
  expect(s.trace.of("compacted").map((r) => [r.event.of, r.event.reason])).toEqual([["run", "would-not-fit"]]);
  expect(summaryMaterial).toContain("codemode");
  expect(summaryMaterial).toContain("script summary: high at six");
  expect(summaryMaterial).not.toContain("raw-nested-tide-secret-payload");
});
