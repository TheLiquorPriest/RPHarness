// §5.delegation. Enrolled turn and job on the disposable folder stage. The
// host gets its assignment independently from the actual attached run.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { AgentRef, AssignmentMember, AuthorityLimits, AuthorityUse, Environment,
  Ref, RunScope, TrustedRunScope, WorkAction, WorkOrigin } from "../../src/contract";
import type { ProducerPort } from "../../src/contract/producer";
import { LEAD_FILE } from "../lead-file";
import { machineClock } from "../../src/hosts/folder/basics";
import { Seat } from "../../src/durable/seat";
import { Budget, digest, effect, key, snapshot } from "../../src/evidence/storage";
import * as windows from "../../src/windows";
import { ReplyDraft } from "../../src/reply/draft";
import { createHarness } from "../../src/harness";
import type { Operation } from "../../src/evidence/operations";
import type { Effect } from "../../src/evidence/transaction";
import { WORK_TOOLS } from "../../src/tools/work";
import { handles } from "../../src/harness/stock-work-proof";
import type { WorkToolFacet } from "../../src/harness/stock-work-tools";
import { rigModels, type Answer } from "../../src/testing/rig";
import { digest as eventDigest, domain, heads, joins, memos } from "../../src/work/records";
import { request, stage, WatchedSink } from "../harness/support";
import { jobOf } from "../jobs/support";

const limits: AuthorityLimits = {
  rows: 8, bytes: 32768, scan: 64, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 8192, minCheckMs: 100, maxCheckMs: 500, retryMs: 500,
};
const ref = (id: string, rev = "one"): Ref => ({ space: "room", kind: "fixture", id, rev, digest: digest(id) });
const root = { root: ref("request") };
const unused = (): never => { throw new Error("unexpected"); };
type Pin = { use: AuthorityUse; checkpoint: string; task?: number; origin?: WorkOrigin };
type Attached = { agent: AgentRef; scope: RunScope; run: string; conversation: ConversationId };

