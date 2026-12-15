// The kit's cases for the small durable store and the trace.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { AgentRef, ControlEvent, JobView, JsonValue, Scope, StockTraceEvent, TraceEvent, TraceKind, TraceRecord, Usage } from "../../contract/index";
import type { KitContext } from "./context";
import { KIT_OTHER_USER, unlessRefused } from "./context";
import { idOfSegment, keySegment } from "../../keys";

export function storeCases(ctx: KitContext<"store">): void {
  test("a value is kept whole, and a key with none gives undefined", async () => {
    const value: JsonValue = { jobs: [{ id: "kit-job-1", state: "running", spent: { calls: 3 } }], note: null, ok: true };
    await ctx.env.store.set(ctx.scope, "kit/jobs/kit-job-1", value);
    expect(await ctx.env.store.get(ctx.scope, "kit/jobs/kit-job-1")).toEqual(value);
    await ctx.env.store.set(ctx.scope, "kit/jobs/kit-job-1", 7);
    expect(await ctx.env.store.get(ctx.scope, "kit/jobs/kit-job-1")).toBe(7);
    expect(await ctx.env.store.get(ctx.scope, "kit/jobs/kit-no-such-job")).toBeUndefined();
  });

  test("changes to one key run one at a time, so counts made at once add up", async () => {
    await Promise.all(Array.from({ length: 25 }, () => ctx.env.store.update(ctx.scope, "kit/usage/day", (n) => (typeof n === "number" ? n : 0) + 1)));
    expect(await ctx.env.store.get(ctx.scope, "kit/usage/day")).toBe(25);
    expect(await ctx.env.store.update(ctx.scope, "kit/usage/day", () => undefined)).toBeUndefined();
    expect(await ctx.env.store.get(ctx.scope, "kit/usage/day")).toBeUndefined();
  });

  test("keys list by prefix, and a deleted key is gone", async () => {
    await ctx.env.store.set(ctx.scope, "kit/approvals/a", 1);
    await ctx.env.store.set(ctx.scope, "kit/approvals/b", 2);
    await ctx.env.store.set(ctx.scope, "kit/other", 3);
    expect((await ctx.env.store.list(ctx.scope, "kit/approvals/")).sort()).toEqual(["kit/approvals/a", "kit/approvals/b"]);
    await ctx.env.store.delete(ctx.scope, "kit/approvals/a");
    await ctx.env.store.delete(ctx.scope, "kit/approvals/never-set");
    expect(await ctx.env.store.list(ctx.scope, "kit/approvals/")).toEqual(["kit/approvals/b"]);
  });

  test("keys RPH makes from ids of any shape (your chats', sessions', runs', connections'), none of them a key segment as it is, are keys your store takes, and each id comes back from its key", async () => {
    const ids = ["~no-chat", "a chat", "a/b", "Café", "x--looks-written", ".", "_", "kit-plain.id_1"];
    for (const [at, id] of ids.entries()) await ctx.env.store.set(ctx.scope, `kit/ids/${keySegment(id)}`, at);
    const keys = await ctx.env.store.list(ctx.scope, "kit/ids/");
    expect(keys.map((key) => idOfSegment(key.slice("kit/ids/".length))).sort()).toEqual([...ids].sort());
    for (const [at, id] of ids.entries()) expect(await ctx.env.store.get(ctx.scope, `kit/ids/${keySegment(id)}`)).toBe(at);
    // An id that is a key segment already is written as itself, so keys written before stay where they were.
    expect(keys).toContain("kit/ids/kit-plain.id_1");
  });

  test("two users' values under the same key stay apart, and a list by prefix gives only the user's own keys", async () => {
    const other = { user: KIT_OTHER_USER };
    await ctx.env.store.set(ctx.scope, "kit/apart/note", "mine");
    await ctx.env.store.set({ user: ctx.scope.user }, "kit/apart/only-mine", 1);
    // A host that serves one user only may refuse another's scope outright; one that keeps both keeps each his own.
    const accepted = await unlessRefused(ctx.env.store.set(other, "kit/apart/note", "theirs").then(() => true));
    await unlessRefused(ctx.env.store.set(other, "kit/apart/only-theirs", 2));
    await unlessRefused(ctx.env.store.update(other, "kit/apart/count", () => 5));

    expect(await ctx.env.store.get(ctx.scope, "kit/apart/note")).toBe("mine");
    expect(await ctx.env.store.get(ctx.scope, "kit/apart/count")).toBeUndefined();
    // A chat's scope and the user's alone are the same user's: his keys, whichever of the two set them.
    expect((await ctx.env.store.list({ user: ctx.scope.user }, "kit/apart/")).sort()).toEqual(["kit/apart/note", "kit/apart/only-mine"]);
    expect((await ctx.env.store.list(ctx.scope, "kit/apart/")).sort()).toEqual(["kit/apart/note", "kit/apart/only-mine"]);
    const theirs = { note: await unlessRefused(ctx.env.store.get(other, "kit/apart/note")), keys: ((await unlessRefused(ctx.env.store.list(other, "kit/apart/"))) ?? []).sort() };
    expect(theirs).toEqual(accepted === true ? { note: "theirs", keys: ["kit/apart/count", "kit/apart/note", "kit/apart/only-theirs"] } : { note: undefined, keys: [] });
  });

  test("a value survives a new instance over the same place", async () => {
    const place = await mkdtemp(join(tmpdir(), "rph-kit-store-"));
    let first: Awaited<ReturnType<typeof ctx.make>> | undefined;
    let second: Awaited<ReturnType<typeof ctx.make>> | undefined;
    try {
      first = await ctx.make(ctx.seed, place);
      await first.store.set(ctx.scope, "kit/survives", { turn: "kit-turn-1", calls: 4 });
      await first.store.update(ctx.scope, "kit/count", () => 1);
      await first.close();
      first = undefined;
      second = await ctx.make(ctx.seed, place);
      expect(await second.store.get(ctx.scope, "kit/survives")).toEqual({ turn: "kit-turn-1", calls: 4 });
      expect(await second.store.get(ctx.scope, "kit/count")).toBe(1);
      await second.close();
      second = undefined;
    } finally {
      try {
        await first?.close();
      } finally {
        try {
          await second?.close();
        } finally {
          await rm(place, { recursive: true, force: true });
        }
      }
    }
  });

  // The typed part for job records (`StorePort.jobs`). Each case keeps its records in a chat of its own, so what an earlier case left does not show in a later one's pages.
  const job = (chat: string, id: string, started: number, extra: Partial<JobView> = {}): JobView => ({ id, agent: "indexer", brief: "Index the lore.", state: "done", scope: { user: ctx.scope.user, chat, session: `kit-job-session-${id}` }, startedBy: "user", started, usage: NO_USAGE, ...extra });
  const ids = (jobs: JobView[]): string[] => jobs.map((j) => j.id);

  test("a job record is kept whole and read by its id, and the same id under two users is two records", async () => {
    // Every member RPH writes, the purpose a job was started for, the names it left out of its definition's list and what its start said becomes of it after a restart among them: a store that keeps a record keeps all of it.
    const mine = job("kit-chat-whole", "kit-job-a", 1_000, { report: "Mine.", wrote: [{ tool: "kit_stamp", lane: "engine", line: "stamped" }], attach: ["notes/a.md"], missing: ["notes/gone.md"], for: "kit-purpose", leave: ["notes/left.md"], afterRestart: "interrupted" });
    await ctx.env.store.jobs.set(ctx.scope, mine);
    expect(await ctx.env.store.jobs.get(ctx.scope, "kit-job-a")).toEqual(mine);
    expect(await ctx.env.store.jobs.get(ctx.scope, "kit-job-none")).toBeUndefined();
    await ctx.env.store.jobs.set(ctx.scope, { ...mine, state: "interrupted", report: "Changed." });
    expect(await ctx.env.store.jobs.get(ctx.scope, "kit-job-a")).toMatchObject({ state: "interrupted", report: "Changed." });
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat: "kit-chat-whole" })).jobs)).toEqual(["kit-job-a"]);
    // A host that serves one user only may refuse another's scope outright; one that keeps both keeps each his own.
    const other = { user: KIT_OTHER_USER };
    await unlessRefused(ctx.env.store.jobs.set(other, { ...mine, scope: { ...mine.scope, user: KIT_OTHER_USER }, report: "Theirs." }));
    expect(await ctx.env.store.jobs.get(ctx.scope, "kit-job-a")).toMatchObject({ report: "Changed." });
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat: "kit-chat-whole" })).jobs)).toEqual(["kit-job-a"]);
  });

  test("job records come a page at a time, the latest started first, and a page holds only what it was asked for", async () => {
    const chat = "kit-chat-pages";
    for (let at = 1; at <= 7; at += 1) await ctx.env.store.jobs.set(ctx.scope, job(chat, `kit-page-${at}`, 10_000 + at * 10, at % 2 === 0 ? { state: "running" } : {}));
    const first = await ctx.env.store.jobs.list(ctx.scope, { chat, limit: 3 });
    expect(ids(first.jobs)).toEqual(["kit-page-7", "kit-page-6", "kit-page-5"]);
    expect(first.next).toBeDefined();
    const second = await ctx.env.store.jobs.list(ctx.scope, { chat, limit: 3, cursor: first.next! });
    expect(ids(second.jobs)).toEqual(["kit-page-4", "kit-page-3", "kit-page-2"]);
    const third = await ctx.env.store.jobs.list(ctx.scope, { chat, limit: 3, cursor: second.next! });
    expect(ids(third.jobs)).toEqual(["kit-page-1"]);
    expect(third.next).toBeUndefined();
    // Whole: no limit gives every record, and no next.
    const all = await ctx.env.store.jobs.list(ctx.scope, { chat });
    expect(ids(all.jobs)).toEqual(["kit-page-7", "kit-page-6", "kit-page-5", "kit-page-4", "kit-page-3", "kit-page-2", "kit-page-1"]);
    expect(all.next).toBeUndefined();
    // By state and by chat, the page still full of what matches.
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat, states: ["running"], limit: 2 })).jobs)).toEqual(["kit-page-6", "kit-page-4"]);
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat, states: ["done"] })).jobs)).toEqual(["kit-page-7", "kit-page-5", "kit-page-3", "kit-page-1"]);
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat: "kit-no-such-chat" })).jobs)).toEqual([]);
  });

  test("the records of jobs started before a time are removed, and no other", async () => {
    const chat = "kit-chat-old";
    for (const at of [100, 200, 300]) await ctx.env.store.jobs.set(ctx.scope, job(chat, `kit-old-${at}`, at));
    expect(await ctx.env.store.jobs.prune(ctx.scope, 250)).toBe(2);
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat })).jobs)).toEqual(["kit-old-300"]);
    expect(await ctx.env.store.jobs.prune(ctx.scope, 250)).toBe(0);
    expect(await ctx.env.store.jobs.get(ctx.scope, "kit-old-100")).toBeUndefined();
  });

  test("a job record removed by its id is gone whole, and no other is touched; one never kept is passed over", async () => {
    const chat = "kit-chat-removed";
    for (const id of ["kit-removed-a", "kit-removed-b"]) await ctx.env.store.jobs.set(ctx.scope, job(chat, id, 400));
    await ctx.env.store.jobs.delete(ctx.scope, "kit-removed-a");
    expect(await ctx.env.store.jobs.get(ctx.scope, "kit-removed-a")).toBeUndefined();
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat })).jobs)).toEqual(["kit-removed-b"]);
    await ctx.env.store.jobs.delete(ctx.scope, "kit-removed-none");
    expect(ids((await ctx.env.store.jobs.list(ctx.scope, { chat })).jobs)).toEqual(["kit-removed-b"]);
  });

  test("a job record survives a new instance over the same place", async () => {
    const place = await mkdtemp(join(tmpdir(), "rph-kit-jobs-"));
    let first: Awaited<ReturnType<typeof ctx.make>> | undefined;
    let second: Awaited<ReturnType<typeof ctx.make>> | undefined;
    try {
      first = await ctx.make(ctx.seed, place);
      await first.store.jobs.set(ctx.scope, job("kit-chat-kept", "kit-kept", 5_000, { state: "running", usage: { ...NO_USAGE, calls: 2, input: 300 } }));
      await first.close();
      first = undefined;
      second = await ctx.make(ctx.seed, place);
      expect(await second.store.jobs.get(ctx.scope, "kit-kept")).toMatchObject({ state: "running", usage: { calls: 2, input: 300 } });
      await second.close();
      second = undefined;
    } finally {
      try {
        await first?.close();
      } finally {
        try {
          await second?.close();
        } finally {
          await rm(place, { recursive: true, force: true });
        }
      }
    }
  });
}

