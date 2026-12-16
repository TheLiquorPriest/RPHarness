// §5.delivery. An invented issuer supplies material. The mounted Pi writer
// derives both the original brief and the sponsored request positions.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdir, open as create, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { AssignmentChild, AssignmentMember, AuthorityLease, AuthorityUse, DeliveryOutbox, DeliveryPacket,
  Environment, Start, Ref, TrustedRunScope, WorkOrigin, WorkRef } from "../../src/contract";
import { WorkTeams } from "../../src/work/team";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { Operation } from "../../src/evidence/operations";
import { Budget, delivery, digest as textDigest, effect, index, key, partition, snapshot } from "../../src/evidence/storage";
import { createHarness, initializeWriter, observeWriter, type WriterWork } from "../../src";
import { digest, same } from "../../src/harness/authority";
import * as stock from "../../src/harness/stock-evidence";
import { evidenceTarget } from "../../src/harness/stock-producer";
import { talkUse } from "../../src/harness/stock-reads";
import { machineClock } from "../../src/hosts/folder/basics";
import { rigModels } from "../../src/testing/rig";
import { CHAT, USER, WatchedSink, stage, gate, said } from "../harness/support";
import { LEAD_FILE } from "../lead-file";

const ref = (id: string): Ref => ({ space: "room", kind: "fixture", rev: "one", id, digest: textDigest(id) });
const root = { root: ref("request") };
const thread = { user: USER, chat: CHAT, session: "thread" };
const lead = { id: "keeper-1", definition: "keeper" };
const run = "take";
const args = { pieces: [{ agent: "helper", brief: "Amber", keep: true }] };
const brief = ref("Amber"), assigned = { ...brief, rev: "two", digest: textDigest("Indigo") }, attachment = ref("Lime 🍋");
const content = (r: Ref) => same(r, assigned) ? "Indigo" : r.id;
const material = (source: Ref) => ({ source, mode: "reference" as const, unit: "utf16" as const, size: content(source).length });
const limits = { rows: 8, bytes: 65536, scan: 384, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 8192, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 };
type Pin = Pick<AuthorityLease, "scope" | "use" | "checkpoint" | "agent"> & { origin: WorkOrigin; child?: AssignmentChild };
const unused = (): never => { throw Error("unexpected"); };

test("a kept Task and its sponsored placement replay only the original private deliveries", () => exercise());
test("a later assignment retains the child's earlier tool result without adopting the operation", () => exercise("history"));
test("a signed Talk beside a held chat writer compares its own kept child and delivery", () => exercise("alias"));
test("a new placement cannot resend retained assignment fields without fresh proof", () => exercise("withheld"));
test("two permitted revisions with the same digest cannot identify the original brief", () => exercise("ambiguous"));
test("changing the independent material at the writer prevents a sponsored request", () => exercise("changed"));
test("exhausting the aggregate writer scan rolls the entire sponsored request back", () => exercise("bounded"));

test("the child writer refuses a substituted slot, parent task, coverage row or retained tool input", () => {
  let active!: stock.StockEvidence;
  const factory = stock.createStockEvidence;
  const observer = spyOn(stock, "createStockEvidence").mockImplementation(deps => active = factory(deps));
  onTestFinished(() => { observer.mockRestore(); });
  return exercise("history", () => active);
});

const faults = ["withdrawn source", "replaced member", "revoked predecessor", "revoked successor", "cancelled generation"] as const;
for (const fault of faults) test("a sponsored tool round keeps its pin after a " + fault, () =>
  exercise("history", undefined, fault));