async function fixture(job: boolean, answers: Answer[]) {
  let close: (() => Promise<void>) | undefined;
  onTestFinished(async () => { await close?.(); });
  const s = await stage({ durable: true, answers, files: {
    ".agents/keeper.md": LEAD_FILE.replace("name: lead", "name: keeper").replace(/tools: .+/, "tools: [work_list, work_wait, work_watch, tool_use, tool_search]"),
  } });
  const preview = async (h: typeof s.harness) => (await h.definitions.tools(request("blue").scope))
    .filter(t => t.family === "work").map(t => t.name);
  expect(await preview(s.harness)).toEqual([]);
  await s.harness.close();
  const cursorKey = randomBytes(32);
  const role = job ? "job" : "lead";
  let attached: Attached | undefined;
  let seat!: Seat;
  let file!: string;
  let member: AssignmentMember | undefined;
  let release: (() => void) | undefined;
  let target = ref("directory");
  const flags = { revoke: false, role: false, cleanup: 0, held: 0, restricted: false, stale: false, wrongTask: false };
  const calls: string[] = [];
  const operations = new Map<string, string>();
  const open = Seat.open;
  Seat.open = async options => {
    const opened = await open.call(Seat, { ...options, onAgentConversation(info) {
      options.onAgentConversation?.(info);

      if (info.agent.definition === "keeper") attached = structuredClone(info);
    } });
    if (opened.workTeams && "file" in options) { seat = opened; file = options.file; }
    return opened;
  };
  onTestFinished(() => { Seat.open = open; });
  const storage = new AsyncLocalStorage<Pin>();
  const record = { use: { kind: "evidence", action: "record", target: ref("request") }, checkpoint: "producer" } as const;
  const scope = (): TrustedRunScope => {
    const { user, chat, session, turn } = attached!.scope;
    if (!chat) throw Error("chat");
    return { user, chat, session, turn, host: s.env.id, principal: "supervisor", generation: "stable", grant: ref("grant"),
      path: { space: "room", epoch: "one", branch: "blue", attempt: "first", ...(turn && { turn }) } };
  };
  const action = (name: string): WorkAction => name === "work_wait" ? "join" : name === "work_watch" ? "subscribe" : "list";
  const producer: ProducerPort & { workTools: WorkToolFacet } = {
    capture: () => run => storage.run(record, run),
    record: () => attached && ({ session: attached.scope.session, role, withdrawn: [], parts: [] }),
    async authorize(call, admission) {
      calls.push((admission ? "dispatch:" : "plan:") + call.name);
      if (!["tool_search", "tool_use", "work_list", "work_watch", "work_wait"].includes(call.name)) return;
      if (!admission) operations.set(call.op, key(call.name, call.args, call.invocation, call.parent));
      if (operations.get(call.op) !== key(call.name, call.args, call.invocation, call.parent)) return;
      return { approvals: [], units: call.tier === "write" ?
        [{ target, action: action(call.name), kind: "work", resolved: call.args }] : [] };
    },
    recover: (op, index, run) => storage.run({ ...record, use: { kind: "recover", op, index } }, run),
    aborted: async () => true,
    workTools: {
      async enter(input, run) {
        const { name, args, admission, task } = input;
        expect(operations.get(admission.op)).toBe(key(name, args, admission.invocation, admission.parent));
        calls.push((admission.parent ? "nested:" : "enter:") + name);
        const use = { kind: "work" as const, action: action(name), target };
        return storage.run({ use, task, checkpoint: admission.invocation }, () =>
          run({ role: flags.role ? "reader" : role, use, access: { kind: flags.restricted ? "continuation" : name === "work_list" ? "observe" : "supervise" },
            permits(phase) { calls.push(phase); return (phase !== "write" || !flags.revoke) && (phase !== "return" || !flags.stale); } }));
      },
      async cleanup(input, run) {
        const use = { kind: "work" as const, action: "detach" as const, target };
        const value = await storage.run({ use, task: input.task, checkpoint: input.invocation },
          () => run({ use, scope: scope(), op: "stop-" + input.op }));
        flags.cleanup++;
        return value;
      },
    },
  };
  const done = Promise.withResolvers<string>();
  const source = (source: Ref) => ({ source, mode: "required" as const, unit: "utf16" as const, size: source.id.length });
  const env: Environment = {
    ...s.env, clock: machineClock, owner: { authorize: async () => false },
    authority: {
      producer, seat: () => ({ check: t => t.conversation === attached?.conversation ? "owned" : "unknown", interrupted: () => false }), inventory: () => "unavailable",
      async acquire() {
        const pin = storage.getStore();
        if (!pin || !attached) return;
        const { agent, run, conversation } = attached;
        const current = scope();
        let active = true;
        flags.held++;
        return { scope: current, agent, run, actor: agent.id, basis: { scope: current.path, sources: [], reads: [], contracts: [] },
          origin: pin.origin ?? { assignment: "original", attempt: "first", run, job: agent.job, session: current.session,
            conversation: String(conversation) }, root: current.session, store: "store", limits, cursorKey,
          checkpoint: pin.checkpoint, use: pin.use, current: () => active, held: () => false, confirmed: () => false,
          release() { if (active) flags.held--; active = false; } };
      },
    },
    events: { ...s.env.events, async job(where, event) {

      await s.env.events.job?.(where, event);
      if (["failed", "done", "cancelled"].includes(event.state)) done.resolve(event.state);
    } },
    trace: { record() {}, stream() {}, event() {}, delta() {}, flush: async () => {} },
    approvals: { permission: async () => "auto", asked: unused, settled: unused },
    evidence: { resolve: async (_, refs) => ({ status: "resolved", sources: refs.map(source) }),
      validate: async () => ({ status: "current" }), publish: unused },
    contracts: { connect() {}, prepare: unused, finish: unused, decision: unused,
      registry: async () => ({ rev: "r", actions: [], roles: [], predicates: [] }) },
    work: {
      authorize: async (s, _edge, action, limits) => flags.restricted && action === "join"
        ? { allowed: false, reason: "revoked" } : { allowed: true, grant: s.grant, limits },
      resolveRecipient: async (_, recipient) => ({ resolved: true, recipient, generation: "stable" }),
      checkBasis: async () => ({ status: "current" }), record: async (_, e) => ({ ...e, status: "recorded" }),
      assignments: {
        writer: async () => ({ store: "store", retryMs: limits.retryMs }),
        request() { const use = storage.getStore()?.use; return use?.kind === "work" ? use : undefined; },
        edge: (_s, _action, run) => run(),
        async invocation(s) { return { node: s.principal, task: flags.wrongTask ? -1 : storage.getStore()?.task }; },
        // This queue has no separately registered node lookup. The service
        // owner verifies table-backed queue edges in the assignment fixture.
        member: async (actor, by) => actor === "helper" && !by ? member : undefined,
        material: async (_, refs) => refs.map(r => ({ name: r.id, text: r.id, source: source(r) })),
        async producer(locator, run) {
          const event = locator.event;
          const use: AuthorityUse = event ? { kind: "evidence", action: "record",
            target: { ...ref(event.id, event.rev), digest: eventDigest(event) } } :
            { kind: "work", action: locator.action === "record" ? unused() : locator.action, target: ref("helper") };
          return storage.run({ use, checkpoint: locator.checkpoint, origin: event?.work ?? root }, () => run(scope(), use));
        },
      },
    },
  };
  const models = rigModels([s.model]);
  const harness = createHarness(env, { models: { models: () => models, agentModel: async () => s.model.agentModel("off") } });
  close = async () => { release?.(); await harness.close(); };
  expect(await preview(harness)).toEqual([...WORK_TOOLS].sort());
  expect(calls).toEqual([]);
  const reopen = async () => {
    await close?.();
    close = undefined;
    return open.call(Seat, { file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: unused });
  };
  const req = request("blue", { lead: "keeper" });
  const turn = async (signal = new AbortController().signal) => {
    await s.host.givePrompt(req.scope, { messages: req.prompt });
    return harness.answer(req, new WatchedSink(s.clock), signal);
  };
  const start = async () => {
    const current = scope();
    const parent = attached!.conversation;
    const child = await seat.conversation("helper", seat.own);
    const agent = { id: "helper", parent: attached!.agent.id, definition: "helper" };
    const ceiling = { lifetime: "scoped" as const, budgetLimit: { calls: 2 }, rightsLimit: [] };
    member = { agent, run: attached!.run, parent, supervisor: current, conversation: child, key: agent.id,
      scope: { ...current, session: "child", principal: agent.id }, node: agent.id, custody: ref("child"),
      limits: ceiling, expires: env.clock.now() + 60000, peer: false, owed: false };
    await seat.saveMember(parent, agent.id, { ref: agent, conversation: child, kept: true });
    release = await seat.workTeams!.attach(parent, agent.id, { status: () => "held", resume: unused });
    const result = await storage.run({ use: { kind: "work", action: "start", target: ref(agent.id) },
      origin: root, checkpoint: "create" }, () => harness.work!.start(current, { op: "create", origin: root,
      basis: { scope: current.path, sources: [], reads: [], contracts: [] }, pieces: [
        { ...ceiling, target: agent.id, slot: 1, briefRef: ref("brief"), material: [], reportTo: current.principal },
      ] }));
    if (!result.ok) throw new Error(result.cause);
    target = ref(result.assignment, result.rev);
    return { assignment: target.id, rev: target.rev };
  };
  const codec = (generation?: string) => storage.run(record, async () => {
    const lease = await env.authority!.acquire();
    if (!lease) throw Error("lease");
    try { return handles(generation ? { ...lease, scope: { ...lease.scope, generation } } : lease); }
    finally { lease.release(); }
  });
  return { s, harness, turn, start, reopen, codec, flags, calls, done, scope, operations, storage, seat: () => seat, target: () => target };
}