const NO_USAGE: Usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

/** One event of every kind: the compiler holds this list to every kind there is. */
function everyKind(agent: AgentRef): { [K in TraceKind]: Extract<TraceEvent, { kind: K }> } {
  const outcome = { status: "released" as const, released: true, usage: NO_USAGE };
  return {
    run_started: { kind: "run_started", run: "turn", turn: "new", lead: "author" },
    carry: { kind: "carry", root: "kit-session", of: 3, done: 1, bytes: 45_056 },
    agent_started: { kind: "agent_started", definition: agent.definition, connection: "kit-connection", model: "kit-model", effort: "low", session: "kit-session", given: ["prompt:persona"], tools: { tokens: 1_200, most: 8_000 }, operation: "lead", sent: [{ name: "prompt:persona", tokens: 300, from: "definition" }], api: "kit-api" },
    intent_began: { kind: "intent_began" },
    intent: { kind: "intent", text: "Wants: a quiet answer." },
    call_started: { kind: "call_started", call: 1, connection: "kit-connection", model: "kit-model", sampling: { temperature: 0.7 }, maxTokens: 512, messages: 6, tools: 3, parts: [{ part: "opening", chars: 2_400, tokens: 600 }, { part: "prompt", name: "history", chars: 1_200, tokens: 300 }, { part: "results", name: "kit_tally", chars: 4, tokens: 1 }], sinceLast: 1_500 },
    call_deferred: { kind: "call_deferred", call: 1, model: "kit-model", pollAt: 6_000, expiresAt: 60_000 },
    call_deferred_fallback: { kind: "call_deferred_fallback", call: 1, waitedMs: 30_000, reason: "wait" },
    call_ended: { kind: "call_ended", call: 1, model: "kit-model", text: "Wren nods.", toolCalls: [{ id: "kit-call-1", name: "kit_tally", args: { numbers: [1, 2] } }], stop: "tool_calls", usage: { ...NO_USAGE, calls: 1, input: 900, output: 40 }, ms: 812, cache: { asked: "short", marks: [{ at: "system", index: 0, lifetime: "short" }], cold: true, cause: "lapsed" } },
    call_failed: { kind: "call_failed", call: 1, failure: "connection", words: "The connection was closed or reset.", at: "shown", tries: 1, retries: 2, retried: true, wait: 1_000 },
    call_fallback: { kind: "call_fallback", call: 1, failure: "refused", from: { connection: "kit-connection", model: "kit-model" }, to: { connection: "kit-other-connection", model: "kit-other-model" } },
    connection_wait: { kind: "connection_wait", connection: "kit-connection", for: "minute", ms: 1_500 },
    picture_drawn: { kind: "picture_drawn", callId: "kit-call-2", connection: "kit-connection", model: "kit-painter", pictures: 1, usage: { calls: 1, input: 12, cacheRead: 0, cacheWrite: 0, output: 1_024, imageOutput: 1_024, cost: { input: 0, output: 0.03, cacheRead: 0, cacheWrite: 0, total: 0.03, totalFromProvider: true } }, ms: 9_000, said: "A harbour at dusk.", tries: 2 },
    picture_kept: { kind: "picture_kept", callId: "kit-call-2", kept: [{ path: "turns/kit-turn/output/pictures/kit-harbour-a1b2c3.png", mimeType: "image/png", bytes: 2_048, width: 64, height: 48, reply: true }] },
    picture_failed: { kind: "picture_failed", callId: "kit-call-2", connection: "kit-connection", model: "kit-painter", failure: "overloaded", status: 429, said: "slow down", tries: 1, retries: 2, retried: true, wait: 2_000, asked: 2_000, usage: { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } },
    waiting: { kind: "waiting", for: "tool", callId: "kit-call-1", tool: "kit_tally", ms: 20 },
    connection_stand_in: { kind: "connection_stand_in", named: "kit-gone-connection", used: "kit-connection" },
    effort_lowered: { kind: "effort_lowered", connection: "kit-connection", model: "kit-model", asked: "max", sent: "high" },
    warm_unmade: { kind: "warm_unmade", why: "unreplayable" },
    warm_judged: { kind: "warm_judged", made: false, tokens: 900, counted: "reported", warmCost: 0.000285, missCost: 0.003105, savings: 0.00282, least: 0.05 },
    warm_unjudged: { kind: "warm_unjudged", why: "unpriced" },
    tool_started: { kind: "tool_started", callId: "kit-call-1", tool: "kit_tally", args: { numbers: [1, 2] }, via: "codemode" },
    tool_update: { kind: "tool_update", callId: "kit-call-1", tool: "kit_tally", partial: { content: [{ type: "text", text: "counting" }] } },
    tool_ended: { kind: "tool_ended", callId: "kit-call-1", tool: "kit_tally", result: { content: [{ type: "text", text: "3" }] }, clean: true, endedRun: true, ms: 2 },
    rule_fired: { kind: "rule_fired", firing: { rule: "kit-quiet", path: ".rules/kit-quiet.md", level: "global", moment: "run-end", agent, action: "follow-up" } },
    rule_failed: { kind: "rule_failed", rule: "kit-quiet", path: ".rules/kit-quiet.md", why: "time", length: 4_000 },
    rule_classified: { kind: "rule_classified", rule: "kit-reward", path: ".rules/kit-reward.md", probability: 0.82, bar: 0.5, fired: true },
    rule_unclassified: { kind: "rule_unclassified", rule: "kit-reward", path: ".rules/kit-reward.md", failure: { code: "failed", connection: "kit-connection", model: "kit-classifier", kind: "overloaded", status: 429, tries: 3 } },
    rule_waiting: { kind: "rule_waiting", rule: "kit-ask", path: ".rules/kit-ask.md", thing: { kind: "rule-command", name: "kit-ask", target: "sh kit-ask.sh" }, state: "waiting" },
    hook: { kind: "hook", hook: "kit-hook", on: "before-tool", outcome: "ok", ms: 5 },
    approval_asked: { kind: "approval_asked", callId: "kit-call-2", tool: "kit_tally", lane: "engine" },
    approval_answered: { kind: "approval_answered", callId: "kit-call-2", tool: "kit_tally", lane: "engine", answer: { go: false, reason: "Not now." } },
    prompt_notices: { kind: "prompt_notices", notices: [{ kind: "gone", marker: "card" }] },
    todo: { kind: "todo", items: [{ text: "Answer Tamsin.", done: false }] },
    workflow: { kind: "workflow", workflow: "kit-night-watch", by: "chosen", phase: "watch", skills: ["kit-tides"] },
    limit: { kind: "limit", hit: { limit: "calls", per: "turn", max: 40, value: 40 } },
    paused: { kind: "paused", call: 2 },
    resumed: { kind: "resumed", call: 2, ms: 4_000 },
    said: { kind: "said", call: 2, text: "Keep it short." },
    released: { kind: "released", release: { by: agent, form: "tags", length: 10 } },
    part_released: { kind: "part_released", part: "arrival", order: 1, text: "Wren nods.", by: agent, final: false },
    reply_part: { kind: "reply_part", part: "arrival", order: 1, op: "written", by: agent, callId: "kit-call-2", length: 10, file: "output/draft/01-arrival.md" },
    progress_missing: { kind: "progress_missing", time: 540_000 },
    compacted: { kind: "compacted", session: "kit-session", reason: "fold", of: "turns", before: 90_000, after: 12_000, keptTurns: 3 },
    compaction_unplaced: { kind: "compaction_unplaced", session: "kit-session", reason: "background", of: "run", before: 40_000 },
    window: { kind: "window", action: "let_go", items: [{ id: "call:kit-call-1", tokens: 1 }], sparedTokens: 1, costTokens: 0 },
    stretch_began: { kind: "stretch_began", stretch: { id: "kit-stretch-1", key: "character:kit-wren", turn: "kit-turn-1", cause: { run: "kit-run-1", turn: "kit-turn-1" }, took: { words: 1, payloads: 0 } } },
    spoke: { kind: "spoke", to: "character:kit-wren", text: "Light the lamp.", wait: true, wake: true, urgent: false, callId: "kit-call-2" },
    heard: { kind: "heard", item: "kit-item-1", from: "author", text: "Light the lamp.", wake: true, urgent: false, taken: "start" },
    window_changed: { kind: "window_changed", window: "kit-table", life: "turn", op: "wrote", part: "plan", version: 1, length: 12, callId: "kit-call-2" },
    session: { kind: "session", session: "kit-session", change: "opened" },
    tool_unheld: { kind: "tool_unheld", tool: "kit_missing", definition: agent.definition, reason: "unregistered" },
    job: { kind: "job", job: { id: "kit-job-1", agent: "indexer", brief: "Index the lore.", state: "running", scope: { user: "kit-user", chat: "kit-chat", session: "kit-job-session", turn: "kit-turn-1" }, startedBy: agent, started: 0, usage: NO_USAGE } },
    agent_ended: { kind: "agent_ended", status: "done", usage: NO_USAGE },
    run_ended: { kind: "run_ended", outcome },
    turn_settled: { kind: "turn_settled", turn: "kit-turn-1" },
  };
}

