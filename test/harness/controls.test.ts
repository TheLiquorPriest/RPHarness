// §5.1. Invented owner presses, current stretches and parked waits over real
// Pi Durable seats. The host mandate is independent of the request under test.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveDoc, type TaskGraph, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { Control, OwnerCommand, OwnerScope, PlayerAsk, WaitRecord } from "../../src/contract";
import { PLAYER_SIGNAL } from "../../src/agents/say";
import { createSpeech, type SpeechActor } from "../../src/agents/player";
import { stage, definition, textOf, CHAT } from "../agents/support";
import { Standing } from "../../src/standing/standing";
import { StandingRecords } from "../../src/durable/standing";
import { loadGuidance } from "../../src/files";
import { Seats } from "../../src/durable/seats";
import { LiveHub } from "../../src/harness/live";
import { endRunOn, finishEffect, useRetry } from "../../src/harness/controls/commands";
import { digest, family } from "../../src/harness/controls/identity";
import type { ControlHooks, ControlPorts } from "../../src/harness/controls/ports";
import type { ControlHead, LiveMember } from "../../src/harness/controls/targets";
import { endedWait, fromRunWait, fromWaitView, putWait, readProjection, readWait } from "../../src/harness/controls/waits";
import { turnHold } from "../../src/jobs/hold";
import { generationPin } from "../../src/durable/retry";
import type { ControlEvent } from "../../src/contract/trace";
import { RunTrace } from "../../src/loop/trace";
import { FakeClock, gate, rigAgent, said, scriptedModel, tool, TraceRecorder, user, type Answer } from "../loop/support";
import { callTerms, DEFAULT_SETTINGS } from "../../src/harness/settings";

const log = { debug() {}, warn() {}, info() {}, error() {} };
const root = { user: "reader", chat: "harbour", session: "story" };
const agent = { id: "a", key: "keeper", definition: "keeper", agentLane: "records" };
const ref = { space: "book", kind: "grant", id: "press", rev: "v", digest: "d" };
const scope: OwnerScope = {
  user: root.user, chat: root.chat, generation: "g", host: "library", principal: "owner", grant: ref,
  path: { space: "book", branch: "main", epoch: "e" }, intent: { ...ref, kind: "intent" },
};
const run = "one";
const view = { scope: root, what: "turn" as const, run, started: 1, agents: [agent], generation: "g", rev: "v", asking: [], waits: [] };
const member: LiveMember = { scope: root, run, id: "s1", generation: "g", kind: "stretch", agent, incarnation: "i" };
const control: Control = { expectedRev: "v", op: "press", epoch: "e" };
const EFFECT = family("rph.test-press");
const dirs: string[] = [];
const hosts: Seats[] = [];

afterEach(async () => {
  for (const seats of hosts.splice(0)) await seats.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "live-control-"));
  dirs.push(dir);
  return dir;
}

function fixture(dir?: string, location = root) {
  const store = dir ? {
    file: async () => join(dir, "book.sqlite"),
    earlierSessions: async () => [],
    earlier: async () => join(dir, "earlier.sqlite"),
  } : undefined;
  const seats = new Seats(store, log, DEFAULT_SETTINGS.durable);
  hosts.push(seats);
  const seat = () => seats.hold(location, seats.latest);
  async function commit<T>(change: (tx: Tx) => Promise<T>) {
    const held = await seat();
    try {
      return await held.seat.harness.commit(change, held.seat.own);
    } finally {
      held.release();
    }
  }
  const head: ControlHead = { epoch: "e", generation: "g", rev: "v", target: "records", members: [member] };
  const mandates = new Map<string, string>();
  function permit(variant: OwnerCommand, c = control, owner = scope) {
    mandates.set(c.op, digest({ scope: owner, control: c, variant }));
    return c;
  }
  const events: string[] = [];
  let hooks!: ControlHooks;
  const state = { allowed: true, writing: true, closing: false, opened: 0 };
  const activation = new AbortController();
  const ports: ControlPorts = {
    activation: () => ({ signal: activation.signal, lifetime: "live" }),
    current: (_, observed) => state.allowed && state.writing && digest(observed) === digest(head),
    clock: { now: () => 52 },
    closing: () => state.closing,
    seat: async () => { state.opened++; return seat(); },
    owner: {
      authorize: async ({ argsDigest, ...request }, phase) => {
        events.push(phase);
        return (phase === "admission" || state.allowed) && mandates.get(request.control.op) === argsDigest && digest(request) === argsDigest;
      },
    },
    access: async (s, mode) => s.user === root.user && s.chat === location.chat && s.host === scope.host
      && s.principal === scope.principal && (state.writing || mode === "waits" || mode === "receipt"),
    limits: () => ({ scan: 10, limit: 5, bytes: 4096, cursorKey: new Uint8Array([1, 3, 9]) }),
    head: async () => head,
    connect: (access) => { hooks = access; },
    answer: async ({ tx, command }) => {
      const doc = await tx.doc(EFFECT, "answer", null);
      doc.count = Number(doc.count ?? 0) + 1;
      doc.text = command.text;
      return { state: "effective", value: true };
    },
    resolveModel: async ({ command }, prior) => command.on.model === "absent" ? undefined
      : { connection: "local", model: "first", effort: "low", ...prior, ...command.on },
  };
  const hub = new LiveHub({ controls: ports });
  hub.started({ ...view, scope: location });
  return { hub, seats, store, head, hooks, ports, seat, commit, permit, events, state, activation };
}

const pause = { kind: "pauseLane", lane: "records" } as const;

test("only a bound owner can press, with the exact action, grant and op through effect and close", async () => {
  const { hub, ports, state, head, permit, events } = fixture();
  permit(pause);
  expect(await hub.pauseLane(root.user, root.chat, "records")).toBe(false);
  expect(await hub.pause(root.user, run)).toBe(false);
  expect(await hub.pauseLane(root.user, "elsewhere", "records", control, scope)).toBe(false);
  expect((await hub.command({ ...scope, principal: "child" }, control, pause)).receipt.state).toBe("refused");
  state.writing = false;
  expect((await hub.command(scope, control, pause)).value).toBeNull();
  expect(state.opened).toBe(0);
  state.writing = true;
  expect((await hub.command(scope, control, { ...pause, lane: "other" })).receipt.reason).toBe("forbidden");
  expect((await hub.command(scope, { ...control, op: "other" }, pause)).receipt.reason).toBe("forbidden");
  expect((await hub.command({ ...scope, grant: { ...ref, rev: "prior" } }, control, pause)).value).toBeNull();
  expect(state.opened).toBe(0);
  ports.head = async () => { state.allowed = false; return head; };
  expect((await hub.command(scope, control, pause)).receipt.reason).toBe("forbidden");
  expect(events).toContain("effect");
  expect(hub.holds.laneHeld(root.user, root.chat, "records")).toBe(false);
  const saved = hub.pauseLane.bind(hub);
  state.closing = true;
  expect(await saved(root.user, root.chat, "records", control, scope)).toBe(false);
  expect((await hub.receipt(scope, control.op))?.state).toBe("refused");
  expect(await hub.receipt({ ...scope, intent: ref }, control.op)).toBeUndefined();
  await hub.settled();
});

test("lane, session, tagged turn and run reasons survive independently on reopening SQLite", async () => {
  const dir = await folder();
  const first = fixture(dir);
  const { hub, head, permit } = first;
  const pass = permit(pause);
  expect(await hub.pauseLane(root.user, root.chat, "records", pass, scope)).toBe(true);
  const own = hub.hold(run).agent!(agent, root)!;
  const controller = new AbortController();
  const waiting = own.until(controller.signal);
  expect(own.held).toBe(true);
  const session = { kind: "pauseSession", key: "keeper", incarnation: "i" } as const;
  head.target = "keeper";
  head.sessionIncarnation = "i";
  expect((await hub.command(scope, permit(session, { ...control, op: "s", sessionIncarnation: "i" }), session)).value).toBe(true);
  delete head.sessionIncarnation;
  head.target = run;
  head.run = run;
  const hold = { kind: "pause", run } as const;
  expect((await hub.command(scope, permit(hold, { ...control, run, op: "r" }), hold)).value).toBe(true);
  delete head.run;
  head.target = "tag";
  head.turn = "tag";
  const turn = { kind: "pauseTurn", turn: "tag" } as const;
  await hub.command(scope, permit(turn, { ...control, turn: "tag", op: "t" }), turn);
  expect(hub.holds.of("new", () => [turnHold(root.user, root.chat, "tag")]).held).toBe(true);
  expect(hub.running(root.user)[0]?.holds).toEqual(["run", "lane", "session"]);
  controller.abort();
  await waiting;
  hub.ended(run);
  await first.seats.close();
  const next = fixture(dir);
  next.permit(pause);
  expect((await next.hub.command(scope, pass, pause)).receipt.state).toBe("effective");
  expect(next.events.every((event) => event === "admission")).toBe(true);
  await next.hooks.restore(scope, [
    { kind: "lane", chat: root.chat, id: "records" }, { kind: "session", chat: root.chat, id: "keeper", incarnation: "i" },
    { kind: "turn", chat: root.chat, id: "tag" }, { kind: "run", id: run, generation: "g" },
  ]);
  const later = next.hub.hold("new").agent!({ ...agent, id: "helper", key: undefined }, root)!;
  expect(later.held).toBe(true);
  expect(next.hub.hold("new").agent!(agent, { ...root, chat: "other" })).toBeUndefined();
  const release = { kind: "letGoLane", lane: "records" } as const;
  const drop = next.permit(release, { ...control, op: "release" });
  expect(await next.hub.letGoLane(root.user, root.chat, "records", drop, scope)).toBe(true);
  await later.until(new AbortController().signal);
  expect(next.hub.hold("new").agent!(agent, root)?.held).toBe(true);
  expect(next.hub.hold(run).held).toBe(true);
  expect(next.hub.holds.turnHeld(root.user, root.chat, "tag")).toBe(true);
  next.permit(release);
  expect((await next.hub.command(scope, pass, release)).receipt.reason).toBe("conflict");
  next.hub.started({ ...view, generation: "next" });
  expect(next.hub.hold(run).held).toBe(false);
});