test("enrolled turn discovers a nested assignment read on its own Pi task", async () => {
  // Supply the missing paired window owner only at the test join. No
  // window reads or edits are authorized. The empty draft has no file.
  const open = windows.openWindows;
  const fixtureWindow = spyOn(windows, "openWindows").mockImplementation((deps, layout) => {
    if (!deps.matched) return open(deps, layout);
    const { files, scope, log, track } = deps;
    const draft = new ReplyDraft({ files, scope, log, track, turn: undefined });
    return open({ ...deps, stock: { reader: unused, inspect: unused, commit: unused,
      role: () => undefined, writes: async () => [], ownsMember: async () => false, legacy: async () => undefined,
      reply: () => draft, settled: async () => {} } }, layout);
  });
  onTestFinished(() => { fixtureWindow.mockRestore(); });
  const f = await fixture(false, [
    async () => { await f.start(); return { pieces: [{ call: "tool_use", id: "find", args: { name: "work_list", args: {} } }] }; },
    { pieces: [{ text: "<reply>blue</reply>" }] },
  ]);
  const result = await f.turn();
  expect(result.status).toBe("released");
  expect(f.calls).toContain("nested:work_list");
  expect(f.calls).toContain("return");
  expect(f.flags.held).toBe(0);
});

test("a job uses the enrolled registry and producer", async () => {
  const f = await fixture(true, [
    { pieces: [{ call: "tool_search", id: "search", args: { words: "work_wait" } }] },
    { pieces: [{ call: "work_list", id: "list", args: {} }] },
    { pieces: [{ text: "blue" }] },
  ]);
  const job = jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
  expect(job.id).toBeTruthy();
  expect(await f.done.promise).toBe("done");
  expect(f.calls).toContain("dispatch:tool_search");
  expect(f.calls).toContain("enter:work_list");
  expect(f.calls).toContain("return");
});