async function exercise(mode?: "alias" | "ambiguous" | "changed" | "bounded" | "history" | "withheld",
  inspect?: () => stock.StockEvidence, fault?: typeof faults[number]) {
  const retainedHistory = mode === "history" || mode === "alias";
  const history = retainedHistory || mode === "withheld";
  const round = retainedHistory && !inspect;
  const ceiling = { lifetime: "scoped" as const, rightsLimit: round ? ["records.world"] : [], budgetLimit: { calls: 2 } };
  const readsBy: string[] = [];
  let sponsoredOp: string | undefined;
  const todo = { items: [{ text: "Amber", done: false }] };
  const parentReply = history ? 4 : 3;
  const hold = gate();
  let close: (() => Promise<void>) | undefined;
  onTestFinished(async () => { hold.open(); await close?.(); });
  const definition = (name: string, tools: string) => LEAD_FILE.replace("name: lead", "name: " + name)
    .replace(/tools: .+/, "tools: [" + tools + "]").replace(/reads:[\s\S]+?---/, "---");
  const s = await stage({ durable: true, tools: round ? {
    color_read: { tier: "read", description: "", right: "records.world", run: async (_, ctx) => {
      readsBy.push(ctx.agent.id);
      return said("Blue");
    } },
  } : {}, files: {
    ".agents/keeper.md": definition("keeper", "task"), ".agents/helper.md": definition("helper", round ? "todo, color_read" : "todo"),
  }, answers: [
    { pieces: [{ call: "task", id: "t-1", args }] },
    ...(history ? [{ pieces: [{ call: "todo", id: "c-1", args: todo }] }] : []),
    { pieces: [{ text: "Blue" }] },
    { pieces: [{ hold }, { text: "Green" }] },
    ...(round ? [{ pieces: [{ call: "color_read", id: "c-2", args: {} }] }] : []),
    { pieces: [{ text: "Gold" }] },
    ...(history ? [{ pieces: [{ text: "Rose" }] }] : []),
  ] });
  await s.harness.close();
  const supervisor: TrustedRunScope = { ...thread, host: s.env.id, principal: lead.id, generation: "stable",
    grant: ref("grant"), path: { space: "room", epoch: "one", branch: "blue" } };
  const signed = retainedHistory && !fault;
  const scope = { ...supervisor, ...(signed && { principal: "reader", grant: ref("account") }), path: { ...supervisor.path, attempt: "first" } };
  const ticket: Pin = { use: talkUse("room", thread.session, run, lead.definition, "Beacon"), checkpoint: "talk",
    agent: lead, origin: { assignment: "thread", attempt: "first", session: thread.session, talk: thread.session, run }, scope };
  const storage = new AsyncLocalStorage<Pin>();
  const cursorKey = randomBytes(32);
  const basis = { scope: supervisor.path, sources: [assigned, attachment], reads: [], contracts: [] };
  const extra = ref("Violet");
  let current = basis;
  const registration = () => ({ issued: Promise.withResolvers<{ work: WorkRef; submission: string }>(),
    settled: Promise.withResolvers<void>() });
  let active = registration();
  const placements = new Map<number, number>();
  const settlements: string[] = [];
  let unavailable: number | undefined, withdrawn = false;
  const denied = Promise.withResolvers<() => Promise<void>>();
  let markCancelled: (() => Promise<void>) | undefined;
  if (fault) {
    // Observe the actual wait only to inspect the unchanged pin and cancel
    // this parked generation through Pi. The positive path has no observer.
    const advance = WorkTeams.prototype.advance;
    const observer = spyOn(WorkTeams.prototype, "advance").mockImplementation(async function(this: WorkTeams, ...args) {
      const [conversation, placed, , task] = args;
      let stopped: Promise<unknown> | undefined;
      markCancelled = async () => {
        // abortTask waits for the running hook. Join only after advance returns.
        stopped = this.seat.harness.abortTask(task, this.seat.own);
        const row = await this.seat.harness.commit(tx => tx.task(task), this.seat.own);
        expect(row?.abortRequested).toBe(true);
      };
      const allowed = await advance.apply(this, args);
      denied.resolve(async () => {
        expect(allowed).toBe(false);
        expect(placements.size).toBe(2);
        const [previous] = placements.keys();
        expect(this.pinned(conversation, placed, previous! as typeof task)).toBe(true);
        expect(this.pinned(conversation, placed, task)).toBe(false);
        expect(later!.task).toBe(task);
        await (stopped ?? this.seat.harness.abortTask(task, this.seat.own));
      });
      return allowed;
    });
    onTestFinished(() => { observer.mockRestore(); });
  }
  const proof = () => new Set(placements.values()).size < 2 || mode === "withheld" ? current.sources : [extra, assigned, attachment];
  let helper: Pin | undefined, member: AssignmentMember | undefined, parent: AssignmentMember | undefined;
  let childOp: string | undefined;
  let operation: string | undefined, invocation: string | undefined;
  let later: { task: number; input: number } | undefined;
  let first: number | undefined, follow: number | undefined;
  let approved = true, changeProof = false, withdrawOnRead = false, reads = 0;
  const original = mode === "ambiguous" ? [brief, { ...brief, rev: "alias" }] : [brief];
  let outbox!: DeliveryOutbox;
  const published: string[] = [];
  let retained: DeliveryPacket | undefined;
  let revoked = false, lost = false, revokeOnAck = false, deny = false, replaceOnAck = false;
  let captures = 0;
  const decisions: { admitted: boolean; call?: string }[] = [];
  const origin = () => {
    if (!helper?.origin.assignment) throw Error("origin");
    return helper.origin;
  };
  const reporters = new Map<number, { kind: "reporter"; task: number; conversation: number }>();
  const placementsSeen: Extract<WriterWork, { kind: "placement" }>[] = [];
  type Observed = Awaited<ReturnType<typeof observeWriter>>;
  let physical: Pick<Observed, "writer" | "close"> | undefined;
  let catalog: Observed | undefined;
  let peer: ReturnType<Observed["alias"]>;
  let compareActive: ((query: Extract<WriterWork, { kind: "delivery" }>) => void) | undefined;
  let withdrawAt = 0;
  let replaced = false;
  const connect = async (initialize: boolean) => {
    if (!round || fault) return;
    const port = s.env.durable!;
    const file = await port.file({ user: USER, chat: CHAT });
    if (initialize) {
      await mkdir(dirname(file), { recursive: true });
      await (await create(file, "wx", 0o600)).close();
    }
    const { dev, ino } = await stat(file, { bigint: true });
    const { host, user, principal, generation, grant, session } = scope;
    const signal = new AbortController().signal;
    let barred = true;
    const hold = { current: () => ({ scope: { host, user, principal, generation, grant }, chat: CHAT,
      session: initialize && mode === "alias" ? "catalog" : session,
      store: "store", writer: replaced ? "another" : "owner", attempt: "first", earlier: false, history: [], barred,
      file: { dev, ino } }), original: () => undefined };
    if (initialize) await initializeWriter(port, hold, signal);
    if (!initialize || mode !== "alias") {
      physical = await observeWriter(port, hold, signal);
      barred = false;
      return;
    }
    const root = await observeWriter(port, hold, signal);
    catalog = root;
    const origin = { kind: "talk" as const, opened: 123 };
    const opening = { ...hold.current(), session, origin };
    const membership = () => ({ ...opening, barred });
    expect(root.alias({ current: membership })).toBeUndefined();
    barred = false;
    await expect(observeWriter(port, { ...hold, current: membership }, signal)).rejects.toThrow();
    for (const substitute of [
      { session: hold.current().session }, { chat: "other" }, { chat: undefined }, { earlier: true },
      { file: { dev, ino: ino + 1n } }, { writer: "other" }, { store: "other" }, { attempt: "other" },
      { scope: { ...opening.scope, principal: "other" } }, { scope: { ...opening.scope, generation: "other" } },
      { scope: { ...opening.scope, grant: ref("other") } }, { origin: { ...origin, opened: NaN } },
    ]) expect(root.alias({ current: () => ({ ...membership(), ...substitute }) })).toBeUndefined();
    const enrolled = root.alias({ current: () => --withdrawAt === 0 ? undefined : membership() });
    if (!enrolled) throw Error("alias");
    const pinned = root.writer.current();
    if (!pinned) throw Error("writer");
    expect(enrolled.writer.current()).toEqual({ ...pinned, session });
    expect(enrolled).not.toHaveProperty("pending");
    expect(enrolled).not.toHaveProperty("alias");
    physical = enrolled;
    compareActive = query => {
      // The parent is waiting for its answer on the same open Pi writer.
      const another = { ...membership(), session: "peer", origin: { ...origin, opened: 124 } };
      let replaceAt = 0;
      const peerHold = { current() {
        if (--replaceAt === 0) another.origin.opened++;
        return another;
      } };
      peer = root.alias(peerHold);
      expect(peer?.writer.current()).toEqual({ ...pinned, session: "peer" });
      expect(root.writer.work(query)).toBe("unknown");
      expect(peer?.writer.work(query)).toBe("unknown");
      expect(enrolled.writer.work(query)).toBe("completed");
      const crossed = { ...query, scope: { ...query.scope, session: "peer" } };
      expect(peer?.writer.work(crossed)).toBe("unknown");
      expect(enrolled.writer.work(crossed)).toBe("unknown");
      replaceAt = 2;
      expect(peer?.writer.current()).toBeUndefined();
      another.origin.opened--;
      expect(peer?.writer.current()).toBeUndefined();
      expect(root.writer.current()?.session).toBe("catalog");
      barred = true;
      expect(enrolled.writer.current()).toEqual({ ...pinned, session });
      expect(enrolled.writer.work(query)).toBe("unknown");
      barred = false;
      expect(enrolled.writer.work(query)).toBe("completed");
    };
  };
  await connect(true);
  onTestFinished(() => { physical?.close(); peer?.close(); catalog?.close(); });
  const env: Environment = {
    ...s.env, clock: machineClock,
    authority: {
      inventory: () => "ready",
      seat: owner => same(owner, thread) ? physical ? {
        check: physical.writer.check, interrupted: physical.writer.interrupted,
        work(query) {
          if (deny || revoked || !physical) return "unknown";
          const state = physical.writer.work(query);
          if (query.kind === "delivery" && state === "completed" && helper?.child && !later) {
            const { task, input } = query.packet;
            if (physical.writer.work({ kind: "launch", child: helper.child, task, input }) !== "completed") return "unknown";
            first ??= task;
            if (childOp && task !== first) follow ??= task;
          }
          return state;
        },
      } : {
        check(q) {
          if (q.task === unavailable || q.kind !== "generation") return "unknown";
          if (q.conversation !== helper?.child?.conversation) return "owned";
          const use = storage.getStore()?.use;
          if (use?.kind !== "evidence") return "owned";
          if (use.action === "record" && !later) first ??= q.task;
          if (use.action === "record" && childOp && !later && q.task !== first) follow ??= q.task;
          return !deny && (q.task === first || q.task === follow || placements.has(q.task)) ? "owned" : "unknown";
        },
        interrupted: () => false,
      } : undefined,
      async acquire() {
        const pin = storage.getStore();
        if (!pin) return;
        let valid = true;
        return { ...pin, actor: pin.agent?.id ?? pin.scope.principal, run, store: "store", root: thread.session,
          basis: { ...basis, scope: pin.scope.path,
            sources: pin.child ? original : pin.agent?.id === lead.id ? basis.sources : current.sources },
          cursorKey, limits: mode === "bounded" ? { ...limits, scan: 192 } : limits, current: () => valid && !revoked, held: () => false, confirmed: () => false,
          release() { valid = false; } };
      },
      producer: {
        capture() {
          const pin = storage.getStore();
          return pin && (callback => storage.run(pin, callback));
        },
        record() {
          const pin = storage.getStore();
          if (pin?.agent) return { role: pin.child?.role ?? "lead", session: pin.child?.session ?? thread.session,
            parts: [], withdrawn: [], proofs: pin.child && later && approved ?
              pin.use.kind === "evidence" && pin.use.action === "record" ? proof() : [assigned, attachment, extra] : [] };
        },
        async authorize(call, admission, comparison) {
          if (call.name !== "task" && comparison?.call !== undefined) throw Error("call");
          if (round && helper && storage.getStore() === helper && later && call.name === "color_read" &&
            call.requiredRight === "records.world" && call.right === "yes" && same(call.args, {})) {
            sponsoredOp ??= call.op;
            if (call.op === sponsoredOp && (!admission || same(admission.scope, helper.scope))) return { approvals: [], units: [] };
          }
          if (history && helper && storage.getStore() === helper && !later && call.name === "todo" && same(call.args, todo)) {
            childOp ??= call.op;
            if (call.op === childOp) return { approvals: [], units: [] };
          }
          if (storage.getStore() !== ticket || call.name !== "task" || !same(call.args, args)) return;
          decisions.push({ admitted: !!admission, call: comparison?.call });
          operation ??= call.op;
          if (operation !== call.op) return;
          if (admission) invocation = call.invocation;
          return { approvals: [], units: [] };
        },
        recover(op, index, callback) {
          if (helper && (op === childOp || op === sponsoredOp)) return storage.run({ ...helper, use: { kind: "recover", op, index } }, callback);
          if (op !== operation) throw Error("op");
          return storage.run({ ...ticket, use: { kind: "recover", op, index } }, callback);
        },
      },
    },
    trace: { record() {}, stream() {}, event() {}, delta() {}, flush: async () => {} },
    approvals: { permission: async () => "auto", asked: unused, settled: unused },
    owner: { authorize: async () => false },
    evidence: {
      connectOutbox(port) { outbox = port; },
      validate: async () => ({ status: "current" }),
      async resolve(_, refs) {
        if (withdrawOnRead && refs.some(r => same(r, assigned))) approved = false;
        return { status: "resolved", sources: refs.map(material) };
      },
      async publish(subject, event) {
        if (!retained || !same(subject, helper!.scope) || !same(event, retained.event) ||
          !same(event.audience, [helper!.agent!.id])) throw Error("forbidden");
        let duplicate = false;
        await s.env.store.update(subject, "fixture/" + digest(event), prior => {
          if (prior && prior !== digest(retained)) throw Error("changed");
          duplicate = !!prior;
          return digest(retained);
        });
        const status = duplicate ? "duplicate" : "recorded";
        published.push(status);
        if (lost) throw Error("lost");
        if (revokeOnAck) revoked = true;
        if (changeProof) approved = false;
        if (replaceOnAck) member = { ...member!, custody: ref("replacement") };
        return { ...event, status, deliveryDigest: digest(retained) };
      }
    },
    contracts: { connect() {}, prepare: unused, finish: unused, decision: unused,
      registry: async () => ({ rev: "r", actions: [], roles: [], predicates: [] }) },
    work: {
      authorize: async (s, _edge, _action, limits) => ({ allowed: true, grant: s.grant, limits }),
      resolveRecipient: async (_, recipient) => ({ resolved: true, recipient, generation: supervisor.generation }),
      checkBasis: async () => ({ status: "current" }),
      record: async (_, event) => ({ ...event, status: "recorded" }),
      assignments: {
        async child(child, capture) {
          if (invocation !== key(scope, child.parent, child.task) || child.agent.parent !== lead.id ||
            child.slot !== 0 || child.call !== "t-1" || !child.kept || child.fork || child.role !== "task" ||
            child.agent.definition !== "helper" || child.agent.id !== "helper-1" || !same(child.scope, thread) ||
            helper && !same(helper.child, child)) throw Error("launch");
          helper ??= { use: { kind: "evidence", action: "record", target: ref("child") }, checkpoint: invocation, child,
            scope: { ...scope, principal: child.agent.id, grant: ref("producer") }, agent: child.agent,
            origin: { assignment: "task", attempt: "first", session: thread.session, run, conversation: String(child.conversation) } };
          captures++;
          storage.run(helper, capture);
        },
        async saved(facts) {
          if (!helper || !same(facts, helper.child) || member) throw Error("saved");
          const common = { run, limits: ceiling, supervisor, peer: false, owed: false, parent: facts.parent,
            expires: Date.now() + 60000 };
          member = { ...common, agent: facts.agent, conversation: facts.conversation, custody: ref("custody"),
            scope: { ...supervisor, principal: facts.agent.id, session: facts.session, grant: ref("executor") },
            key: facts.agent.id, node: facts.agent.id };
          parent = { ...common, scope: supervisor, conversation: facts.parent, custody: ref("parent"),
            key: "talk:" + thread.session + ":keeper", node: supervisor.principal };
        },
        writer: async owner => same(owner, thread) ? { store: "store", retryMs: limits.retryMs } : undefined,
        request() { const use = storage.getStore()?.use; return use?.kind === "work" ? use : undefined; },
        edge: (_s, _action, callback) => callback(),
        async invocation(s) { return { node: s.principal }; },
        member: async actor => actor === lead.id ? parent : actor === helper?.agent?.id ? member : undefined,
        async material(actor, refs) {
          const pin = storage.getStore();
          if (withdrawn) return;
          if (pin?.child && (pin !== helper || actor !== pin.agent?.id ||
              !same(refs, later ? [brief, ...proof()] : [brief]))) return;
          const changed = pin?.child && later && ++reads === 3 && mode === "changed";
          return refs.map(r => ({ name: "color", text: changed && same(r, assigned) ? "Amber" : content(r), source: material(r) }));
        },
        async producer(locator, callback) {
          const { issued, settled } = active;
          const placed = await issued.promise;
          if (!member || locator.assignment !== placed.work.assignment || locator.store !== "store" ||
            locator.submission && locator.submission !== placed.submission) throw Error("attempt");
          if (physical && !locator.input) {
            const { writer } = physical;
            const reporter = writer.reporter(locator);
            if (!reporter || writer.work({ kind: "task", key: reporter }) !== "live" ||
                writer.reporter({ ...locator, checkpoint: "substitution" }) || writer.check(reporter) !== "unknown") {
              settled.reject(Error("reporter"));
              throw Error("reporter");
            }
            reporters.set(locator.task, reporter);
          }
          const successor = locator.input && locator.input === later?.input;
          if (locator.input) {
            if (physical) {
              const previous = successor ? placementsSeen.at(-1)!.locator : undefined;
              const query = structuredClone({ kind: "placement" as const, locator, member, work: placed.work, previous });
              const reporter = reporters.get(locator.task);
              if (!reporter || physical.writer.work({ kind: "task", key: reporter }) !== "live" ||
                  physical.writer.work(query) !== "live") {
                settled.reject(Error("placement"));
                throw Error("placement");
              }
              if (catalog) expect(catalog.writer.work(query)).toBe("unknown");
              placementsSeen.push(query);
            }
            if (!locator.generationTask || locator.conversation !== member.conversation ||
              locator.submission !== placed.submission || locator.action !== "admit") throw Error("placement");
            later = { task: locator.generationTask, input: locator.input };
            placements.set(later.task, later.input);
          }
          const { event, action, checkpoint } = locator;
          const executor = action === "settle" || !!locator.input;
          const scope = executor || action === "deliver" && locator.reporting ? member.scope : supervisor;
          const use: AuthorityUse = event ? { kind: "evidence", action: "record",
            target: { ...ref(event.id), rev: event.rev, digest: digest(event) } } :
            { kind: "work", action: action === "record" ? unused() : action, target: ref("helper-1") };
          const pin = { use, scope, checkpoint, agent: executor ? member.agent : undefined,
            origin: executor ? placed.work : event?.work ?? root };
          const result = await storage.run(pin, () => callback(scope, use));
          if (successor && fault) {
            if (fault === "cancelled generation") await markCancelled!();
            if (fault === "withdrawn source") withdrawn = true;
            if (fault === "replaced member") member = { ...member, custody: ref("other") };
            if (fault === "revoked predecessor") unavailable = [...placements.keys()][0];
            if (fault === "revoked successor") unavailable = locator.generationTask;
          }
          if (action === "settle") { settlements.push(placed.submission); settled.resolve(); }
          return result;
        },
      }
    }
  };
  const models = rigModels([s.model]);
  let serial = 0;
  const open = () => createHarness(env, {
    ids: () => [thread.session, run][serial++] ?? "id-" + serial,
    models: { models: () => models, agentModel: async () => s.model.agentModel("off") },
  });
  let h = open();
  close = () => h.close();
  const pending = (changes?: Partial<Pin>) => {
    const target = evidenceTarget({ scope: helper!.scope, actor: helper!.agent!.id }, "coverage", [origin(), helper!.agent!.id, null]);
    const pin: Pin = { ...helper!, use: { kind: "evidence", action: "coverage", target }, ...changes };
    return storage.run(pin, () => outbox.pending(pin.scope));
  };
  const coverage = (request?: string, cursor?: string) => {
    const recipient = helper!.agent!.id;
    const target = evidenceTarget({ scope: helper!.scope, actor: recipient }, "coverage", [origin(), recipient, request ?? null]);
    return storage.run({ ...helper!, use: { kind: "evidence", action: "coverage", target } },
      () => h.evidence!.coverage(helper!.scope, { work: origin(), recipient, request, cursor }));
  };
  const flush = (packet: DeliveryPacket) => {
    retained = packet;
    const { event } = packet;
    const target = { space: "room", kind: "delivery", id: event.id, rev: event.rev, digest: digest(event), part: digest(packet) };
    return storage.run({ ...helper!, use: { kind: "evidence", action: "publish", target } }, () => outbox.flush(helper!.scope));
  };
  const talk = storage.run(ticket, () => h.talk!(thread, "keeper", "Beacon", new WatchedSink()));
  await Promise.race([s.model.received(parentReply), talk]);
  expect(member).toBeDefined();
  if (mode === "ambiguous") {
    const rows = await coverage();
    expect(rows.items.map(item => item.status)).toEqual(["offered", "unknown", "offered", "unknown"]);
    expect(rows.items.some(item => item.span || item.visibleSeq)).toBe(false);
    hold.open();
    await talk;
    return;
  }
  const packet = (await pending())!;
  expect(packet.task).toBe(first!);
  expect(packet.input).toBeGreaterThan(0);
  expect(packet.delivery.status).toBe("offered");
  expect(packet.event.audience).toEqual([helper!.agent!.id]);
  expect(packet.event.work).toEqual(origin());
  expect(captures).toBe(1);
  expect(h.evidence).not.toHaveProperty("flush");
  const enrolled = member!;
  const producer = helper!;
  compareActive?.({ kind: "delivery", scope: producer.scope, packet });
  const changedGrant = (s: TrustedRunScope) => ({ ...s, grant: { ...s.grant, rev: "other" } });
  await expect(pending({ scope: changedGrant(producer.scope) })).rejects.toThrow("forbidden");
  await expect(pending({ origin: { ...origin(), attempt: "other" } })).rejects.toThrow("forbidden");
  await expect(pending({ agent: lead })).rejects.toThrow("forbidden");
  await expect(pending({ checkpoint: "other" })).rejects.toThrow("forbidden");
  member = undefined;
  await expect(pending()).rejects.toThrow("forbidden");
  member = { ...enrolled, expires: 1 };
  await expect(pending()).rejects.toThrow("forbidden");
  member = { ...enrolled, supervisor: changedGrant(supervisor) };
  await expect(pending()).rejects.toThrow("forbidden");
  member = { ...enrolled, supervisor: { ...scope, path: { ...scope.path, attempt: "other" } } };
  await expect(pending()).rejects.toThrow("forbidden");
  member = enrolled;
  if (signed) {
    const owner = parent!;
    parent = undefined;
    await expect(pending()).rejects.toThrow("forbidden");
    parent = { ...owner, run: "substitute" };
    await expect(pending()).rejects.toThrow("forbidden");
    parent = owner;
    member = { ...enrolled, scope: { ...enrolled.scope, grant: scope.grant } };
    await expect(pending()).rejects.toThrow("forbidden");
    member = enrolled;
  }
  deny = true;
  await expect(flush(packet)).rejects.toThrow("forbidden");
  deny = false;
  const corrupt = async (changes: { task: number } | { slot: number } | { brief: null }) => {
    const id = enrolled.parent as ConversationId;
    const actor = producer.agent!.id;
    if (!inspect) return;
    return storage.run(producer, () => inspect().record(producer.scope, ref("child"), async ({ seat }) => {
      const row = (await seat.readMembers(id))[actor]!;
      const child = row.child;
      if (!child || typeof child !== "object" || Array.isArray(child)) throw Error("missing");
      await seat.saveMember(id, actor, { ...row, child: { ...child, ...changes } });
      try { await expect(pending()).rejects.toThrow("forbidden"); }
      finally { await seat.saveMember(id, actor, row); }
    }));
  };
  await corrupt({ task: producer.child!.task + 1 });
  await corrupt({ slot: 1 });
  await corrupt({ brief: null });
  if (inspect) {
    await storage.run(producer, () => inspect().record(producer.scope, ref("child"), async ({ seat }) => {
      const child = producer.child!;
      const seal = key("store", "child-launch", child.parent, child.task, child.slot);
      const id = key("store", "operation", operation);
      const saved = await seat.harness.commit(async tx => {
        const row = await tx.doc(effect, seal, null);
        const value = row.value;
        row.value = "";
        return value;
      }, seat.own);
      expect(saved).toBeTruthy();
      try { await expect(pending()).rejects.toThrow("forbidden"); }
      finally { await seat.harness.commit(async tx => { (await tx.doc(effect, seal, null)).value = saved; }, seat.own); }
      const prior = await seat.harness.commit(async tx => {
        const doc = await tx.doc(effect, id, null);
        const value = doc.value;
        const row: Operation = JSON.parse(value);
        row.fact.custody = "other";
        doc.value = JSON.stringify(row);
        return value;
      }, seat.own);
      try { await expect(pending()).rejects.toThrow("forbidden"); }
      finally { await seat.harness.commit(async tx => { (await tx.doc(effect, id, null)).value = prior; }, seat.own); }
    }));
  }
  expect(published).toEqual([]);
  expect(await pending()).toEqual(packet);
  for (const status of ["offered", "admitted", "request-visible"] as const) {
    const stage = (await pending())!;
    expect(stage.delivery).toMatchObject({ source: brief, status });
    if (status === "request-visible") expect(stage.delivery.span).toMatchObject({ digest: brief.digest, part: "brief" });
    expect(await flush(stage)).toBe(1);
  }
  const requests = [packet.delivery.request];
  if (history) {
    expect(childOp).toBeDefined();
    for (const status of ["offered", "admitted", "request-visible"] as const) {
      const next = (await pending())!;
      if (status === "offered") requests.push(next.delivery.request);
      expect(next.delivery).toMatchObject({ source: brief, status, request: requests[1] });
      expect(next.task).toBe(follow!);
      expect(next.input).toBe(packet.input);
      expect(await flush(next)).toBe(1);
    }
  }
  expect(await pending()).toBeUndefined();
  async function place(op: string, briefRef: Ref, ...material: Ref[]) {
    current = { ...basis, sources: [briefRef, ...material] };
    active = registration();
    const start: Start = { op, origin: root, basis: current, pieces: [
      { ...ceiling, slot: 0, target: "helper-1", reportTo: lead.id, briefRef, material }
    ] };
    const result = await storage.run({ use: { kind: "work", action: "start", target: ref("helper-1") },
      checkpoint: start.op, origin: root, scope: supervisor }, () => h.work!.start(supervisor, start));
    if (!result.ok) throw Error(result.cause);
    const input = result.pieces.items[0].current!;
    active.issued.resolve({ work: { assignment: result.assignment, piece: input.piece, attempt: input.attempt, run,
      conversation: String(member!.conversation), session: member!.scope.session }, submission: input.submission });
    if (fault) {
      const stop = await denied.promise;
      expect(s.model.requests).toHaveLength(5);
      member = enrolled;
      unavailable = undefined;
      withdrawn = false;
      await stop();
    }
    await active.settled.promise;
  }
  // Exercise the same aggregate limit with distinct attachments. The
  // original brief and one attachment now fit with room to spare.
  const attachments = mode === "bounded" ? [attachment, extra, ref("Cyan"), ref("Rose")] : [attachment];
  await place("place", assigned, ...attachments);
  expect(captures).toBe(2);
  if (fault) {
    expect(settlements).toHaveLength(1);
    expect(readsBy).toEqual([producer.agent!.id]);
    expect(s.model.requests).toHaveLength(5);
    expect((await pending())!.task).toBe([...placements.keys()][0]);
    hold.open();
    await talk;
    return;
  }
  if (mode === "changed" || mode === "bounded") {
    expect(reads).toBe(3);
    expect(s.model.requests).toHaveLength(3);
    expect(await pending()).toBeUndefined();
    expect((await coverage()).items.map(item => item.request)).toEqual(Array(3).fill(packet.delivery.request));
    hold.open();
    await talk;
    return;
  }
  const inbox = s.model.requests[parentReply].messages.filter(m => m.role === "user").at(-1)?.content;
  if (typeof inbox !== "string") throw Error("inbox");
  expect(inbox).toContain(content(assigned));
  for (const status of ["offered", "admitted", "request-visible"] as const) {
    const original = (await pending())!;
    expect(original.delivery).toMatchObject({ source: brief, status });
    expect(await flush(original)).toBe(1);
  }
  const placed = (await pending())!;
  expect(placed.delivery.source).toEqual(assigned);
  const seen = await coverage(placed.delivery.request);
  expect(seen.items.filter(i => i.status === "request-visible").map(i => i.source)).toEqual([brief, assigned]);
  approved = false;
  await expect(pending()).rejects.toThrow("forbidden");
  approved = true;
  expect(placed.task).toBe([...placements.keys()][0]);
  expect(placed.input).toBe(later!.input);
  if (round) {
    expect(readsBy).toEqual([producer.agent!.id]);
    expect(sponsoredOp).toBeDefined();
    expect(sponsoredOp).not.toBe(childOp);
    expect(later!.task).not.toBe(placed.task);
    await expect(flush({ ...placed, task: later!.task })).rejects.toThrow("forbidden");
  }
  expect(placed.task).not.toBe(packet.task);
  expect(placed.input).not.toBe(packet.input);
  expect(placed.delivery.status).toBe("offered");
  expect(placed.delivery.request).not.toBe(packet.delivery.request);
  await expect(flush(packet)).rejects.toThrow("forbidden");
  await expect(flush({ ...placed, task: packet.task })).rejects.toThrow("forbidden");
  member = { ...enrolled, scope: changedGrant(enrolled.scope) };
  await expect(pending()).rejects.toThrow("forbidden");
  member = { ...enrolled, custody: ref("replacement") };
  await expect(pending()).rejects.toThrow("forbidden");
  member = enrolled;
  await corrupt({ task: producer.child!.task + 1 });
  expect(await pending()).toEqual(placed);
  if (inspect) {
    await storage.run(producer, () => inspect().record(producer.scope, ref("child"), async ({ seat, service }) => {
      await service.commit(producer.scope, async writer => {
        for (const op of [childOp!, operation!]) {
          await expect(writer.operation(op)).rejects.toThrow("forbidden");
          await expect(writer.dispatch(op)).rejects.toThrow("forbidden");
          await expect(writer.recovering(op)).rejects.toThrow("forbidden");
        }
      });
      const group = key(partition(producer.scope, "store"), producer.scope.path,
        producer.scope.generation, origin(), producer.agent!.id);
      const id = key(key(group, placed.delivery.request), 6);
      const saved = await seat.harness.commit(async tx => {
        const doc = await tx.doc(index, id, null);
        const value = doc.value;
        doc.value = JSON.stringify({ ...JSON.parse(value), entry: "other" });
        return value;
      }, seat.own);
      try { expect((await coverage(placed.delivery.request)).items).toEqual([]); }
      finally { await seat.harness.commit(async tx => { (await tx.doc(index, id, null)).value = saved; }, seat.own); }
      await seat.harness.commit(async tx => {
        const op = await tx.doc(effect, key("store", "operation", childOp), null);
        const row: Operation = JSON.parse(op.value);
        const link = await tx.doc(effect, key("store", "tool-result", row.fact.conversation, row.fact.task), null);
        const result = JSON.parse(link.value);
        expect(result.input).toBe(packet.input);
        link.value = JSON.stringify({ ...result, input: placed.input });
      }, seat.own);
    }));
  }
  if (history) {
    withdrawOnRead = true;
    await expect(pending()).rejects.toThrow("forbidden");
    approved = true;
    expect((await coverage(placed.delivery.request)).items).toEqual([]);
    withdrawOnRead = false;
    approved = true;
  }
  const previous = { task: placed.task, input: placed.input };
  const successor = later!;
  if (history) {
    await place("second", extra);
    expect(later!.task).not.toBe(previous.task);
    expect(later!.input).not.toBe(previous.input);
    if (mode === "withheld" || inspect) {
      expect(reads).toBe(inspect ? 6 : 3);
      expect(s.model.requests).toHaveLength(5);
      expect(await pending()).toEqual(placed);
      hold.open();
      await talk;
      return;
    }
    expect(s.model.requests).toHaveLength(7);
    expect(reads).toBe(9);
    expect(settlements).toHaveLength(2);
    expect(new Set(settlements).size).toBe(2);
    expect(await pending()).toEqual(placed);
  }
  lost = true;
  await expect(flush(placed)).rejects.toThrow("lost");
  hold.open();
  await talk;
  await h.close();
  if (physical) {
    expect(decisions).toContainEqual({ admitted: false, call: "t-1" });
    expect(decisions).toContainEqual({ admitted: true, call: "t-1" });
    expect(decisions.every(d => d.call === "t-1")).toBe(true);
    const { writer } = physical;
    const delivery = { kind: "delivery" as const, scope: producer.scope, packet: placed };
    expect(writer.work(delivery)).toBe("completed");
    expect(writer.work({ ...delivery, packet })).toBe("completed");
    expect(writer.work({ ...delivery, scope: changedGrant(producer.scope) })).toBe("unknown");
    expect(writer.work({ ...delivery, packet: { ...placed, event: { ...placed.event, seq: "1" } } })).toBe("unknown");
    expect(writer.work({ ...delivery, packet: { ...placed, task: packet.task } })).toBe("unknown");
    expect(writer.work({ ...delivery, packet: { ...placed, input: packet.input } })).toBe("unknown");
    expect(writer.work({ ...delivery, packet: { ...placed, delivery: { ...placed.delivery, recipient: lead.id } } })).toBe("unknown");
    expect(writer.work({ kind: "launch", child: { ...producer.child!, slot: 1 }, task: packet.task })).toBe("unknown");
    expect(writer.work({ kind: "launch", child: producer.child!, task: packet.task, input: packet.input })).toBe("completed");
    expect(placementsSeen).toHaveLength(3);
    for (const query of placementsSeen) {
      expect(writer.work(query)).toBe("completed");
      const reporter = reporters.get(query.locator.task)!;
      expect(writer.work({ kind: "task", key: reporter })).toBe("completed");
      expect(writer.work({ kind: "task", key: { ...reporter, conversation: member!.conversation } })).toBe("unknown");
      expect(writer.work({ ...query, previous: query.locator })).toBe("unknown");
      expect(writer.work({ ...query, member: { ...query.member, custody: ref("replacement") } })).toBe("unknown");
      expect(writer.work({ ...query, locator: { ...query.locator, generationTask: packet.task } })).toBe("unknown");
    }
    if (catalog) {
      withdrawAt = 2;
      expect(writer.work(delivery)).toBe("unknown");
      expect(withdrawAt).toBe(0);
      expect(writer.current()).toBeUndefined();
      expect(catalog.writer.current()?.session).toBe("catalog");
    }
    replaced = true;
    expect(writer.work(delivery)).toBe("unknown");
    replaced = false;
    expect(writer.work(delivery)).toBe("unknown");
    physical.close();
    catalog?.close();
    await connect(false);
  }
  h = open();
  lost = false;
  await expect(pending({ checkpoint: ticket.checkpoint })).rejects.toThrow("forbidden");
  expect(await pending()).toEqual(placed);
  changeProof = true;
  await expect(flush(placed)).rejects.toThrow("forbidden");
  changeProof = false;
  approved = true;
  expect(await pending()).toEqual(placed);
  replaceOnAck = true;
  await expect(flush(placed)).rejects.toThrow("forbidden");
  replaceOnAck = false;
  member = enrolled;
  expect(await pending()).toEqual(placed);
  revokeOnAck = true;
  await expect(flush(placed)).rejects.toThrow("forbidden");
  revoked = revokeOnAck = false;
  expect(await pending()).toEqual(placed);
  expect(await flush(placed)).toBe(1);
  expect(published.slice(-5)).toEqual(["recorded", "duplicate", "duplicate", "duplicate", "duplicate"]);
  let entry: string | undefined;
  for (const status of ["admitted", "request-visible"] as const) {
    const next = (await pending())!;
    expect(next).toMatchObject(previous);
    expect(next.delivery).toMatchObject({ status, request: placed.delivery.request, source: assigned });
    if (status === "request-visible") {
      entry = next.delivery.entry;
      expect(entry).toBeDefined();
      expect(inbox.slice(next.delivery.span!.from, next.delivery.span!.to)).toBe(content(assigned));
    }
    expect(await flush(next)).toBe(1);
  }
  for (const status of ["offered", "admitted", "request-visible"] as const) {
    const next = (await pending())!;
    expect(next).toMatchObject(previous);
    expect(next.delivery).toMatchObject({ status, request: placed.delivery.request, source: attachment });
    if (status === "request-visible") {
      expect(next.delivery.entry).toBe(entry!);
      expect(next.delivery.span).toMatchObject({ digest: attachment.digest, part: "material-1" });
      expect(inbox.slice(next.delivery.span!.from, next.delivery.span!.to)).toBe(content(attachment));
    }
    expect(await flush(next)).toBe(1);
  }
  if (!history) {
    expect(await pending()).toBeUndefined();
    expect(s.model.requests).toHaveLength(parentReply + 1);
    return;
  }
  requests.push(placed.delivery.request);
  for (const [generation, sources] of [
    [successor, [brief, assigned, attachment]],
    [later!, [brief, extra, assigned, attachment]],
  ] as const) {
    const request = (await pending())!.delivery.request;
    requests.push(request);
    for (const source of sources) {
      for (const status of ["offered", "admitted", "request-visible"] as const) {
        const next = (await pending())!;
        expect(next).toMatchObject(generation);
        expect(next.delivery).toMatchObject({ source, status, request });
        if (status === "request-visible" && (source === assigned || source === attachment)) {
          expect(next.delivery.entry).toBe(entry!);
          expect(inbox.slice(next.delivery.span!.from, next.delivery.span!.to)).toBe(content(source));
        }
        expect(await flush(next)).toBe(1);
      }
    }
  }
  expect(await pending()).toBeUndefined();
  expect(new Set(requests).size).toBe(5);
  const page = await coverage(requests[4]);
  expect(page.next).toBeDefined();
  const more = await coverage(requests[4], page.next);
  expect(more.more).toBe(false);
  expect([...page.items, ...more.items].filter(i => i.status === "request-visible").map(i => i.source))
    .toEqual([brief, extra, assigned, attachment]);
  expect((await coverage(requests[2], page.next)).unavailable).toBe("stale");
  expect(s.model.requests).toHaveLength(7);
  const results = (at: number) => s.model.requests[at].messages.filter(m => m.role === "toolResult");
  expect(results(2)).toMatchObject([{ toolName: "todo", toolCallId: "c-1", isError: false }]);
  expect(results(3)).toMatchObject([{ toolName: "task", toolCallId: "t-1", isError: false }]);
  expect(results(4)).toMatchObject([{ toolName: "todo", toolCallId: "c-1", isError: false, content: results(2)[0].content }]);
  for (const index of [5, 6]) expect(results(index)).toMatchObject([
    { toolName: "todo", toolCallId: "c-1", isError: false, content: results(2)[0].content },
    { toolName: "color_read", toolCallId: "c-2", isError: false, content: [{ type: "text", text: "Blue" }] },
  ]);
  expect(readsBy).toEqual([producer.agent!.id]);
  expect(s.model.requests[6].messages.filter(m => m.role === "user").map(m => m.content)).toContain(inbox);
  await h.close();
  close = undefined;
  const seats = new Seats(env.durable, env.log, DEFAULT_SETTINGS.durable);
  const held = await seats.hold(thread, seats.latest);
  try {
    const read = snapshot(held.seat, new Budget({ scan: 8, bytes: 65536 }));
    const rows = await Promise.all([operation, childOp, sponsoredOp].map(op => read<Operation>(effect, key("store", "operation", op))));
    expect(rows[0]?.admission.scope).toEqual(ticket.scope);
    expect(rows[0]?.fact.call).toBe("t-1");
    expect(new Set([ticket.scope.grant, supervisor.grant, producer.scope.grant, enrolled.scope.grant].map(digest)).size).toBe(4);
    expect(rows.map(row => [row?.phase, row?.fact.tool])).toEqual([["closed", "task"], ["closed", "todo"], ["closed", "color_read"]]);
    const root = partition(producer.scope, "store");
    const claims = await Promise.all(requests.map(request => {
      const id = key(root, "request", producer.scope.path, producer.scope.generation, producer.origin, producer.agent!.id, request);
      return read<{ task: number; placement: string; entries: number[]; results: { entry: number; op: string }[] }>(delivery, id);
    }));
    expect(claims.map(c => c!.task)).toEqual([first!, follow!, placed.task, successor.task, later!.task]);
    expect(new Set(claims.map(c => c!.placement)).size).toBe(5);
    expect(new Set(rows.map(row => row!.admission.invocation)).size).toBe(3);
    expect(claims[4]!.entries).toContain(claims[3]!.results[0]!.entry);
    for (const claim of claims.slice(2)) expect(claim!.entries).toContain(claims[1]!.results[0]!.entry);
    expect(claims.map(c => c!.results.map(r => r.op))).toEqual([[], [childOp!], [], [sponsoredOp!], []]);
  } finally {
    await held.letGo();
    await seats.close(true);
  }
}