test("Stop uses live ownership, not another stretch of a reused session or an independent job", async () => {
  const { hub, head, permit, ports } = fixture();
  head.run = run;
  head.members = [
    member,
    { ...member, id: "s2", run: "second" },
    { ...member, id: "child", kind: "helper", ownedBy: "s1", agent: { ...agent, agentLane: "elsewhere" } },
    { ...member, id: "independent", kind: "job", ownedBy: "s1" },
  ];
  const stop = { kind: "stopLane", lane: "records" } as const;
  const press = permit(stop, { ...control, run });
  let actions = 0;
  ports.stop = async (_, selected) => {
    actions++;
    expect(selected.map((s) => s.id)).toEqual(["s1", "child"]);
    return { state: "effective", value: true };
  };
  const both = await Promise.all([hub.stopLane(root.user, root.chat, "records", press, scope), hub.command(scope, press, stop)]);
  expect(both[0]).toBe(true);
  expect(both[1].receipt.survivors).toEqual(["s2", "independent"]);
  expect(actions).toBe(1);
  for (const change of [{ rev: "old" }, { generation: "other" }, { epoch: "old" }, { run: "second" }]) {
    ports.head = async () => ({ ...head, ...change });
    const stale = permit(stop, { ...press, op: Object.keys(change)[0]! });
    expect((await hub.command(scope, stale, stop)).receipt.reason).toBe("stale");
  }
  expect(actions).toBe(1);
});

test("runOn is pending until the original submission is claimed again on reopened SQLite", async () => {
  const dir = await folder();
  const first = await seated(fixture(dir), [failed]);
  const pi = await first.parked(1);
  const apply = first.press("change", change);
  expect(await first.hub.runOn(root.user, run, agent.id, change.on, apply, scope)).toBe(true);
  expect((await first.hub.receipt(scope, apply.op))?.state).toBe("pending");
  first.held.release();
  await first.seats.close();
  await first.work.done;
  const f = fixture(dir);
  f.permit(change, apply);
  const next = await seated(f, [ok], true);
  try {
    await next.clock.idle();
    expect(await next.parked(1)).toEqual(pi);
    expect(next.scripted.requests).toHaveLength(0);
    expect((await next.hub.command(scope, next.press("release", retry), retry)).value).toBe("now");
    expect(await next.work.done).toMatchObject({ status: "done" });
    expect(next.scripted.requests.map(r => r.model)).toEqual(["second"]);
    expect((await next.hub.receipt(scope, apply.op))?.state).toBe("effective");
    await next.commit(tx => endRunOn(tx, scope, run, agent.id, 72));
    expect((await next.hub.receipt(scope, apply.op))?.state).toBe("effective");
  } finally { await next.finish(); }
});

test("a pending retry joins its original event and never reruns on read or duplicate", async () => {
  const { hub, head, permit, ports, hooks, commit } = fixture();
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, target: agent.id });
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const press = permit(retry, { ...control, run, sessionIncarnation: "i", attempt: "last" });
  let calls = 0;
  ports.again = async () => { calls++; return { state: "pending", event: "try" }; };
  expect(await hub.retry(root.user, run, agent.id, press, scope)).toBeNull();
  const candidate = (await hooks.pending(scope, press.op))!;
  if (candidate.variant.kind !== "retry") throw new Error("retry");
  const exact = { ...candidate, variant: candidate.variant };
  expect(await commit((tx) => finishEffect(tx, exact, "wrong", { state: "effective", value: "again" }, 55))).toBe(false);
  head.exhausted = { checkpoint: "different" };
  expect(await commit(tx => useRetry(tx, exact, "try", ports, async () => { throw new Error("retarget"); }, 55))).toBe(false);
  head.exhausted = { checkpoint: "done" };
  expect(await commit((tx) => useRetry(tx, exact, "try", ports, async (current) => {
    expect(current()).toBe(true);
    return "again";
  }, 56))).toBe(true);
  expect(await commit((tx) => useRetry(tx, exact, "try", ports, async () => "again", 57))).toBe(false);
  expect(await hub.retry(root.user, run, agent.id, press, scope)).toBe("again");
  expect(calls).toBe(1);
});

test("one interrupted question, one empty answer on resume, one committed delivery even on replay", async () => {
  const dir = await folder();
  const first = fixture(dir);
  const ask: PlayerAsk = { agent, id: "q", call: "c", run, at: 3, text: "", state: "open", rev: "v" };
  const record: WaitRecord = { id: ask.id, scope: root, run, what: "turn", agent, since: 3, rev: "v",
    reason: { on: "player", question: ask.id, call: ask.call } };
  expect(await first.commit((tx) => putWait(tx, scope, { record, ask }, null))).toBe(true);
  await first.seats.close();
  const next = fixture(dir);
  Object.assign(next.head, { run, target: ask.id });
  const held = await next.seat();
  try {
    const state = (await readWait(held.seat, scope, ask.id))!;
    await next.hooks.projected(scope, state);
    expect(next.hub.running(root.user)[0]?.asking).toEqual([ask]);
    const answer = { kind: "answer", run, agent: agent.id, call: ask.call, question: ask.id, text: "" } as const;
    const press = next.permit(answer, { ...control, run });
    expect(await next.hub.answer(root.user, run, agent.id, "other", "", press, scope)).toBe(false);
    expect(await next.hub.answer(root.user, run, agent.id, ask.call, "changed", press, scope)).toBe(false);
    expect(await next.hub.answer(root.user, run, agent.id, ask.call, "", press, scope)).toBe(true);
    expect(next.hub.running(root.user)[0]?.asking).toEqual([]);
    await next.hooks.projected(scope, state);
    expect(next.hub.running(root.user)[0]?.asking).toEqual([]);
    expect(next.hub.running(root.user)[0]?.waits).toEqual([]);
    expect(await readProjection(held.seat, scope, ask.id)).toMatchObject({ source: ask.rev, state: { outcome: "answered" } });
    expect((await next.hub.command(scope, next.permit(answer, { ...press, op: "late" }), answer)).value).toBeNull();
    expect((await readWait(held.seat, scope, ask.id))?.outcome).toBe("answered");
    expect(await held.seat.harness.snapshot(EFFECT, "answer", held.seat.own)).toEqual({ count: 1, text: "" });
    expect(await next.hub.answer(root.user, run, agent.id, ask.call, "", press, scope)).toBe(true);
  } finally {
    held.release();
  }
});

test("wait progress keeps a cause, separate hold lifetimes and database waits page by visited position", async () => {
  const { hub, commit, state } = fixture();
  const db = fromRunWait(view, { on: "carry", root: "old", done: 1, of: 3, bytes: 9, since: 2 }, "carry", "a");
  const progress = fromRunWait(view, { on: "carry", root: "old", done: 2, of: 3, bytes: 18, since: 2 }, "carry", "b");
  const hold = fromWaitView({ run, scope: root, what: "turn", agent, since: 3, wait: { on: "hold", reason: "paused" } }, "hold1", "a");
  const later = { ...hold, since: 9, id: "hold2" };
  expect(await commit((tx) => putWait(tx, scope, { record: db }, null))).toBe(true);
  expect(await commit((tx) => putWait(tx, scope, { record: progress }, "a"))).toBe(true);
  expect(await commit((tx) => putWait(tx, scope, { record: hold }, null))).toBe(true);
  expect(await commit((tx) => putWait(tx, scope, endedWait(hold, "stopped", 5), "a"))).toBe(true);
  expect(await commit((tx) => putWait(tx, scope, { record: later }, null))).toBe(true);
  const query = { scan: 1, agent: agent.id };
  const page = await hub.waitRecords(scope, query);
  expect(page).toMatchObject({ items: [], through: "1", high: "3", more: true });
  const second = await hub.waitRecords(scope, { ...query, cursor: page.next });
  expect(second.items[0]).toMatchObject({ id: "hold1", ended: 5 });
  expect((await hub.waitRecords(scope, { cursor: page.next })).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, { ...query, cursor: page.next + "x" })).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, {})).items).toEqual([progress, second.items[0]!, later]);
  expect(await commit((tx) => putWait(tx, scope, endedWait(later, "expired", 12), "a"))).toBe(true);
  expect((await hub.waitRecords(scope, { ...query, cursor: second.next })).unavailable).toBe("stale");
  expect((await hub.waitRecords({ ...scope, generation: "else" }, {})).unavailable).toBe("unknown");
  state.writing = false;
  expect((await hub.waitRecords(scope, {})).items).toHaveLength(3);
  expect((await hub.waitRecords({ ...scope, principal: "else" }, {})).unavailable).toBe("forbidden");
});

test("a changed target, withdrawn write access or shutdown during admission cannot reach the destination", async () => {
  const { hub, head, state, permit, ports } = fixture();
  const stop = { kind: "stopLane", lane: "records" } as const;
  let calls = 0;
  ports.stop = async () => { calls++; return { state: "effective", value: true }; };
  const authorize = ports.owner.authorize;
  ports.owner.authorize = async (c, phase) => {
    if (phase === "effect") head.members = [{ ...member, id: "replacement" }];
    return authorize(c, phase);
  };
  expect((await hub.command(scope, permit(stop), stop)).value).toBeNull();
  ports.owner.authorize = async (c, phase) => {
    if (phase === "admission") state.writing = false;
    return authorize(c, phase);
  };
  expect((await hub.command(scope, permit(stop, { ...control, op: "lost" }), stop)).value).toBeNull();
  state.writing = true;
  ports.owner.authorize = async (c, phase) => {
    if (phase === "effect") state.closing = true;
    return authorize(c, phase);
  };
  expect((await hub.command(scope, permit(stop, { ...control, op: "close" }), stop)).value).toBeNull();
  expect(calls).toBe(0);
});