test("nested invocation and direct subscription prove the same producer", async () => {
  const f = await fixture(true, [
    async () => { await f.start(); return { pieces: [{ call: "tool_use", id: "find", args: { name: "work_list", args: {} } }] }; },
    async () => {
      const target = { assignment: f.target().id, rev: f.target().rev };
      return { pieces: [{ call: "work_watch", id: "watch", args: { ...target, mode: "passive", changes: ["completed"] } }] };
    },
    { pieces: [{ text: "blue" }] },
  ]);
  jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
  expect(await f.done.promise).toBe("done");

  expect(f.calls).toContain("nested:work_list");
  expect(f.calls).toContain("enter:work_watch");
  expect(f.calls).toContain("write");
  const seat = f.seat();
  const head = await seat.harness.commit(tx => heads.get(tx, f.target().id), seat.own);
  expect(head?.follows).toHaveLength(1);
  const results = f.s.model.requests[2].messages.filter(m => m.role === "toolResult");
  expect(results.map(m => m.isError)).toEqual([false, false]);
  const handle = (await f.codec()).seal({ kind: "cursor", cursor: "private-fixture" });
  expect(handle).not.toContain("private-fixture");
  const reopened = await f.reopen();
  try {
    const codec = await f.codec();
    expect(codec.open(handle)).toEqual({ kind: "cursor", cursor: "private-fixture" });
    expect(codec.open(handle + "A")).toBeUndefined();
    expect((await f.codec("different")).open(handle)).toBeUndefined();
    expect(codec.open("A".repeat(limits.bytes + 1))).toBeUndefined();
    const read = snapshot(reopened, new Budget({ scan: 16, bytes: 65536 }));
    expect(f.operations.size).toBe(3);
    let receipts = 0;
    for (const op of f.operations.keys()) {
      expect(JSON.stringify(results)).not.toContain(op);
      const row = await read<Operation>(effect, key("store", "operation", op));
      expect(row?.phase).toBe("closed");
      expect(row?.fact.custody).toBeTruthy();
      if (row?.fact.tool !== "work_watch") continue;
      receipts++;
      const unit = await read<Effect>(effect, key("store", "intent", op, 0));
      const scope = f.scope();
      const prior = await memos.read({ seat: reopened, bytes: 65536, reads: 4, verify: [] }, domain(scope), scope.principal, op);
      expect(prior?.assignment).toBe(f.target().id);
      expect(unit?.receipt.state).toBe("committed");
      expect(unit?.receipt.attempt).toBe("first");
      expect(unit?.receipt.prior[0].part).toBe(key((prior?.reply as { receipt: unknown }).receipt));
      expect(JSON.stringify(results)).not.toContain(unit!.receipt.prior[0].digest);
    }
    expect(receipts).toBe(1);
  } finally { await reopened.close(); }
});

