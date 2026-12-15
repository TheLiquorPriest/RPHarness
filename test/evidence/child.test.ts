// §5.delivery. An invented issuer supplies material. The mounted Pi writer
// derives both the original brief and the sponsored request positions.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { AssignmentChild, AssignmentMember, AuthorityLease, AuthorityUse, DeliveryOutbox, DeliveryPacket,
  Environment, Start, Ref, TrustedRunScope, WorkOrigin, WorkRef } from "../../src/contract";
import { digest as textDigest, key } from "../../src/evidence/storage";
import { createHarness } from "../../src";
import { digest, same } from "../../src/harness/authority";
import * as stock from "../../src/harness/stock-evidence";
import { evidenceTarget } from "../../src/harness/stock-producer";
import { talkUse } from "../../src/harness/stock-reads";
import { machineClock } from "../../src/hosts/folder/basics";
import { rigModels } from "../../src/testing/rig";
import { CHAT, USER, WatchedSink, stage, gate } from "../harness/support";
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
const ceiling = { lifetime: "scoped" as const, rightsLimit: [], budgetLimit: { calls: 2 } };
type Pin = Pick<AuthorityLease, "scope" | "use" | "checkpoint" | "agent"> & { origin: WorkOrigin; child?: AssignmentChild };
const unused = (): never => { throw Error("unexpected"); };

test("a kept Task and its sponsored placement replay only the original private deliveries", () => exercise());
test("two permitted revisions with the same digest cannot identify the original brief", () => exercise("ambiguous"));
test("changing the independent material at the writer prevents a sponsored request", () => exercise("changed"));
test("exhausting the aggregate writer scan rolls the entire sponsored request back", () => exercise("bounded"));

test("the child writer refuses a substituted saved slot or parent task", () => {
  let active!: stock.StockEvidence;
  const factory = stock.createStockEvidence;
  const observer = spyOn(stock, "createStockEvidence").mockImplementation(deps => active = factory(deps));
  onTestFinished(() => { observer.mockRestore(); });
  return exercise(undefined, () => active);
});