test("nested approval, job question and held-item revisions are pinned to the authenticated press", async () => {
  const { hub, head, hooks, ports, permit } = fixture();
  const target = { id: "approval", run, generation: "g", agent: agent.id, callId: "c", argsDigest: "input", tool: "t", lane: "l", rev: "v" };
  Object.assign(head, { target: target.id, run, approval: target });
  const approval = { kind: "approval", target, answer: { go: false, reason: "x" } } as const;
  const press = permit(approval, { ...control, run });
  let calls = 0;
  ports.approval = async () => { calls++; return { state: "effective", value: { answered: true } }; };
  expect((await hooks.decide(scope, press, target, { go: true })).receipt.state).toBe("refused");
  expect((await hooks.decide(scope, press, target, { go: false, reason: "y" })).receipt.state).toBe("refused");
  head.approval = { ...target, argsDigest: "changed" };
  expect((await hooks.decide(scope, press, target, approval.answer)).receipt.reason).toBe("stale");
  head.approval = target;
  const next = permit(approval, { ...press, op: "next" });
  expect((await hooks.decide(scope, next, target, approval.answer)).delivery).toEqual({ answered: true });
  expect((await hooks.decide(scope, next, target, approval.answer)).delivery).toEqual({ answered: true });
  expect(calls).toBe(1);

  const job = { job: "task", run, generation: "g", rev: "v", question: "q", questionRev: "old" };
  const answer = { kind: "answerJob", target: job, answer: { go: "on" } } as const;
  head.target = job.job;
  head.job = { ...job, questionRev: "new" };
  expect((await hub.command(scope, permit(answer, { ...press, op: "job" }), answer)).receipt.reason).toBe("stale");
  const release = { kind: "letGoItems" as const, target: { key: "keeper", incarnation: "i", rev: "v" }, items: [{ name: "note", rev: "x" }] };
  delete head.run;
  head.target = release.target.key;
  head.sessionIncarnation = "i";
  head.items = [{ name: "note", rev: "other" }];
  const bound = permit(release, { ...control, sessionIncarnation: "i", op: "items" });
  expect((await hub.command(scope, bound, release)).receipt.reason).toBe("stale");
});

test("terminal unanswered players retain distinct Stop and expiry causes and reject late answers", async () => {
  const { hub, commit, seat, head, hooks, permit } = fixture();
  const held = await seat();
  try {
    for (const cause of ["stopped", "expired"] as const) {
      const ask: PlayerAsk = { agent, id: cause, call: cause, run, at: 4, text: "", state: "open", rev: "v" };
      const record: WaitRecord = { id: ask.id, scope: root, run, what: "turn", agent, since: 4, rev: "v",
        reason: { on: "player", question: ask.id, call: ask.call } };
      expect(await commit((tx) => putWait(tx, scope, { record, ask }, null))).toBe(true);
      await hooks.projected(scope, { record, ask });
      const ended = endedWait(record, cause, 8);
      expect(await commit((tx) => putWait(tx, scope, ended, "v"))).toBe(true);
      await hooks.projected(scope, ended);
      Object.assign(head, { run, target: ask.id });
      const answer = { kind: "answer", run, agent: agent.id, call: ask.call, question: ask.id, text: "" } as const;
      expect((await hub.command(scope, permit(answer, { ...control, op: cause, run }), answer)).receipt.reason).toBe("stale");
      expect(await readWait(held.seat, scope, ask.id)).toEqual(ended);
      expect(hub.running(root.user)[0]!.asking).toEqual([]);
    }
    expect(await held.seat.harness.snapshot(EFFECT, "answer", held.seat.own)).toBeUndefined();
  } finally {
    held.release();
  }
});

test("an oversized joined wait advances with a gap and a cursor bound to the original grant", async () => {
  const { hub, commit, hooks } = fixture();
  const large: WaitRecord = { id: "joined", rev: "v", agent, run, scope: root, what: "turn", since: 1,
    reason: { on: "join", join: "j", pieces: ["p".repeat(2000)] } };
  const db = fromRunWait(view, { on: "held", since: 3 }, "held", "a");
  expect(await commit((tx) => putWait(tx, scope, { record: large }, null))).toBe(true);
  expect(await commit((tx) => putWait(tx, scope, { record: db }, null))).toBe(true);
  await hooks.projected(scope, { record: db });
  expect(hub.running(root.user)[0]?.waiting).toEqual({ on: "held", since: 3 });
  const query = { bytes: 700, scan: 1 };
  const page = await hub.waitRecords(scope, query);
  expect(page).toMatchObject({ through: "1", more: true, gaps: [{ from: "1", to: "1", reason: "overloaded" }] });
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(query.bytes);
  const resume = { ...query, cursor: page.next };
  expect((await hub.waitRecords({ ...scope, grant: { ...ref, rev: "new" } }, resume)).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, resume)).items).toEqual([db]);
  const ended = endedWait(db, "resumed", 8);
  expect(await commit((tx) => putWait(tx, scope, ended, "a"))).toBe(true);
  await hooks.projected(scope, ended);
  expect(hub.running(root.user)[0]?.waiting).toBeUndefined();
});

test("the private standing adapter binds repeated scope and incarnation and persists the original cutoff", async () => {
  const { head, hooks, ports, permit } = fixture();
  const forget = { kind: "forgetStanding", key: "keeper", incarnation: "i" } as const;
  Object.assign(head, { sessionIncarnation: "i", target: forget.key, members: [] });
  const press = permit(forget, { ...control, sessionIncarnation: "i" });
  let calls = 0;
  ports.forgetStanding = async () => {
    calls++;
    return { state: "effective", value: { forgot: true, letGo: { words: 2, payloads: 1 }, cutoff: ref } };
  };
  const attempt = (chat: string, incarnation: string) => hooks.forgetStanding(root.user, chat, "keeper", incarnation, press, scope);
  expect((await attempt("else", "i")).forgot).toBe(false);
  expect((await attempt(root.chat, "other")).forgot).toBe(false);
  expect(await attempt(root.chat, "i")).toMatchObject({ forgot: true, cutoff: ref });
  head.sessionIncarnation = "new";
  expect(await attempt(root.chat, "i")).toMatchObject({ forgot: true, cutoff: ref });
  expect(calls).toBe(1);
});

test("unavailable model choices preserve the pending decision and only the selected choice can take effect", async () => {
  const x = await seated(fixture(), [failed]);
  try {
    await x.parked(1);
    const select = async (model: string) => {
      const command = { kind: "runOn", agent: agent.id, run, on: { model } } as const;
      return x.hub.command(scope, x.permit(command, { ...control, run, op: model, attempt: x.head.attempt }), command);
    };
    expect((await select("first")).receipt.state).toBe("pending");
    expect((await select("absent")).receipt.reason).toBe("unsupported");
    expect((await x.hub.receipt(scope, "first"))?.state).toBe("pending");
    expect((await select("next")).receipt.state).toBe("pending");
    expect((await x.hub.receipt(scope, "first"))?.reason).toBe("superseded");
    await x.commit(tx => endRunOn(tx, scope, run, agent.id, 70));
    expect((await x.hub.receipt(scope, "next"))?.reason).toBe("ended");
    expect(x.events).toEqual([]);
  } finally { await x.finish(); }
});

test("a chatless press uses its explicit root and cannot replay an operation from another space", async () => {
  const { hub, head, ports, seats, permit } = fixture();
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, members: [], target: agent.id });
  const owner = { ...scope, chat: undefined, path: { ...scope.path, space: "standalone" } };
  const variant = { kind: "retry", agent: agent.id, run } as const;
  const press = permit(variant, { ...control, run, sessionIncarnation: "i", attempt: "last" }, owner);
  ports.access = async (s) => Object.hasOwn(s, "chat") && s.chat === undefined && s.path.space === owner.path.space;
  ports.seat = async (s) => seats.hold({ user: s.user, session: s.path.space }, seats.latest);
  ports.again = async () => ({ state: "effective", value: "again" });
  expect(await hub.retry(root.user, run, agent.id, press, owner)).toBe("again");
  expect((await hub.receipt(owner, press.op))?.state).toBe("effective");
  expect(await hub.receipt(scope, press.op)).toBeUndefined();
  expect(await hub.pauseLane(root.user, root.chat, "records", press, owner)).toBe(false);
});

test("new leads and owed jobs obey their actual bindings and a lane release never clears an internal pause", async () => {
  const { hub, permit, head } = fixture();
  const lead = { ...member, kind: "lead" as const };
  head.members = [lead];
  const before = hub.hold(run);
  expect(before.agent!(agent, root)).toBeUndefined();
  expect((await hub.command(scope, permit(pause), pause)).receipt.affected).toEqual([lead.id]);
  const waiting = before.agent!(agent, root)!;
  hub.holds.add(run, "all");
  const release = { kind: "letGoLane", lane: "records" } as const;
  const resumed = waiting.until(new AbortController().signal);
  expect((await hub.command(scope, permit(release, { ...control, op: "let" }), release)).value).toBe(true);
  expect(waiting.held).toBe(true);
  expect(hub.running(root.user)[0]?.holds).toEqual(["user"]);
  hub.holds.drop(run, "all");
  await resumed;
  const tag = turnHold(root.user, root.chat, "tag");
  const form = { ...view, what: "job" as const, scope: { ...root, turn: "tag" } };
  for (const id of ["owed", "independent"]) {
    hub.started({ ...form, run: id });
    hub.holds.of(id, () => id === "owed" ? [tag] : []);
  }
  hub.holds.holdTurn(root.user, root.chat, "tag");
  expect(hub.running(root.user).filter((r) => r.held).map((r) => r.run)).toEqual(["owed"]);
});