export function traceCases(ctx: KitContext<"trace">): void {
  test("the trace takes an event of every kind, and streaming text, without throwing, and its flush resolves", async () => {
    const lead: AgentRef = { id: "kit-lead", definition: "author" };
    const scope: Scope = ctx.scope;
    const controls = {
      player_answered: { kind: "player_answered", call: "kit-call-3", text: "" },
      tried_again: { kind: "tried_again", call: 2, how: "now" },
      runs_on: { kind: "runs_on", call: 3, model: "kit-model", effort: "low" },
    } satisfies { [K in ControlEvent["kind"]]: Extract<ControlEvent, { kind: K }> };
    const trace = ctx.env.trace;
    const paired = trace.record !== undefined || trace.stream !== undefined;
    const path = { space: "kit-space", branch: "kit-branch", epoch: "kit-epoch" };
    const generation = "kit-generation";
    if (paired) {
      expect(typeof trace.record).toBe("function");
      expect(typeof trace.stream).toBe("function");
    }
    const events = Object.values(everyKind(lead));
    for (const [i, event] of events.entries()) {
      const record: TraceRecord = { seq: i + 1, run: ctx.scope.turn, scope, at: 1_000 + i, agent: lead, event };
      if (paired) {
        const invocation = "kit-invocation";
        const resultRef = { space: path.space, kind: "result", id: "kit-result", rev: "v1", digest: "d1" };
        let projected: StockTraceEvent;
        switch (event.kind) {
          case "tool_started": projected = { ...event, invocation }; break;
          case "tool_update": projected = { ...event, invocation, partial: { content: event.partial.content } }; break;
          case "tool_ended": projected = { ...event, invocation, resultRef, result: { content: event.result.content } }; break;
          default: projected = event;
        }
        trace.record!({ ...record, path, generation, event: projected });
      } else expect(() => trace.event(record)).not.toThrow();
    }
    const sub = { seq: events.length + 1, run: ctx.scope.turn, scope, at: 2_000, agent: { id: "kit-gm-1", definition: "gm", parent: "kit-lead" }, parent: { agent: "kit-lead", run: ctx.scope.turn, call: "kit-call-3" }, event: { kind: "agent_started", definition: "gm", connection: "kit-connection", model: "kit-model", session: "kit-gm-session", given: [] } } satisfies TraceRecord;
    if (paired) {
      trace.record!({ ...sub, path, generation });
      for (const [i, event] of Object.values(controls).entries()) {
        trace.record!({ scope, path, run: "kit-controls", seq: i + 1, agent: lead, at: 3_000 + i, generation, event });
      }
      const key = { scope, path, generation, run: "kit-controls", agent: lead.id, call: 3, attempt: 1 };
      trace.stream!({ ...key, fromSeq: 1, toSeq: 2, text: "ab", textAt: 0, at: 3_100 });
      trace.stream!({ ...key, fromSeq: 3, toSeq: 3, text: "c", textAt: 2, thinking: "d", thinkingAt: 0, at: 3_101 });
      trace.stream!({ ...key, generation: "kit-restart", fromSeq: 1, toSeq: 1, thinking: "e", thinkingAt: 0, at: 3_102 });
    } else {
      expect(() => trace.event(sub)).not.toThrow();
      expect(() => trace.delta({ run: ctx.scope.turn, agent: "kit-lead", call: 1, text: "Wren", thinking: "quietly", at: 1_500 })).not.toThrow();
    }
    await expect(ctx.env.trace.flush()).resolves.toBeUndefined();
  });
}