for (const end of ["signal", "stop", "revoked"]) test("a parked job settles one join on " + end, async () => {
  const stop = end === "stop";
  const parked = Promise.withResolvers<{ task: TaskId; join: string }>();
  let watch: Awaited<ReturnType<Seat["harness"]["watchTaskGraph"]>> | undefined;
  const f = await fixture(true, [
    async () => {
      const target = await f.start();
      const seat = f.seat();
      watch = await seat.harness.watchTaskGraph(seat.own);
      watch.start(async frame => {
        if (frame.kind !== "value") return;
        for (const task of Object.values(frame.value.tasks)) {
          if (task.kind !== "pi.tool" || task.state.status !== "sleeping") continue;
          const signal = task.state.signals?.find(s => s.signal === "rph.work-join");
          if (signal) parked.resolve({ task: task.id, join: signal.key });
        }
      });
      return { pieces: [{ call: "work_wait", id: "wait", args: { ...target, kind: "all" } }] };
    },
    { pieces: [{ text: "blue" }] },
  ]);
  const job = jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
  const result = await Promise.race([parked.promise, f.done.promise]);
  await watch?.stop();
  if (typeof result === "string") throw new Error(result);
  const seat = f.seat();
  const target = f.target();
  const state = () => seat.harness.commit(tx => heads.get(tx, target.id), seat.own);
  const head = await state();
  expect(head?.joins[0]?.caller.tool).toBe(result.task);
  const scope = f.scope();
  if (stop) {
    await f.harness.jobs.cancel(scope.user, job.id);
    expect(await f.done.promise).toBe("cancelled");
    expect(f.flags.cleanup).toBe(1);
    expect((await state())?.slots[0].view.state).toBe("queued");
  } else {
    f.flags.restricted = end === "revoked";
    const answer = await f.storage.run({ use: { kind: "work", action: "cancel", target }, origin: root, checkpoint: "end" },
      () => f.harness.work!.cancel(scope, { target: "assignment", op: "stop", assignment: target.id, expectedRev: head!.summary.rev }));
    expect(answer.ok).toBeTrue();
    expect(await f.done.promise).toBe("done");
    expect(f.calls.filter(c => c === "enter:work_wait")).toHaveLength(2);
    const tools = f.s.model.requests[1].messages.filter(m => m.role === "toolResult");
    expect(tools).toHaveLength(1);
    expect(tools[0].isError).toBeFalse();
    if (f.flags.restricted) {
      const body = JSON.stringify(tools[0].content);
      expect(body).toContain("revoked");
      expect(body).not.toContain(target.id);
      expect(body).not.toContain(result.join);
      expect(body).not.toContain("pending");
    }
  }
  expect((await state())?.joins).toHaveLength(0);
  const ended = await seat.harness.commit(tx => joins.get(tx, target.id, result.join), seat.own);
  expect(ended?.join.state).toBe(stop ? "detached" : "interrupted");
});

for (const invalid of ["role", "revoke", "wrongTask", "stale"] as const)
  test("a changed work grant withholds publication at " + invalid, async () => {
    const f = await fixture(true, [
      async () => {
        const target = await f.start();
        f.flags[invalid] = true;
        return { pieces: [{ call: "work_watch", id: "denied", args: { ...target, mode: "passive", changes: ["completed"] } }] };
      },
      { pieces: [{ text: "blue" }] },
    ]);
    jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
    expect(await f.done.promise).toBe("done");
    const seat = f.seat();
    const head = await seat.harness.commit(tx => heads.get(tx, f.target().id), seat.own);
    expect(head?.follows).toHaveLength(invalid === "stale" ? 1 : 0);
    const result = f.s.model.requests[1].messages.find(m => m.role === "toolResult");
    expect(result?.isError).toBeTrue();
    expect(JSON.stringify(result?.content)).not.toContain(f.target().id);
    if (head?.follows[0]) expect(JSON.stringify(result?.content)).not.toContain(head.follows[0].watch.id);
  });