test("a delayed restore cannot undo a newer lane decision", async () => {
  const { hub, hooks, ports, permit } = fixture();
  const read = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const access = ports.access;
  let visits = 0;
  ports.access = async (s, mode) => {
    if (mode === "restore" && ++visits === 2) {
      read.resolve();
      await resume.promise;
    }
    return access(s, mode);
  };
  const restoring = hooks.restore(scope, [{ kind: "lane", chat: root.chat, id: "records" }]);
  await read.promise;
  try {
    expect((await hub.command(scope, permit(pause), pause)).receipt.state).toBe("effective");
  } finally {
    resume.resolve();
    await restoring;
  }
  expect(hub.holds.laneHeld(root.user, root.chat, "records")).toBe(true);
});

test("revocation in the final head read blocks the destination", async () => {
  const { hub, head, ports, permit, state } = fixture();
  let reads = 0;
  let calls = 0;
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, target: agent.id });
  ports.head = async () => {
    if (++reads === 2) state.allowed = false;
    return head;
  };
  ports.again = async () => { calls++; return { state: "effective", value: "again" }; };
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const result = await hub.command(scope, permit(retry, { ...control, run, sessionIncarnation: "i", attempt: "last" }), retry);
  expect(calls).toBe(0);
  expect(result.receipt.state).toBe("refused");
});

test("wait bounds cannot exceed the committed position", async () => {
  const { hub, commit } = fixture();
  const record = fromRunWait(view, { on: "held", since: 3 }, "db", "a");
  await commit((tx) => putWait(tx, scope, { record }, null));
  for (const query of [{ after: "2" }, { before: "0" }, { before: "3" }, { after: "1", before: "1" }]) {
    expect((await hub.waitRecords(scope, query)).unavailable).toBe("stale");
  }
});

for (const backend of ["memory", "sqlite"] as const) {
  test(backend + " gates pending admission and ignores a late pause completion after release", async () => {
    const { hub, seat, permit } = fixture(backend === "sqlite" ? await folder() : undefined);
    const held = await seat();
    const pi = held.seat.harness;
    const original = pi.commit.bind(pi);
    const committed = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    pi.commit = async (change, context, options) => {
      pi.commit = original;
      const result = await original(change, context, options);
      committed.resolve();
      await resume.promise;
      return result;
    };
    const pausing = hub.command(scope, permit(pause), pause);
    try {
      await committed.promise;
      const gate = hub.hold("arrival").agent!(agent, root);
      expect(gate?.held).toBe(true);
      const release = { kind: "letGoLane", lane: "records" } as const;
      const press = permit(release, { ...control, op: "release" });
      expect((await hub.command(scope, press, release)).receipt.state).toBe("effective");
      expect(gate?.held).toBe(false);
    } finally {
      resume.resolve();
      held.release();
    }
    expect((await pausing).receipt.state).toBe("effective");
    expect((await hub.receipt(scope, control.op))?.state).toBe("effective");
    expect(hub.hold(run).agent!(agent, root)).toBeUndefined();
  });

  test(backend + " a retired session cannot publish over a replacement or leak a hold into a fork", async () => {
    const { hub, hooks, permit, ports, head, activation } = fixture(backend === "sqlite" ? await folder() : undefined);
    const old = { kind: "pauseSession", key: "keeper", incarnation: "i" } as const;
    Object.assign(head, { target: old.key, sessionIncarnation: old.incarnation });
    const press = permit(old, { ...control, sessionIncarnation: "i" });
    expect((await hub.command(scope, press, old)).value).toBe(true);
    const read = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let calls = 0;
    const access = ports.access;
    ports.access = async (s, mode) => {
      if (mode === "restore" && ++calls === 2) {
        read.resolve();
        await resume.promise;
      }
      return access(s, mode);
    };
    const restore = hooks.restore(scope, [{ kind: "session", id: old.key, chat: root.chat, incarnation: "i" }]);
    await read.promise;
    const current = new AbortController();
    activation.abort();
    ports.activation = (s, key) => s.path.branch === "fork" && key?.kind === "session" && key.incarnation === "new"
      ? { signal: current.signal, lifetime: "new" } : undefined;
    const fork = { ...scope, path: { ...scope.path, branch: "fork" } };
    try {
      await hooks.restore(fork, [{ kind: "session", id: old.key, chat: root.chat, incarnation: "new" }]);
      expect(hub.holds.sessionHeld(root.user, root.chat, old.key)).toBe(false);
      await expect(hooks.restore(scope, [{ kind: "session", id: old.key, chat: root.chat, incarnation: "i" }])).rejects.toThrow("hold_scope");
    } finally {
      resume.resolve();
    }
    await expect(restore).rejects.toThrow("hold_retired");
    expect(hub.holds.sessionHeld(root.user, root.chat, old.key)).toBe(false);
    expect((await hub.receipt(scope, press.op))?.state).toBe("effective");
    expect(await hub.receipt(fork, press.op)).toBeUndefined();
  });
}

test("the run generation, job lifetime, tagged turn and lane are distinct across branch activation", async () => {
  const { head, hub, hooks, ports, permit, activation } = fixture();
  const paused = { kind: "pause", run } as const;
  const job = { kind: "pauseJob", target: { job: "task", generation: "g", run: null, rev: "v" } } as const;
  const turn = { kind: "pauseTurn", turn: "tag" } as const;
  expect((await hub.command(scope, permit(pause), pause)).value).toBe(true);
  Object.assign(head, { run, target: run });
  expect((await hub.command(scope, permit(paused, { ...control, op: "run", run }), paused)).value).toBe(true);
  delete head.run;
  Object.assign(head, { target: "task", job: job.target });
  expect((await hub.command(scope, permit(job, { ...control, op: "job" }), job)).value).toBe(true);
  Object.assign(head, { turn: "tag", target: "tag" });
  expect((await hub.command(scope, permit(turn, { ...control, op: "turn", turn: "tag" }), turn)).value).toBe(true);
  expect(hub.holds.turnHeld(root.user, root.chat, "tag")).toBe(true);
  expect(hub.holds.jobCauseHeld(root.user, "task")).toBe(true);
  expect(hub.hold(run).held).toBe(true);
  const fork = { ...scope, path: { ...scope.path, branch: "other" }, generation: "g2" };
  activation.abort();
  const fresh = new AbortController();
  ports.activation = (s) => s.path.branch === fork.path.branch ? { signal: fresh.signal, lifetime: "live" } : undefined;
  hub.started({ ...view, generation: fork.generation });
  await hooks.restore(fork, [
    { kind: "turn", id: "tag", chat: root.chat }, { kind: "lane", id: pause.lane, chat: root.chat },
    { kind: "job", id: "task", generation: fork.generation }, { kind: "run", id: run, generation: fork.generation },
  ]);
  expect(hub.holds.turnHeld(root.user, root.chat, "tag")).toBe(false);
  expect(hub.holds.jobCauseHeld(root.user, "task")).toBe(false);
  expect(hub.hold(run).held).toBe(false);
  expect(hub.hold(run).agent!(agent, root)).toBeUndefined();
  await expect(hooks.restore(fork, [{ kind: "run", id: run, generation: "g" }])).rejects.toThrow("hold_scope");
});

test("authority lost during a conditional write rolls back the Pi destination and its receipt", async () => {
  const { hub, ports, permit, head, seat, state } = fixture();
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, target: agent.id });
  ports.again = async ({ tx, current }) => {
    const doc = await tx.doc(EFFECT, "retry", null);
    expect(current()).toBe(true);
    doc.effect = true;
    state.writing = false;
    return { state: "effective", value: "again" };
  };
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const press = permit(retry, { ...control, run, sessionIncarnation: "i", attempt: "last" });
  expect((await hub.command(scope, press, retry)).receipt.state).toBe("refused");
  expect(await hub.receipt(scope, press.op)).toBeUndefined();
  const held = await seat();
  try {
    expect(await held.seat.harness.snapshot(EFFECT, "retry", held.seat.own)).toBeUndefined();
  } finally {
    held.release();
  }
});

test("a revoked, closed or stale pending retry cannot run, but a proved terminal result is recoverable", async () => {
  const { hub, ports, permit, head, state, hooks, commit } = fixture();
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, target: agent.id });
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const press = permit(retry, { ...control, run, sessionIncarnation: "i", attempt: "last" });
  ports.again = async () => ({ state: "pending", event: "pending" });
  await hub.command(scope, press, retry);
  const original = (await hooks.pending(scope, press.op))!;
  if (original.variant.kind !== "retry") throw new Error("retry");
  const c = { ...original, variant: original.variant };
  let calls = 0;
  const use = () => commit((tx) => useRetry(tx, c, "pending", ports, async () => { calls++; return "again"; }, 55));
  state.allowed = false;
  expect(await use()).toBe(false);
  state.allowed = true;
  state.closing = true;
  expect(await use()).toBe(false);
  state.closing = false;
  head.rev = "other";
  expect(await use()).toBe(false);
  expect(calls).toBe(0);
  expect((await hub.receipt(scope, press.op))?.state).toBe("pending");
  expect(await commit((tx) => finishEffect(tx, c, "pending", { state: "refused", reason: "ended" }, 60))).toBe(true);
  head.rev = "v";
  expect(await use()).toBe(false);
  expect((await hub.receipt(scope, press.op))?.reason).toBe("ended");
});