async function exercise(mode?: "ambiguous" | "changed" | "bounded", inspect?: () => stock.StockEvidence) {
  const hold = gate();
  let close: (() => Promise<void>) | undefined;
  onTestFinished(async () => { hold.open(); await close?.(); });
  const definition = (name: string, tools: string) => LEAD_FILE.replace("name: lead", "name: " + name)
    .replace(/tools: .+/, "tools: [" + tools + "]").replace(/reads:[\s\S]+?---/, "---");
  const s = await stage({ durable: true, files: {
    ".agents/keeper.md": definition("keeper", "task"), ".agents/helper.md": definition("helper", "todo"),
  }, answers: [
    { pieces: [{ call: "task", id: "t-1", args }] }, { pieces: [{ text: "Blue" }] },
    { pieces: [{ hold }, { text: "Green" }] }, { pieces: [{ text: "Gold" }] },
  ] });
  await s.harness.close();
  const supervisor: TrustedRunScope = { ...thread, host: s.env.id, principal: lead.id, generation: "stable",
    grant: ref("grant"), path: { space: "room", epoch: "one", branch: "blue" } };
  const scope = { ...supervisor, path: { ...supervisor.path, attempt: "first" } };
  const ticket: Pin = { use: talkUse("room", thread.session, run, lead.definition, "Beacon"), checkpoint: "talk",
    agent: lead, origin: { assignment: "thread", attempt: "first", session: thread.session, talk: thread.session, run }, scope };
  const storage = new AsyncLocalStorage<Pin>();
  const cursorKey = randomBytes(32);
  const basis = { scope: supervisor.path, sources: [assigned, attachment], reads: [], contracts: [] };
  const issued = Promise.withResolvers<{ work: WorkRef; submission: string }>();
  const settled = Promise.withResolvers<void>();
  let helper: Pin | undefined, member: AssignmentMember | undefined, parent: AssignmentMember | undefined;
  let operation: string | undefined, invocation: string | undefined;
  let later: { task: number; input: number } | undefined;
  let first: number | undefined;
  let approved = true, changeProof = false, reads = 0;
  const original = mode === "ambiguous" ? [brief, { ...brief, rev: "alias" }] : [brief];
  let outbox!: DeliveryOutbox;
  const published: string[] = [];
  let retained: DeliveryPacket | undefined;
  let revoked = false, lost = false, revokeOnAck = false, deny = false, replaceOnAck = false;
  let captures = 0;
  const origin = () => {
    if (!helper?.origin.assignment) throw Error("origin");
    return helper.origin;
  };
  const env: Environment = {
    ...s.env, clock: machineClock,
    authority: {
      inventory: () => "ready",
      seat: owner => same(owner, thread) ? {
        check(q) {
          if (q.kind !== "generation") return "unknown";
          if (q.conversation !== helper?.child?.conversation) return "owned";
          const use = storage.getStore()?.use;
          if (use?.kind !== "evidence") return "owned";
          if (use.action === "record" && !later) first ??= q.task;
          return !deny && (q.task === first || q.task === later?.task) ? "owned" : "unknown";
        },
        interrupted: () => false,
      } : undefined,
      async acquire() {
        const pin = storage.getStore();
        if (!pin) return;
        let valid = true;
        return { ...pin, actor: pin.agent?.id ?? pin.scope.principal, run, store: "store", root: thread.session,
          basis: pin.child ? { ...basis, scope: pin.scope.path, sources: original } : { ...basis, scope: pin.scope.path },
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
            parts: [], withdrawn: [], proofs: pin.child && later && approved ? [assigned, attachment] : [] };
        },
        async authorize(call, admission) {
          if (storage.getStore() !== ticket || call.name !== "task" || !same(call.args, args)) return;
          operation ??= call.op;
          if (operation !== call.op) return;
          if (admission) invocation = call.invocation;
          return { approvals: [], units: [] };
        },
        recover(op, index, callback) {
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
      resolve: async (_, refs) => ({ status: "resolved", sources: refs.map(material) }),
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
          if (pin?.child && (pin !== helper || actor !== pin.agent?.id ||
              !same(refs, later ? [brief, assigned, attachment] : [brief]))) return;
          const changed = pin?.child && later && ++reads === 3 && mode === "changed";
          return refs.map(r => ({ name: "color", text: changed && same(r, assigned) ? "Amber" : content(r), source: material(r) }));
        },
        async producer(locator, callback) {
          const placed = await issued.promise;
          if (!member || locator.assignment !== placed.work.assignment || locator.store !== "store" ||
            locator.submission && locator.submission !== placed.submission) throw Error("attempt");
          if (locator.input) {
            if (!locator.generationTask || locator.conversation !== member.conversation ||
              locator.submission !== placed.submission || locator.action !== "admit") throw Error("placement");
            later = { task: locator.generationTask, input: locator.input };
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
          if (action === "settle") settled.resolve();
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
  const coverage = (request?: string) => {
    const recipient = helper!.agent!.id;
    const target = evidenceTarget({ scope: helper!.scope, actor: recipient }, "coverage", [origin(), recipient, request ?? null]);
    return storage.run({ ...helper!, use: { kind: "evidence", action: "coverage", target } },
      () => h.evidence!.coverage(helper!.scope, { work: origin(), recipient, request }));
  };
  const flush = (packet: DeliveryPacket) => {
    retained = packet;
    const { event } = packet;
    const target = { space: "room", kind: "delivery", id: event.id, rev: event.rev, digest: digest(event), part: digest(packet) };
    return storage.run({ ...helper!, use: { kind: "evidence", action: "publish", target } }, () => outbox.flush(helper!.scope));
  };
  const talk = storage.run(ticket, () => h.talk!(thread, "keeper", "Beacon", new WatchedSink()));
  await Promise.race([s.model.received(3), talk]);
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
  expect(published).toEqual([]);
  expect(await pending()).toEqual(packet);
  for (const status of ["offered", "admitted", "request-visible"] as const) {
    const stage = (await pending())!;
    expect(stage.delivery).toMatchObject({ source: brief, status });
    if (status === "request-visible") expect(stage.delivery.span).toMatchObject({ digest: brief.digest, part: "brief" });
    expect(await flush(stage)).toBe(1);
  }
  expect(await pending()).toBeUndefined();
  const start: Start = { op: "place", origin: root, basis, pieces: [
    { ...ceiling, slot: 0, target: "helper-1", reportTo: lead.id, briefRef: assigned, material: [attachment] }
  ] };
  const result = await storage.run({ use: { kind: "work", action: "start", target: ref("helper-1") },
    checkpoint: start.op, origin: root, scope: supervisor }, () => h.work!.start(supervisor, start));
  if (!result.ok) throw Error(result.cause);
  const input = result.pieces.items[0].current!;
  issued.resolve({ work: { assignment: result.assignment, piece: input.piece, attempt: input.attempt, run,
    conversation: String(member!.conversation), session: member!.scope.session }, submission: input.submission });
  await settled.promise;
  expect(captures).toBe(2);
  if (mode === "changed" || mode === "bounded") {
    expect(reads).toBe(3);
    expect(s.model.requests).toHaveLength(3);
    expect(await pending()).toBeUndefined();
    expect((await coverage()).items.map(item => item.request)).toEqual(Array(3).fill(packet.delivery.request));
    hold.open();
    await talk;
    return;
  }
  const inbox = s.model.requests[3].messages.filter(m => m.role === "user").at(-1)?.content;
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
  expect(placed).toMatchObject(later!);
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
  lost = true;
  await expect(flush(placed)).rejects.toThrow("lost");
  hold.open();
  await talk;
  await h.close();
  h = open();
  lost = false;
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
    expect(next).toMatchObject(later!);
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
    expect(next).toMatchObject(later!);
    expect(next.delivery).toMatchObject({ status, request: placed.delivery.request, source: attachment });
    if (status === "request-visible") {
      expect(next.delivery.entry).toBe(entry!);
      expect(next.delivery.span).toMatchObject({ digest: attachment.digest, part: "material-1" });
      expect(inbox.slice(next.delivery.span!.from, next.delivery.span!.to)).toBe(content(attachment));
    }
    expect(await flush(next)).toBe(1);
  }
  expect(await pending()).toBeUndefined();
  expect(s.model.requests).toHaveLength(4);
}
