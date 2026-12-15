// §5.1. Invented owner presses, current stretches and parked waits over real
// Pi Durable seats. The host mandate is independent of the request under test.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tx } from "@earendil-works/pi-durable";
import type { Control, OwnerCommand, OwnerScope, PlayerAsk, WaitRecord } from "../../src/contract";
import { Seats } from "../../src/durable/seats";
import { LiveHub } from "../../src/harness/live";
import { endRunOn, finishEffect, useRunOn } from "../../src/harness/controls/commands";
import { digest, family } from "../../src/harness/controls/identity";
import type { ControlHooks, ControlPorts } from "../../src/harness/controls/ports";
import type { ControlHead, LiveMember } from "../../src/harness/controls/targets";
import { endedWait, fromRunWait, fromWaitView, putWait, readWait } from "../../src/harness/controls/waits";
import { turnHold } from "../../src/jobs/hold";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";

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

function fixture(dir?: string) {
  const seats = new Seats(dir ? {
    file: async () => join(dir, "book.sqlite"),
    earlierSessions: async () => [],
    earlier: async () => join(dir, "earlier.sqlite"),
  } : undefined, log, DEFAULT_SETTINGS.durable);
  hosts.push(seats);
  const seat = () => seats.hold(root, seats.latest);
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
  const ports: ControlPorts = {
    clock: { now: () => 52 },
    closing: () => state.closing,
    seat: async () => { state.opened++; return seat(); },
    owner: {
      authorize: async ({ argsDigest, ...request }, phase) => {
        events.push(phase);
        return (phase === "admission" || state.allowed) && mandates.get(request.control.op) === argsDigest && digest(request) === argsDigest;
      },
    },
    access: async (s, mode) => s.user === root.user && s.chat === root.chat && s.host === scope.host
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
    retry: async () => ({ state: "effective", value: "now" }),
    resolveModel: async ({ command }, prior) => command.on.model === "absent" ? undefined
      : { connection: "local", model: "first", effort: "low", ...prior, ...command.on },
  };
  const hub = new LiveHub({ controls: ports });
  hub.started(view);
  return { hub, seats, head, hooks, ports, seat, commit, permit, events, state };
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
  expect(events.slice(-2)).toEqual(["admission", "effect"]);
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
  expect(next.events).toEqual(["admission"]);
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

test("runOn is pending until applied, reauthorized, isolated and durable across a restart", async () => {
  const dir = await folder();
  const first = fixture(dir);
  const choice = { kind: "runOn", run, agent: agent.id, on: { effort: "high" } } as const;
  Object.assign(first.head, { run, target: agent.id });
  const press = first.permit(choice, { ...control, run });
  expect(await first.hub.runOn(root.user, run, agent.id, choice.on, press, scope)).toBe(true);
  expect((await first.hub.receipt(scope, press.op))?.state).toBe("pending");
  await first.seats.close();
  const next = fixture(dir);
  next.permit(choice, press);
  const seen: boolean[] = [];
  const use = (user = agent.id) => next.commit((tx) => useRunOn(tx, scope, run, user, next.ports.owner, async ({ on }, initial) => {
    seen.push(initial);
    return on.model === "first" && on.effort === "high";
  }, 70));
  expect(await use("other")).toBe(false);
  next.state.allowed = false;
  expect(await use()).toBe(false);
  next.state.allowed = true;
  expect(await use()).toBe(true);
  expect(await use()).toBe(true);
  expect(seen).toEqual([true, false]);
  expect((await next.hub.receipt(scope, press.op))?.effectiveAt).toBe(70);
  await next.commit((tx) => endRunOn(tx, scope, run, agent.id, 72));
  expect(await use()).toBe(false);
});

test("a pending retry joins its original event and never reruns on read or duplicate", async () => {
  const { hub, head, permit, ports, hooks, commit } = fixture();
  Object.assign(head, { run, target: agent.id });
  const retry = { kind: "retry", run, agent: agent.id } as const;
  const press = permit(retry, { ...control, run });
  let calls = 0;
  ports.retry = async () => { calls++; return { state: "pending", event: "try" }; };
  expect(await hub.retry(root.user, run, agent.id, press, scope)).toBeNull();
  const candidate = (await hooks.pending(scope, press.op))!;
  if (candidate.variant.kind !== "retry") throw new Error("retry");
  const exact = { ...candidate, variant: candidate.variant };
  expect(await commit((tx) => finishEffect(tx, exact, "wrong", { state: "effective", value: "now" }, 55))).toBe(false);
  expect(await commit((tx) => finishEffect(tx, exact, "try", { state: "effective", value: "now" }, 56))).toBe(true);
  expect(await hub.retry(root.user, run, agent.id, press, scope)).toBe("now");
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
    next.hooks.projected(scope, state);
    expect(next.hub.running(root.user)[0]?.asking).toEqual([ask]);
    const answer = { kind: "answer", run, agent: agent.id, call: ask.call, question: ask.id, text: "" } as const;
    const press = next.permit(answer, { ...control, run });
    expect(await next.hub.answer(root.user, run, agent.id, "other", "", press, scope)).toBe(false);
    expect(await next.hub.answer(root.user, run, agent.id, ask.call, "changed", press, scope)).toBe(false);
    expect(await next.hub.answer(root.user, run, agent.id, ask.call, "", press, scope)).toBe(true);
    expect(next.hub.running(root.user)[0]?.asking).toEqual([]);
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
      hooks.projected(scope, { record, ask });
      const ended = endedWait(record, cause, 8);
      expect(await commit((tx) => putWait(tx, scope, ended, "v"))).toBe(true);
      hooks.projected(scope, ended);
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
  hooks.projected(scope, { record: db });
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
  hooks.projected(scope, ended);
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
  const { hub, head, commit, permit, ports } = fixture();
  Object.assign(head, { run, target: agent.id });
  const select = async (model: string) => {
    const command = { kind: "runOn", agent: agent.id, run, on: { model } } as const;
    return hub.command(scope, permit(command, { ...control, run, op: model }), command);
  };
  expect((await select("first")).receipt.state).toBe("pending");
  expect((await select("absent")).receipt.reason).toBe("unsupported");
  expect((await hub.receipt(scope, "first"))?.state).toBe("pending");
  expect((await select("next")).receipt.state).toBe("pending");
  expect((await hub.receipt(scope, "first"))?.reason).toBe("superseded");
  await commit((tx) => endRunOn(tx, scope, run, agent.id, 70));
  expect((await hub.receipt(scope, "next"))?.reason).toBe("ended");
  expect(await commit((tx) => useRunOn(tx, scope, run, agent.id, ports.owner, async () => true, 72))).toBe(false);
});

test("a chatless press uses its explicit root and cannot replay an operation from another space", async () => {
  const { hub, head, ports, seats, permit } = fixture();
  Object.assign(head, { run, members: [], target: agent.id });
  const owner = { ...scope, chat: undefined, path: { ...scope.path, space: "standalone" } };
  const variant = { kind: "retry", agent: agent.id, run } as const;
  const press = permit(variant, { ...control, run }, owner);
  ports.access = async (s) => Object.hasOwn(s, "chat") && s.chat === undefined && s.path.space === owner.path.space;
  ports.seat = async (s) => seats.hold({ user: s.user, session: s.path.space }, seats.latest);
  ports.retry = async () => ({ state: "effective", value: "again" });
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