test("a held SQLite route cancels while awaiting final access and releases its seat exactly once", async () => {
  const { hub, ports, seat, commit, state } = fixture(await folder());
  const record = fromRunWait(view, { on: "held", since: 3 }, "held", "a");
  await commit((tx) => putWait(tx, scope, { record }, null));
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const controller = new AbortController();
  let reads = 0;
  let released = 0;
  ports.access = async () => {
    if (++reads === 3) {
      entered.resolve();
      await resume.promise;
    }
    return true;
  };
  ports.seat = async (_, signal) => {
    expect(signal).toBe(controller.signal);
    const held = await seat();
    return { ...held, release() { released++; held.release(); } };
  };
  const page = hub.waitRecords(scope, { signal: controller.signal });
  await entered.promise;
  controller.abort();
  try {
    expect(await page).toMatchObject({ unavailable: "cancelled", items: [] });
    await hub.settled();
    expect(released).toBe(1);
    expect((await hub.waitRecords(scope, { signal: controller.signal })).unavailable).toBe("cancelled");
    expect(reads).toBe(3);
    expect(state.opened).toBe(0);
  } finally {
    resume.resolve();
  }
});

test("invalid or oversized wait inputs are rejected before opening any seat", async () => {
  const { hub, state, ports } = fixture();
  const limits = ports.limits(scope);
  const long = "x".repeat(limits.bytes + 1);
  expect((await hub.waitRecords(scope, { cursor: long })).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, { after: "01" })).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, { before: long })).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, { agent: long })).unavailable).toBe("overloaded");
  expect((await hub.waitRecords(scope, { scan: 1, seqs: [1, 2] })).unavailable).toBe("overloaded");
  expect((await hub.waitRecords(scope, { seqs: [0] })).unavailable).toBe("stale");
  expect((await hub.waitRecords(scope, { fields: "none" })).unavailable).toBe("unknown");
  await expect(hub.waitRecords({ ...scope, path: { ...scope.path, epoch: long } }, {})).rejects.toThrow("wait_scope");
  await expect(hub.waitRecords(scope, { bytes: 1 })).rejects.toThrow("wait_bytes");
  expect(state.opened).toBe(0);
});

test("the complete final row fits its exact envelope and a continuation authenticates effective limits", async () => {
  const { hub, commit, ports } = fixture();
  const record = fromRunWait(view, { on: "held", since: 3 }, "db", "a");
  await commit((tx) => putWait(tx, scope, { record }, null));
  const one = await hub.waitRecords(scope, {});
  const bytes = Buffer.byteLength(JSON.stringify(one));
  expect(await hub.waitRecords(scope, { bytes })).toEqual(one);
  const small = await hub.waitRecords(scope, { bytes: bytes - 1 });
  expect(small.items).toHaveLength(0);
  expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThan(bytes);
  await commit((tx) => putWait(tx, scope, { record: { ...record, id: "other" } }, null));
  const page = await hub.waitRecords(scope, { limit: 1 });
  expect(page.more).toBe(true);
  const limits = ports.limits(scope);
  ports.limits = () => ({ ...limits, bytes: limits.bytes - 1 });
  expect((await hub.waitRecords(scope, { limit: 1, cursor: page.next })).unavailable).toBe("stale");
});

test("a delayed question publication cannot resurrect an answer even across an authorization wait", async () => {
  const { hub, hooks, ports, head, permit, commit } = fixture();
  const ask: PlayerAsk = { agent, id: "q", call: "c", run, at: 4, text: "", state: "open", rev: "v" };
  const record: WaitRecord = { id: ask.id, scope: root, run, what: "turn", agent, since: 4, rev: "v",
    reason: { on: "player", question: ask.id, call: ask.call } };
  expect(await commit((tx) => putWait(tx, scope, { record, ask }, null))).toBe(true);
  const access = ports.access;
  let reads = 0;
  const read = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  ports.access = async (s, mode) => {
    if (mode === "restore" && ++reads === 2) {
      read.resolve();
      await resume.promise;
    }
    return access(s, mode);
  };
  const late = hooks.projected(scope, { record, ask });
  await read.promise;
  try {
    Object.assign(head, { run, target: ask.id });
    const answer = { kind: "answer", run, agent: agent.id, call: ask.call, question: ask.id, text: "" } as const;
    expect((await hub.command(scope, permit(answer, { ...control, run }), answer)).value).toBe(true);
  } finally {
    resume.resolve();
    await late;
  }
  expect(hub.running(root.user)[0]).toMatchObject({ asking: [], waits: [] });
});

test("receipt loss during replay exposes no recorded value and cannot repeat the effect", async () => {
  const { hub, permit, ports, head } = fixture();
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, target: agent.id });
  let calls = 0;
  ports.again = async () => { calls++; return { state: "effective", value: "again" }; };
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const press = permit(retry, { ...control, run, sessionIncarnation: "i", attempt: "last" });
  expect((await hub.command(scope, press, retry)).value).toBe("again");
  const access = ports.access;
  let receipt = 0;
  ports.access = async (s, mode) => mode === "receipt" ? ++receipt < 2 : access(s, mode);
  expect(await hub.receipt(scope, press.op)).toBeUndefined();
  expect((await hub.command(scope, press, retry)).value).toBeNull();
  ports.access = access;
  expect((await hub.receipt(scope, press.op))?.state).toBe("effective");
  expect(calls).toBe(1);
});

test("even a signed malformed nested answer or variant fails before destination access", async () => {
  const { hub, permit, hooks, state } = fixture();
  const target = { job: "task", run, generation: "g", question: "q", questionRev: "v", rev: "v" };
  const request = { kind: "answerJob", target, answer: { go: "on", askAt: 0.5 } } as const;
  expect((await hub.command(scope, permit(request, { ...control, run }), request)).receipt.state).toBe("refused");
  const nested = { ...pause, extra: { intent: scope.intent } };
  expect((await hub.command(scope, permit(nested), nested)).receipt.state).toBe("refused");
  const approval = { id: "approval", run, generation: "g", agent: agent.id, callId: "c", argsDigest: "input", tool: "t", lane: "l", rev: "v" };
  const answer = { go: true, reason: "extra" } as const;
  const press = permit({ kind: "approval", target: approval, answer }, { ...control, run });
  expect((await hooks.decide(scope, press, approval, answer)).receipt.state).toBe("refused");
  expect(state.opened).toBe(0);
});

test("a delayed run command cannot attach to a reused run in a different chat", async () => {
  const { hub, permit, head, ports } = fixture();
  Object.assign(head, { run, target: run });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  ports.head = async () => {
    entered.resolve();
    await resume.promise;
    return head;
  };
  const request = { kind: "pause", run } as const;
  const press = hub.command(scope, permit(request, { ...control, run }), request);
  await entered.promise;
  hub.started({ ...view, scope: { ...root, chat: "new" }, generation: "g2" });
  resume.resolve();
  expect((await press).receipt.state).toBe("refused");
  expect(hub.hold(run).held).toBe(false);
});

test("a release cannot lift the gate before commit and a rolled back pause does not stick", async () => {
  const { hub, permit, ports, state } = fixture();
  const access = ports.access;
  let revoke = true;
  ports.access = async (s, mode) => {
    if (mode === "command" && revoke && hub.holds.laneHeld(root.user, root.chat, pause.lane)) {
      state.writing = false;
      return false;
    }
    return access(s, mode);
  };
  expect((await hub.command(scope, permit(pause), pause)).receipt.state).toBe("refused");
  expect(hub.holds.laneHeld(root.user, root.chat, pause.lane)).toBe(false);
  revoke = false;
  state.writing = true;
  expect((await hub.command(scope, control, pause)).value).toBe(true);
  const release = { kind: "letGoLane", lane: "records" } as const;
  let compared = false;
  const current = ports.current;
  ports.current = (c, observed) => {
    if (c.variant.kind === "letGoLane") {
      compared = true;
      expect(hub.hold("other").agent!(agent, root)?.held).toBe(true);
    }
    return current(c, observed);
  };
  expect((await hub.command(scope, permit(release, { ...control, op: "drop" }), release)).value).toBe(true);
  expect(compared).toBe(true);
  expect(hub.hold("other").agent!(agent, root)).toBeUndefined();
});

test("wait page rejects a changed cut during its row read and never exposes mixed progress", async () => {
  const { hub, commit, seat } = fixture();
  const record = fromRunWait(view, { on: "held", since: 3 }, "held", "a");
  await commit((tx) => putWait(tx, scope, { record }, null));
  const held = await seat();
  const pi = held.seat.harness;
  const snapshot = pi.snapshot.bind(pi);
  let reads = 0;
  try {
    pi.snapshot = (async (...args: Parameters<typeof snapshot>) => {
      const row = await snapshot(...args);
      if (++reads === 2) await commit((tx) => putWait(tx, scope, endedWait(record, "resumed", 6), "a"));
      return row;
    }) as typeof snapshot;
    expect(await hub.waitRecords(scope, {})).toMatchObject({ unavailable: "stale", items: [] });
    expect((await hub.waitRecords(scope, {})).items[0]?.ended).toBe(6);
  } finally {
    pi.snapshot = snapshot;
    held.release();
  }
});

test("future arrivals inherit lane and session holds only within the admitted lifetime", async () => {
  const { hub, permit, hooks, head, activation, ports } = fixture();
  const session = { kind: "pauseSession", key: "keeper", incarnation: "i" } as const;
  expect((await hub.command(scope, permit(pause), pause)).value).toBe(true);
  Object.assign(head, { target: session.key, sessionIncarnation: "i" });
  expect((await hub.command(scope, permit(session, { ...control, op: "session", sessionIncarnation: "i" }), session)).value).toBe(true);
  const selectors = [
    { kind: "lane", chat: root.chat, id: pause.lane },
    { kind: "session", chat: root.chat, id: session.key, incarnation: "i" },
  ] as const;
  const later = { ...scope, generation: "g2", path: { ...scope.path, turn: "later" } };
  hub.started({ ...view, generation: later.generation });
  await hooks.restore(later, selectors);
  expect(hub.running(root.user)[0]?.holds).toEqual(["lane", "session"]);
  activation.abort();
  const next = new AbortController();
  ports.activation = () => ({ lifetime: "replacement", signal: next.signal });
  await hooks.restore(later, selectors);
  expect(hub.running(root.user)[0]?.holds).toEqual([]);
});

test("an uncertain destination can report a proved outcome without authorizing a second attempt", async () => {
  const { hub, permit, hooks, ports, commit, head, state } = fixture();
  Object.assign(head, { run, sessionIncarnation: "i", attempt: "last", exhausted: { checkpoint: "done" }, target: agent.id });
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const press = permit(retry, { ...control, run, sessionIncarnation: "i", attempt: "last" });
  ports.again = async () => ({ state: "uncertain", event: "attempt" });
  expect((await hub.command(scope, press, retry)).receipt.state).toBe("uncertain");
  const pending = (await hooks.pending(scope, press.op))!;
  if (pending.variant.kind !== "retry") throw new Error("retry");
  const c = { ...pending, variant: pending.variant };
  expect(await commit((tx) => useRetry(tx, c, "attempt", ports, async () => { throw new Error("repeated"); }, 52))).toBe(false);
  state.closing = true;
  state.allowed = false;
  expect(await commit((tx) => finishEffect(tx, c, "attempt", { state: "effective", value: "again" }, 53))).toBe(true);
  expect(await hub.receipt(scope, press.op)).toMatchObject({ state: "effective", effectiveAt: 53 });
});

const failed = { pieces: [], end: "cut" } as const;
const ok = { pieces: [{ text: "42" }] };
const retry = { kind: "retry", agent: agent.id, run } as const;
const change = { kind: "runOn", agent: agent.id, run, on: { model: "second", effort: "high" } } as const;

async function seated(f: ReturnType<typeof fixture>, answers: readonly Answer[], resume = false, calls?: number,
  alternate?: { answers: Answer[]; tools?: ReturnType<typeof tool>[]; current(): boolean; before?(call: number): Promise<void> }) {
  const held = await f.seat();
  const { seat } = held;
  const conversation = await seat.conversation(agent.id, seat.own);
  const loop = await seat.loop(conversation, { fresh: !resume }, seat.own, () => ({ run, what: "turn", agent, scope: root }));
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, root, run, clock, f.hub.hold(run));
  const terms = callTerms({ ...DEFAULT_SETTINGS, model: { ...DEFAULT_SETTINGS.model, retries: 1, retryWait: 60_000, retryMost: 60_000 } });
  const other = scriptedModel(alternate?.answers ?? [], { clock, id: "second", provider: "balance" });
  const rig = await rigAgent(agent, answers, {
    trace, clock, recorder, loop, terms, tools: alternate?.tools, limits: { calls }, connection: "local", settings: () => ({ effort: "low" }),
    ...(alternate?.before ? { evidence: {
      async begin({ call }) {
        await alternate.before!(call);
        return { async check() {}, async payload() {}, async transport() {}, async response() {}, async repeat() { throw new Error("repeat"); } };
      },
      async admit() { throw new Error("tool"); },
    } } : {}),
  });
  const events: ControlEvent[] = [];
  const activations: string[] = [];
  const detach = f.hooks.actor({
    seat, runner: rig.runner, trace, scope, event: e => events.push(e),
    resolve: on => alternate && on.connection === "other" ? {
      route: { model: other.model, thinkingLevel: on.effort, connection: "other", streamFn: other.streamFn },
      current: alternate.current,
    } : on.connection === "local" ? {
      route: { model: { ...rig.scripted.model, id: on.model }, thinkingLevel: on.effort, connection: on.connection,
        streamFn: (...args) => { activations.push(on.model); return rig.scripted.streamFn(...args); } },
      current: () => true,
    } : undefined,
  });
  const work = rig.runner.start(resume ? { resume: true } : { messages: [user("1")] });
  async function parked(attempt: number) {
    const watch = (await seat.harness.watchDoc(LiveDoc, conversation, seat.own))!;
    const seen = Promise.withResolvers<void>();
    const read = (live: typeof watch.value) => {
      if (live.generation?.retry && live.generation.attempt === attempt) seen.resolve();
    };
    try {
      read(watch.value);
      watch.start(async call => { if (call.kind === "value") read(call.value); });
      await Promise.race([seen.promise, work.done.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
    } finally {
      await watch.stop();
    }
    const pi = await f.commit(tx => generationPin(tx, conversation));
    expect(pi).toMatchObject({ phase: "retry", attempt, conversationId: conversation });
    Object.assign(f.head, { target: agent.id, run, attempt: "try-" + attempt, pi });
    return pi!;
  }
  const press = (op: string, variant: typeof retry | typeof change) =>
    f.permit(variant, { ...control, run, attempt: f.head.attempt!, op });
  async function finish() {
    work.stop();
    await work.done;
    detach();
    held.release();
  }
  return { ...f, ...rig, other, activations, events, conversation, work, parked, press, finish, held };
}

for (const storage of ["memory", "sqlite"]) {
  test(`LiveHub releases one real seated retry and selects the next request on ${storage}`, async () => {
    const x = await seated(fixture(storage === "memory" ? undefined : await folder()), [failed, ok]);
    try {
      const pi = await x.parked(1);
      const apply = x.press("change", change);
      expect((await x.hub.command(scope, apply, change)).receipt.state).toBe("pending");
      expect(x.activations).toEqual([]);
      x.hub.holds.add(run, "owner");
      expect((await x.hub.command(scope, x.press("held", retry), retry)).value).toBeNull();
      x.hub.holds.drop(run, "owner");
      x.head.pi = { ...pi, attempt: 2 };
      expect((await x.hub.command(scope, x.press("old", retry), retry)).value).toBeNull();
      x.head.pi = pi;
      const press = x.press("release", retry);
      const second = x.press("second", retry);
      const [a, b, duplicate] = await Promise.all([press, second, press].map(c => x.hub.command(scope, c, retry)));
      expect(a?.value).toBe("now");
      expect(duplicate).toEqual(a);
      expect(b?.value).toBeNull();
      expect(await x.work.done).toMatchObject({ status: "done" });
      expect(x.scripted.requests.map(r => r.model)).toEqual(["model-of-a", "second"]);
      expect(x.scripted.requests[1]!.options).toMatchObject({ reasoning: "high" });
      expect(x.events).toEqual([{ kind: "tried_again", call: 2, how: "now" },
        { kind: "runs_on", call: 2, connection: "local", model: "second", effort: "high" }]);
      expect((await x.hub.receipt(scope, apply.op))?.state).toBe("effective");
    } finally { await x.finish(); }
  });
}

test("the exact Pi release rolls back with the receipt when the grant is lost in the writer", async () => {
  const x = await seated(fixture(), [failed, ok]);
  try {
    const pi = await x.parked(1);
    const harness = x.held.seat.harness;
    const interrupt = harness.interruptGenerationRetry.bind(harness);
    const press = x.press("release", retry);
    harness.interruptGenerationRetry = async (...args) => {
      const staged = await interrupt(...args);
      expect(staged).toBe(true);
      x.state.allowed = false;
      return staged;
    };
    try {
      expect((await x.hub.command(scope, press, retry)).value).toBeNull();
    } finally {
      harness.interruptGenerationRetry = interrupt;
      x.state.allowed = true;
    }
    expect(await x.hub.receipt(scope, press.op)).toBeUndefined();
    expect(await x.commit(tx => generationPin(tx, x.conversation))).toEqual(pi);
    expect(x.scripted.requests).toHaveLength(1);
    expect(x.events).toEqual([]);
    expect((await x.hub.command(scope, press, retry)).value).toBe("now");
    expect((await x.work.done).status).toBe("done");
    expect(x.events).toEqual([{ kind: "tried_again", call: 2, how: "now" }]);
  } finally { await x.finish(); }
});

test("an override admitted after the request cut leaves that call alone and survives later retries", async () => {
  const writing = gate();
  const x = await seated(fixture(), [{ pieces: [{ hold: writing }], end: "cut" }, failed, ok]);
  try {
    await x.scripted.received(1);
    const pi = await x.commit(tx => generationPin(tx, x.conversation));
    expect(pi?.phase).toBe("request");
    Object.assign(x.head, { target: agent.id, run, pi, attempt: "active" });
    const choiceHead = structuredClone(x.head);
    const choose = x.press("change", change);
    x.ports.head = async (_tx, c) => c.variant.kind === "runOn" ? choiceHead : x.head;
    x.ports.current = (c, observed) => digest(observed) === digest(c.variant.kind === "runOn" ? choiceHead : x.head);
    expect((await x.hub.command(scope, choose, change)).receipt.state).toBe("pending");
    expect((await x.hub.command(scope, x.press("early", retry), retry)).value).toBeNull();
    expect(x.activations).toEqual([]);
    expect(x.events).toEqual([]);
    writing.open();
    await x.parked(1);
    expect((await x.hub.command(scope, x.press("one", retry), retry)).value).toBe("now");
    // Only one retry is configured. The previous route's failure no longer
    // consumes it when the new model's first request fails.
    await x.parked(2);
    expect((await x.hub.receipt(scope, choose.op))?.state).toBe("effective");
    expect((await x.hub.command(scope, x.press("two", retry), retry)).value).toBe("now");
    expect((await x.work.done).status).toBe("done");
    expect(x.scripted.requests.map(r => r.model)).toEqual(["model-of-a", "second", "second"]);
    expect(x.events.map(e => e.kind)).toEqual(["tried_again", "runs_on", "tried_again"]);
  } finally { writing.open(); await x.finish(); }
});

for (const loss of ["grant", "closure", "revision", "activation", "model"]) {
  test(`a delayed Run On loses its ${loss} before the actual request`, async () => {
    const x = await seated(fixture(), [failed, ok]);
    const wait = gate();
    const blocked = gate();
    try {
      await x.parked(1);
      const apply = x.press("change", change);
      expect((await x.hub.command(scope, apply, change)).receipt.state).toBe("pending");
      const resolve = x.ports.resolveModel!;
      x.ports.resolveModel = async (...args) => {
        blocked.open();
        await wait.opened;
        if (loss === "model") return undefined;
        return resolve(...args);
      };
      expect((await x.hub.command(scope, x.press("release", retry), retry)).value).toBe("now");
      await Promise.race([blocked.opened, x.work.done.then(() => { throw new Error("early_exit"); })]);
      if (loss === "grant") x.state.allowed = false;
      if (loss === "closure") x.state.closing = true;
      if (loss === "revision") x.head.rev = "new";
      if (loss === "activation") x.activation.abort();
      wait.open();
      await x.work.done;
      expect(x.events).toEqual([]);
      expect(x.scripted.requests).toHaveLength(1);
      expect(x.activations).toEqual([]);
      expect((await x.hub.receipt(scope, apply.op))?.state).toBe("pending");
    } finally { wait.open(); await x.finish(); }
  });
}

test("an exhausted call budget confirms neither control at the request gate", async () => {
  const x = await seated(fixture(), [failed, ok], false, 1);
  try {
    await x.parked(1);
    const choose = x.press("change", change);
    expect((await x.hub.command(scope, choose, change)).receipt.state).toBe("pending");
    expect((await x.hub.command(scope, x.press("release", retry), retry)).value).toBe("now");
    expect((await x.work.done).status).toBe("limit");
    expect(x.scripted.requests).toHaveLength(1);
    expect(x.events).toEqual([]);
    expect((await x.hub.receipt(scope, choose.op))?.state).toBe("pending");
  } finally { await x.finish(); }
});

const switchTo = { ...change, on: { ...change.on, connection: "other" } };

test("an in-flight stream keeps its route and only the next call uses the selected connection", async () => {
  const writing = gate();
  const x = await seated(fixture(), [{ pieces: [{ hold: writing }], end: "cut" }], false, undefined,
    { answers: [ok], current: () => true });
  try {
    await x.scripted.received(1);
    const pi = await x.commit(tx => generationPin(tx, x.conversation));
    Object.assign(x.head, { target: agent.id, run, pi, attempt: "active" });
    const previous = x.runner.requestRoute(x.trace)!;
    expect(previous.activate(false, () => true, () => { throw new Error("in_flight"); })).toBe(false);
    const observed = structuredClone(x.head);
    x.ports.head = async (_tx, c) => c.variant.kind === "runOn" ? observed : x.head;
    x.ports.current = (c, read) => digest(read) === digest(c.variant.kind === "runOn" ? observed : x.head);
    const select = x.press("select", switchTo);
    expect((await x.hub.command(scope, select, switchTo)).receipt.state).toBe("pending");
    expect(x.other.requests).toHaveLength(0);
    expect(x.events).toEqual([]);
    writing.open();
    await x.parked(1);
    expect(previous.activate(false, () => true, () => { throw new Error("stale"); })).toBe(false);
    expect((await x.hub.command(scope, x.press("release", retry), retry)).value).toBe("now");
    expect(await x.work.done).toMatchObject({ status: "done", usage: { calls: 2 } });
    expect(x.scripted.requests.map(r => r.model)).toEqual(["model-of-a"]);
    expect(x.other.requests).toHaveLength(1);
    expect(x.other.requests[0]).toMatchObject({ model: "second", options: { reasoning: "high" } });
    expect(x.recorder.of("call_started").map(({ event }) => [event.connection, event.model])).toEqual([
      ["local", "model-of-a"], ["other", "second"],
    ]);
    expect(x.events).toEqual([{ kind: "tried_again", call: 2, how: "now" }, { kind: "runs_on", call: 2, ...switchTo.on }]);
    expect((await x.hub.receipt(scope, select.op))?.state).toBe("effective");
  } finally { writing.open(); await x.finish(); }
});

test("an unsupported selection and a route retired while request evidence is pending never reach either stream", async () => {
  const blocked = gate();
  const resume = gate();
  let valid = true;
  const x = await seated(fixture(), [failed], false, undefined, {
    answers: [ok], current: () => valid, async before(call) {
      if (call === 2) { blocked.open(); await resume.opened; }
    },
  });
  try {
    await x.parked(1);
    valid = false;
    expect((await x.hub.command(scope, x.press("bad", switchTo), switchTo)).receipt.reason).toBe("unsupported");
    valid = true;
    const select = x.press("select", switchTo);
    expect((await x.hub.command(scope, select, switchTo)).receipt.state).toBe("pending");
    expect((await x.hub.command(scope, x.press("release", retry), retry)).value).toBe("now");
    await Promise.race([blocked.opened, x.work.done.then(() => { throw new Error("early_exit"); })]);
    expect(x.events).toEqual([]);
    valid = false;
    resume.open();
    await x.work.done;
    expect(x.scripted.requests).toHaveLength(1);
    expect(x.other.requests).toHaveLength(0);
    expect(x.events).toEqual([]);
    expect((await x.hub.receipt(scope, select.op))?.state).toBe("pending");
  } finally { resume.open(); await x.finish(); }
});

test("a reused hub run and an old seated actor cannot be joined by a late press", async () => {
  const x = await seated(fixture(), [failed, ok]);
  try {
    const pi = await x.parked(1);
    const release = x.press("release", retry);
    const select = x.press("select", change);
    const entered = gate();
    const resume = gate();
    x.ports.head = async () => { entered.open(); await resume.opened; return x.head; };
    const command = x.hub.command(scope, release, retry);
    await entered.opened;
    x.hub.ended(run);
    x.hub.started(view);
    resume.open();
    expect((await command).value).toBeNull();
    expect((await x.hub.command(scope, select, change)).receipt.state).toBe("refused");
    expect(await x.commit(tx => generationPin(tx, x.conversation))).toEqual(pi);
    expect(x.scripted.requests).toHaveLength(1);
    expect(x.events).toEqual([]);
  } finally { await x.finish(); }
});

test("the next request after a tool round stays on the same placed submission", async () => {
  const writing = gate();
  const x = await seated(fixture(), [{ pieces: [{ hold: writing }, { call: "check" }] }], false, undefined,
    { answers: [ok], current: () => true, tools: [tool("check", async () => said("1"))] });
  try {
    await x.scripted.received(1);
    const pi = await x.commit(tx => generationPin(tx, x.conversation));
    Object.assign(x.head, { target: agent.id, run, pi, attempt: "active" });
    const select = x.press("select", switchTo);
    expect((await x.hub.command(scope, select, switchTo)).receipt.state).toBe("pending");
    writing.open();
    expect(await x.work.done).toMatchObject({ status: "done" });
    expect(x.scripted.requests).toHaveLength(1);
    expect(x.other.requests.map(r => r.model)).toEqual(["second"]);
    expect(x.events).toEqual([{ kind: "runs_on", call: 2, ...switchTo.on }]);
  } finally { writing.open(); await x.finish(); }
});

for (const outcome of ["memory", "sqlite", "parked", "revoked", "attachment", "revoked-open", "stopped", "withdrawn", "expired", "unbacked"] as const) test(`authenticated Team player question finishes once on ${outcome}`, async () => {
  const dir = ["sqlite", "parked", "revoked", "attachment", "revoked-open"].includes(outcome) ? await folder() : undefined;
  const location = { user: root.user, chat: CHAT, session: "s1", turn: run };
  const owner = { ...scope, chat: CHAT, path: { ...scope.path, turn: run } };
  const caller = { id: "caller", definition: "lead" };
  const open = Promise.withResolvers<PlayerAsk>();
  const state = { allowed: true, now: 52 };
  const deadline = Date.now() + 60_000;
  let f = fixture(dir, location);
  let held = await f.seat();
  const actor: SpeechActor = {
    seat: held.seat, scope: { ...location, host: owner.host, principal: "speaker", grant: ref, generation: "g", path: owner.path },
    run, agent: caller, checkpoint: "original", what: "turn", current: () => true,
    ...(outcome === "expired" ? { expires: deadline } : {}),
  };
  const speech = createSpeech({
    actor: async () => actor, recover: async () => actor, now: () => state.now,
    check: async (_tx, proof) => () => state.allowed && proof.checkpoint === "original" &&
      proof.attachments.length === 1 && proof.attachments[0]?.digest === digest("C"),
    record: async (tx, _proof, event, op) => {
      if (event.kind === "spoke" && (event.wake || event.urgent)) throw Error("player_flags");
      const doc = await tx.doc(EFFECT, "trace", null);
      doc[event.kind] = Number(doc[event.kind] ?? 0) + 1;
      return { op, index: 0, attempt: "first", state: "committed", changes: [], prior: [], resultRefs: [], seq: "1" };
    },
    projected: async (scope, wait) => {
      await f.hooks.projected(owner, wait);
      if (wait.ask) open.resolve(wait.ask);
    },
  });
  f.ports.answer = speech.answer;
  const openStage = (resume: boolean) => stage({
    seat: held.seat, team: { speech }, lead: caller, views: { "world:scene": resume && outcome === "attachment" ? "E" : "C" }, ...(resume ? { resume: true } : {}),
    files: { ".agents/lead.md": definition("lead", { model: "speaker", tools: ["say"] }, "").replace("model:", 'speaks: ["@player"]\nmodel:') },
    models: { speaker: resume ? [{ pieces: [{ text: "B" }] }] : [
      ...(outcome === "memory" ? [{ pieces: [{ call: "say", args: { to: "@player", text: "D", attach: ["world:scene"], wake: true, urgent: true, for: "owed" }, id: "show" }] }] : []),
      { pieces: [{ call: "say", args: { to: "@player", text: "A", wait: true, urgent: true, for: "owed", attach: ["world:scene", "world:missing"] }, id: "ask" }] },
      { pieces: [{ text: "B" }] },
    ] },
  });
  let s = await openStage(false);
  try {
    let played = await s.play("start", run);
    const ask = await Promise.race([open.promise, played.done.then(() => { throw Error(JSON.stringify(s.trace.of("tool_ended"))); })]);
    expect(ask).toMatchObject({ agent: caller, run, call: "ask", text: "A", attach: ["world:scene"] });
    expect(f.hub.running(root.user)[0]?.asking).toEqual([ask]);
    async function sleeping() {
      const parked = Promise.withResolvers<TaskId>();
      const observe = (graph: TaskGraph) => {
        for (const task of Object.values(graph.tasks)) {
          if (task.kind === "pi.tool" && task.state.status === "sleeping" && task.state.signals?.some(key => key.key === ask.id)) parked.resolve(task.id);
        }
      };
      const sub = await held.seat.harness.observeTaskGraph({
        advance(call) { if (call.kind === "value") observe(call.value); },
        end() {},
      }, held.seat.own);
      observe(sub.value);
      return parked.promise.finally(() => sub.detach());
    }
    async function reopen() {
      held.release();
      await f.seats.close();
      await s.close();
      f = fixture(dir, location);
      held = await f.seat();
      actor.seat = held.seat;
      f.ports.answer = speech.answer;
    }
    if (dir) {
      if (outcome === "parked" || outcome === "revoked-open") await sleeping();
      await reopen();
      const restored = await readWait(held.seat, owner, ask.id);
      expect(restored?.ask).toEqual(ask);
      await f.hooks.projected(owner, restored!);
      expect(f.hub.running(root.user)[0]?.asking).toEqual([ask]);
    }
    Object.assign(f.head, { run, target: ask.id, rev: ask.rev, turn: run });
    const text = dir ? "blue" : "";
    const variant = { kind: "answer", run, agent: caller.id, call: ask.call, question: ask.id, text } as const;
    const press = (op: string, expectedRev = ask.rev) => {
      const c = f.permit(variant, { ...control, op, run, turn: run, expectedRev }, owner);
      return f.hub.answer(root.user, run, caller.id, ask.call, text, c, owner);
    };
    if (outcome === "revoked-open") {
      state.allowed = false;
      s = await openStage(true);
      const resumed = await s.play("start", run);
      expect((await resumed.done).status).toBe("done");
      expect(await readWait(held.seat, owner, ask.id)).toMatchObject({ outcome: "withdrawn" });
      expect(await press("late")).toBe(false);
      expect(f.hub.running(root.user)[0]?.asking).toEqual([]);
      expect(await held.seat.harness.snapshot(EFFECT, "trace", held.seat.own)).toEqual({ spoke: 1 });
      return;
    }
    if (outcome === "stopped" || outcome === "withdrawn" || outcome === "unbacked" || outcome === "expired") {
      const task = await sleeping();
      if (outcome === "stopped") played.stop();
      else if (outcome === "unbacked") {
        await f.commit(tx => tx.signal(task, PLAYER_SIGNAL, ask.id, { id: ask.id, rev: ask.rev }));
      } else {
        if (outcome === "expired") {
          expect(await f.commit(tx => speech.end(tx, owner, ask.id, ask.rev, "expired"))).toBeUndefined();
          state.now = deadline;
          expect(await press("too-late")).toBe(false);
        }
        const ended = await f.commit(tx => speech.end(tx, owner, ask.id, ask.rev, outcome));
        expect(ended?.outcome).toBe(outcome);
        await f.hooks.projected(owner, ended!);
      }
      await played.done;
      expect(await readWait(held.seat, owner, ask.id)).toMatchObject({ outcome: outcome === "unbacked" ? "withdrawn" : outcome });
      expect(await press("late")).toBe(false);
      expect(f.hub.running(root.user)[0]?.asking).toEqual([]);
      expect(await held.seat.harness.snapshot(EFFECT, "trace", held.seat.own)).toEqual({ spoke: 1 });
      return;
    }
    expect(await press("stale", "old")).toBe(false);
    state.allowed = false;
    expect(await press("revoked")).toBe(false);
    state.allowed = true;
    expect(await press("ok")).toBe(true);
    expect(await press("ok")).toBe(true);
    expect(await press("other")).toBe(false);
    if (dir) {
      await reopen();
      if (outcome === "revoked") state.allowed = false;
      s = await openStage(true);
      played = await s.play("start", run);
    }
    expect((await played.done).status).toBe("done");
    expect(f.hub.running(root.user)[0]?.asking).toEqual([]);
    if (outcome === "memory") expect(s.trace.of("tool_ended")[0]?.event.result).toMatchObject({ details: { answer: "shown" } });
    expect(await held.seat.harness.snapshot(EFFECT, "trace", held.seat.own)).toEqual({ spoke: outcome === "memory" ? 2 : 1, player_answered: 1 });
    expect(await readWait(held.seat, owner, ask.id)).toMatchObject({ outcome: "answered" });
    const result = s.models.speaker!.requests.at(-1)!.messages.find(m => m.role === "toolResult");
    expect(result && textOf(result)).toBeTruthy();
    if (outcome === "revoked" || outcome === "attachment") {
      expect(result && textOf(result)).not.toContain(text);
      expect(s.trace.of("tool_ended").at(-1)?.event.result).toMatchObject({ details: { answer: "revoked" } });
      return;
    }
    if (text) expect(result && textOf(result)).toContain(text);
    expect(s.trace.of("tool_ended").at(-1)?.event.result).toMatchObject({ details: { answer: "answered" } });
  } finally {
    await s.close();
    held.release();
  }
});

test("authenticated Team verifies the actual standing destination in Pi and drops revoked slots without waking", async () => {
  const dir = await folder();
  const location = { user: root.user, chat: CHAT, session: "s1", turn: run };
  const f = fixture(dir, location);
  const held = await f.seat();
  const caller = { id: "caller", definition: "lead" };
  const actor: SpeechActor = {
    seat: held.seat, scope: { ...location, host: scope.host, principal: "speaker", grant: ref, generation: "g", path: { ...scope.path, turn: run } },
    run, agent: caller, checkpoint: "original", what: "turn", current: () => true,
  };
  const destinations: string[] = [];
  const speech = createSpeech({
    actor: async () => actor, recover: async () => actor, now: f.ports.clock.now,
    check: async (_tx, proof) => {
      if (proof.destination !== undefined) destinations.push(proof.call);
      return () => proof.scope.grant.digest === ref.digest && proof.membershipRev === "m1" &&
        proof.target === "ensemble:watch" && (proof.destination === undefined || proof.call === "accepted");
    },
    record: async () => { throw Error("unexpected_player"); },
    projected: f.hooks.projected,
  });
  const team: { speech: typeof speech; standing?: Standing } = { speech };
  const s = await stage({
    seat: held.seat, lead: caller, team,
    files: {
      ".agents/lead.md": definition("lead", { model: "speaker", tools: ["say"] }, "").replace("model:", 'speaks: ["@ensemble:watch"]\nmodel:'),
      ".agents/ensemble.md": definition("ensemble", { model: "speaker", tools: [] }, "").replace("model:", "standing: true\nmodel:"),
    },
    models: { speaker: [
      ...["denied", "parked", "accepted"].map(id => ({ pieces: [{ id, call: "say", args: { to: "@Reed", text: id, wake: id === "parked", wait: id === "parked" } }] })),
      { pieces: [{ text: "B" }] },
    ] },
  });
  const records = new StandingRecords(f.seats, f.store!, () => f.seats.latest, log, s.clock);
  const standing = team.standing = new Standing({
    chat: s.env.chat, store: s.env.store, log, now: () => 52, ids: () => crypto.randomUUID(),
    head: async () => location, hostWord() {}, holds: f.hub.holds, records,
    ownerRun: async () => { throw Error("unexpected_wake"); },
    guidance: scope => loadGuidance(s.env.files, scope),
    names: {
      played: async (_at, words, definition) => {
        if ((definition === undefined && words === "Reed") || (definition === "ensemble" && words === "watch")) {
          return { id: "watch", name: "Reed", playedBy: { definition: "ensemble", key: "ensemble:watch" }, membershipRev: "m1" };
        }
      },
    },
  });
  let conversation;
  try {
    expect((await (await s.play("start", run)).done).status).toBe("done");
    expect(destinations).toEqual(["denied", "parked", "accepted"]);
    expect(s.trace.of("tool_ended").map(t => t.event.result.details)).toEqual([
      { said: "@ensemble:watch", answer: "off" }, { said: "@ensemble:watch", answer: "off" }, { said: "@ensemble:watch", answer: "given" },
    ]);
    conversation = await records.ensureConversation(root.user, CHAT, "ensemble:watch");
    expect((await held.seat.queuedSaid(conversation, held.seat.own)).map(t => t.data.text)).toEqual(["accepted"]);
  } finally {
    await standing.close();
    await s.close();
    held.release();
    await f.seats.close();
  }
  const reopened = await fixture(dir, location).seat();
  try {
    const queued = await reopened.seat.queuedSaid(conversation, reopened.seat.own);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ startsRun: false, data: { text: "accepted", to: "ensemble:watch" } });
  } finally { reopened.release(); }
});
