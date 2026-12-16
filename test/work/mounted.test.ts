// §5.delegation. Disposable invented folder, saved Team member and scripted
// Pi model. All requests use the installed authenticated Harness factory.
import { expect, onTestFinished, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Team } from "../../src/agents/team";
import { digest, same } from "../../src/harness/authority";
import { createStockEvidence } from "../../src/harness/stock-evidence";
import { evidenceTarget, stockProducer } from "../../src/harness/stock-producer";
import type { AssignmentLocator, AssignmentMember, AuthorityLease, AuthorityLimits, AuthorityUse, DeliveryOutbox, DeliveryPacket, Start, WorkAction, WorkApi, WorkLimits } from "../../src/contract";
import { Seats } from "../../src/durable/seats";
import { createFacts, loadGuidance } from "../../src/files";
import { createHarness, localScope } from "../../src";
import { gate, request, stage } from "../harness/support";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { createFolderHost, type FolderController, type FolderEnrollment, type FolderGrant } from "../../src/hosts/folder";
import { folderAssignments, workTarget } from "../../src/hosts/folder/authority-work";
import { Budget, RunTrace } from "../../src/loop";
import { KIT_SEED } from "../../src/testing/kit/seed";
import { scriptedModel, scriptedSource } from "../../src/testing/rig";
import { heads, messages } from "../../src/work/records";
import { layFolderSeed } from "../hosts/folder-kit";
import { terms, texts, TraceRecorder } from "../loop/support";

const limits: AuthorityLimits = {
  rows: 5, bytes: 16384, scan: 32, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 8192, minCheckMs: 100, maxCheckMs: 500, retryMs: 100,
};
const defaults: WorkLimits = { lifetime: "scoped", rightsLimit: [], budgetLimit: { calls: 2 } };
const { user } = KIT_SEED.scope;
const root = { user, chat: undefined, session: "root" };
const origin = { root: { space: "room", kind: "request", id: "root", rev: "one", digest: "one" } };
const agent = { id: "child", parent: "parent", definition: "narrator" };

const childRef = agent;
async function fixture(unkeyed = false, ceiling = defaults, initial?: Start["join"], owed = false, enrolled = false) {
  const run = "run-1";
  const job = ceiling.lifetime === "job" ? run : undefined;
  const standing = ceiling.lifetime === "standing" ? "narrator" : undefined;
  const root = { user, chat: standing ? KIT_SEED.scope.chat : undefined, session: "root" };
  const agent = { ...childRef, ...(job && { job }) };
  const dir = await mkdtemp(join(tmpdir(), "work-mount-"));
  const close: Array<() => Promise<void>> = [() => rm(dir, { recursive: true, force: true })];
  onTestFinished(async () => { for (const fn of close.reverse()) await fn(); });
  await layFolderSeed(KIT_SEED, dir);
  const key = randomBytes(32);
  const base: FolderEnrollment = {
    ...root, root: root.session, principal: agent.parent, space: "room", grant: "seed", generation: "g1",
    revision: "r1", expires: Date.now() + 90000, checkpoint: "check", origin,
    files: ["@global/TURN.md", "@global/ALL-AGENTS.md"], workflows: [], access: { kind: "summary", target: origin.root },
  };
  const executor = { ...base, session: "child-session", principal: agent.id, run };
  const log: unknown[] = [];
  const flags = { paused: false, hold: false, lost: false, wrong: false, staleReporter: false, deny: false };
  const acks = new Map<string, string[]>();
  const earlier = await createFolderHost({ dir, user });
  const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" as const };
  const staging = new Seats(earlier.durable, earlier.log, settings);
  const saved = await staging.hold(root, settings);
  const parentKey = standing ? "standing:" + standing : root.session;
  const parent = await saved.seat.conversation(parentKey, saved.seat.own);
  const child = unkeyed
    ? (await saved.seat.harness.createConversation({ ownership: { kind: "ownerless" } }, saved.seat.own)).id
    : await saved.seat.conversation(agent.id, saved.seat.own);
  const receiver = { ...base, principal: "receiver", session: "next-session" };
  const route = { key: receiver.session, node: receiver.principal, speaker: { owner: true as const },
    conversation: await saved.seat.conversation(receiver.session, saved.seat.own) };
  const roster = {
    supervisor: { key: parentKey, node: agent.parent, conversation: parent, speaker: { owner: true as const } },
    executor: { key: agent.id, node: agent.id, conversation: child, peer: false, owed },
  };
  await saved.seat.saveMember(parent, agent.id, { ref: agent, parent: { agent: agent.parent, run, call: "launch" },
    session: executor.session, conversation: child, level: 1, kept: true, over: false, messages: 0, operation: "sub", task: "" });
  saved.release();
  await staging.close();
  await earlier.close();
  let serial = 0;
  const script = scriptedModel([{ pieces: [{ text: "green" }] }, { pieces: [{ text: "blue" }] }], { id: "script" });

  let childRoute: AssignmentMember | undefined;
  let placed: AssignmentLocator | undefined;
  const history: string[] = [];
  async function open(restart = false, successor?: { grant: FolderGrant; assignment: string }) {
    let controller!: FolderController;
    const host = await createFolderHost({
      dir, user, log: { debug() {}, info() {}, warn(...args) { log.push(args); }, error(...args) { log.push(args); } },
      authority: {
        key, connect(c) { controller = c; }, limits: () => enrolled ? { ...limits, scan: 256 } : limits,
        registry: () => ({ rev: "r", actions: [], roles: [], predicates: [] }),
        async hold(i) {
          if (i.user !== user || !Object.hasOwn(i, "chat") || i.chat !== root.chat || i.root !== root.session ||
            !(i.principal === agent.parent && i.session === base.session ||
              i.principal === receiver.principal && i.session === receiver.session ||
              i.principal === agent.id && (i.session === executor.session || enrolled && i.session === root.session) && i.run === run)) return;
          let live = true;
          return { current: () => live && !flags.deny && host.clock.now() < i.expires, release() { live = false; } };
        },
        async inventory() { return; },
      },
    });
    const released = Promise.withResolvers<void>();
    const observing = Promise.withResolvers<void>();
    host.authority!.seat = owner => owner.user !== user || owner.chat !== root.chat || owner.session !== root.session ? undefined : {
      check(target) {
        if (target.kind !== "generation" || target.conversation !== child) return "unknown";
        if (flags.hold) { observing.resolve(); return "held"; }
        return "owned";
      },
      until: () => released.promise, interrupted: () => false,
    };
    const dispatch = Promise.withResolvers<void>();
    const completion = Promise.withResolvers<void>();
    const delivery = Promise.withResolvers<void>();
    const reported = Promise.withResolvers<void>();
    const duplicate = Promise.withResolvers<void>();
    const observed: AssignmentLocator[] = [];
    const authority = host.work!.assignments!;
    const prepared = Promise.withResolvers<void>();
    const issued = new AsyncLocalStorage<{ use: AuthorityUse; packet?: DeliveryPacket; change?: Partial<AuthorityLease> }>();
    let outbox!: DeliveryOutbox;
    const state = { lost: true, revokeOnAck: false, revoked: false, task: true, member: true,
      change: undefined as ((m: AssignmentMember) => AssignmentMember) | undefined };
    const get = authority.member.bind(authority);
    authority.member = async (actor, by) => {
      if (issued.getStore()) {
        if (!state.member || actor !== agent.id || !childRoute) return;
        return state.change ? state.change(structuredClone(childRoute)) : structuredClone(childRoute);
      }
      const item = await get(actor, by);
      if (enrolled && item?.agent) childRoute = structuredClone(item);
      return flags.wrong && item?.agent ? { ...item, run: "changed" } : item;
    };
    const produce = authority.producer.bind(authority);
    authority.producer = async (locator, callback) => {
      observed.push(locator);
      if (enrolled && locator.input) placed = structuredClone(locator);
      if (flags.staleReporter && locator.action === "settle") flags.wrong = true;
      const result = await produce(locator, callback);
      if (locator.input) prepared.resolve();
      if (locator.action === "admit" && !locator.input) dispatch.resolve();
      if (locator.action === "settle") completion.resolve();
      if (locator.action === "deliver") (locator.reporting ? reported : delivery).resolve();
      return result;
    };
    const record = host.work!.record;
    host.work!.record = async (s, event) => {
      const ack = await record(s, event);
      acks.set(event.id, [...acks.get(event.id) ?? [], ack.status]);
      if (ack.status === "duplicate") duplicate.resolve();
      if (flags.lost && event.kind === "queued") {
        flags.lost = false;
        return { ...ack, id: "lost" };
      }
      return ack;
    };
    // The assignment owns the actual Pi placement. A separate signed issuer
    // holds the child producer, its requested operation and the roster pin.
    const workOrigin = { assignment: "child", attempt: "first", run, session: root.session, conversation: String(child) };
    const write = { kind: "evidence", action: "record", target: origin.root } as const;
    const enrollment = { ...base, principal: agent.id, run, grant: "producer", origin: workOrigin, checkpoint: "child-call", access: write };
    const writer = enrolled && await controller.enroll(enrollment);
    const other = enrolled && await controller.enroll({ ...enrollment, grant: "other" });
    if (writer && !restart) await expect(controller.enroll({ ...enrollment, revision: "other" })).rejects.toThrow("forbidden");
    if (writer) {
      const auth = host.authority!;
      const acquire = auth.acquire.bind(auth);
      const observer = auth.seat!;
      auth.seat = owner => {
        const held = observer(owner);
        if (!held || !issued.getStore()) return held;
        return { ...held, check: q => state.task && q.kind === "generation" && q.conversation === child &&
          q.task === placed?.generationTask ? "owned" : "unknown" };
      };
      auth.acquire = async () => {
        const original = await acquire();
        const pin = issued.getStore();
        if (!pin || !original || !same(original.scope, writer.scope) && !(other && same(original.scope, other.scope))) return original;
        return { ...original, agent, use: pin.use, ...pin.change, current: () => !state.revoked && original.current() };
      };
      const producer = auth.producer!;
      producer.capture = () => callback => writer.run(() => issued.run({ use: write }, callback));
      producer.record = () => issued.getStore()?.use === write ?
        { session: executor.session, role: "sub", parts: [], withdrawn: [] } : undefined;
      host.evidence!.connectOutbox = handle => { outbox = handle; };
      host.evidence!.publish = async (scope, event) => {
        const packet = issued.getStore()?.packet;
        if (!packet || !same(event, packet.event) || !same(scope, writer.scope) ||
          !same(event.audience, [agent.id])) throw new Error("forbidden");
        let duplicate = false;
        await host.store.update(scope, "fixture/" + digest(event), prior => {
          if (prior && prior !== JSON.stringify(packet)) throw new Error("conflict");
          duplicate = !!prior;
          return JSON.stringify(packet);
        });
        history.push(duplicate ? "duplicate" : "recorded");
        if (state.lost) throw Error("lost");
        if (state.revokeOnAck) state.revoked = true;
        return { ...event, status: duplicate ? "duplicate" : "recorded", deliveryDigest: digest(packet) };
      };
    }
    const harness = createHarness(host);
    let closed = false;
    let detach: (() => void) | undefined;
    const end = async () => {
      if (closed) return;
      closed = true;
      detach?.();
      await harness.close();
      await host.close();
    };
    close.push(end);
    const work: WorkApi = harness.work!;
    const app = folderAssignments(controller);
    const seed = await controller.enroll(base);
    const [briefRef, delta] = seed.basis.sources;
    const start: Start = { op: "launch", origin, join: initial, basis: seed.basis, pieces: [
      { ...ceiling, slot: 1, target: agent.id, reportTo: agent.parent, briefRef, material: [delta] }
    ] };
    const request = { command: start, args: null };
    const grant = successor?.grant ?? await controller.enroll({ ...base, grant: "launch", delegation: {
      recipient: agent, generation: base.generation, limits: ceiling,
    }, access: { kind: "work", action: "start", target: workTarget(base.space, agent.id, base.revision, "start", request) } });
    const original = grant.scope.grant;
    const access = (action: WorkAction, input: unknown) => ({ kind: "work" as const, action,
      target: workTarget(base.space, agent.id, base.revision, action, input, original) });
    const custody = await controller.enroll({ ...executor, grant: "custody", access: access("admit", roster) });
    const life = await controller.enroll({ ...base, files: [], grant: "life", expires: base.expires + 50000,
      access: access("effect", custody.scope.grant) });
    if (!restart) await app.register(grant, custody, life, roster, start);
    const ticket = (action: WorkAction, input: unknown) =>
      controller.enroll({ ...base, grant: "ticket-" + ++serial, checkpoint: "request-" + serial, access: access(action, input) });
    const nextTicket = (action: WorkAction, input: unknown) =>
      controller.enroll({ ...receiver, grant: "next-" + ++serial, checkpoint: "next-" + serial, access: access(action, input) });
    const setup = { duringMeans: () => {} };
    const budget = new Budget(job ? "job" : "turn", { calls: 2 });
    const trace = new RunTrace(new TraceRecorder(), root, run, host.clock, {
      get held() { return flags.paused; }, until: () => released.promise, said: () => [],
    });
    const guidance = loadGuidance(host.files, root);
    const rules = await guidance.ruleRun({ facts: createFacts(host.facts, () => ({})), patternTime: DEFAULT_SETTINGS.patternTime });
    const models = scriptedSource({ script }, user);
    const attachInput = successor ? ["read", successor.assignment] : request;
    const attach = successor ? await nextTicket("read", attachInput) : grant;
    const { team, seat, release } = await app.run(attach, original, attachInput, s => app.withService(s, successor ? "read" : "start", async ({ seat }) => {
      const evidence = writer ? createStockEvidence({ env: host, producer: stockProducer(host, () => closed).producer,
        settings: () => settings, seats: { hold: async () => ({ seat, release() {}, async letGo() {}, async close() {} }) }
      }).runner(() => seat) : undefined;
      const team = new Team({
        evidence,
        env: host, trace, job, key: standing, guidance, ids: () => "unused", models, loops: seat.teamLoops(root.session),
        means: async () => { setup.duringMeans(); return { connection: { choice: { user, connectionId: "script", model: null },
          id: "script", name: "script", label: "script" }, limits: undefined, sampling: undefined, skills: undefined, jobsAtOnce: undefined }; },
        hold: names => ({ tools: [], missing: [...names] }), unregistered() {},
        gate: () => ({ async before() { throw Error(); }, async after() { throw Error(); } }),
        texts: () => texts, rules: () => rules, budget: () => budget, settings: () => DEFAULT_SETTINGS.subAgents,
        perCall: () => DEFAULT_SETTINGS.perCall, terms: () => terms, track: () => () => {},
      });
      return { team, seat, release: await team.attachWork(parent, agent.id) };
    }));
    detach = release;
    const begin = async () => {
      const response = await app.run(grant, original, request, s => work.start(s, start));
      if (!response.ok) throw new Error(response.cause);
      return response;
    };
    const view = async (id: string, issue = ticket) => {
      const query = ["read", id];
      const response = await app.run(await issue("read", query), original, query, s => work.read(s, id));
      if (!("assignment" in response)) throw new Error(response.unavailable);
      return response;
    };
    const read = { kind: "evidence", action: "coverage", target: evidenceTarget({ scope: writer ? writer.scope : grant.scope,
      actor: agent.id }, "coverage", [workOrigin, agent.id, null]) } as const;
    const pending = (change?: Partial<AuthorityLease>, rotated = false) => {
      const held = rotated ? other : writer;
      if (!held) throw Error();
      return held.run(scope => issued.run({ use: read, change }, () => outbox.pending(scope)));
    };
    const coverage = (rotated = false) => {
      const held = rotated ? other : writer;
      if (!held) throw Error();
      return held.run(scope => issued.run({ use: read }, () =>
        harness.evidence!.coverage(scope, { work: workOrigin, recipient: agent.id })));
    };
    const flush = (packet: DeliveryPacket) => {
      if (!writer) throw Error();
      const { event } = packet;
      const use = { kind: "evidence", action: "publish", target: { space: base.space, kind: "delivery", id: event.id,
        rev: event.rev, digest: digest(event), part: digest(packet) } } as const;
      return writer.run(scope => issued.run({ use, packet }, () => outbox.flush(scope)));
    };
    const offer = async (assignment: string) => {
      const piece = (await view(assignment)).items[0];
      const command = { assignment, op: "pass", piece: piece.id, expectedRev: piece.rev };
      const to = receiver.principal;
      const accepted = await controller.enroll({ ...receiver, grant: "accepted", revision: piece.rev,
        delegation: { recipient: agent, generation: base.generation, limits: ceiling, submission: piece.current! },
        access: { kind: "work", action: "transfer",
          target: workTarget(base.space, agent.id, piece.rev, "transfer", { command, to, route }, original) } });
      const acceptance = await app.accept(accepted, original, command, route);
      const limits = { ...ceiling, acceptance };
      const input = { command, args: [to, limits] };
      const outgoing = await ticket("transfer", input);
      const send = () => app.run(outgoing, original, input, s => work.transfer(s, command, to, limits));
      return { send, accepted, command, piece, input, outgoing, limits, to };
    };
    return { app, work, host, nextTicket, parent, offer, start, request, grant, custody, life, original, delta, ticket, begin, view,
      pending, flush, state, history, coverage,
      flags, acks, open, end, team, seat, child, script, budget, dispatch, completion, delivery, reported, duplicate,
      observed, observing, released, log, setup, prepared };
  }
  return open();
}

test("an independently enrolled child replays only its own submitted task after a lost delivery acknowledgement", async () => {
  const f = await fixture(false, defaults, undefined, false, true);
  const created = await f.begin();
  await f.completion.promise;
  expect((await f.view(created.assignment)).items[0].state).toBe("completed");
  const generation = f.observed.find(item => item.input)!;
  const packet = (await f.pending())!;
  expect(packet.event.audience).toEqual([agent.id]);
  expect(packet.delivery.status).toBe("offered");
  expect(packet.event.work).toMatchObject({ assignment: "child", attempt: "first", conversation: String(f.child) });
  expect(generation.submission).toBe(created.pieces.items[0].current!.submission);
  expect(generation.assignment).toBe(created.assignment);
  expect(packet.delivery.recipient).toBe(agent.id);
  expect(packet.task).toBe(generation.generationTask!);
  expect(packet.input).toBe(generation.input!);
  expect((await f.coverage()).items[0]).toEqual(packet.delivery);
  expect((await f.coverage(true)).unavailable).toBe("forbidden");
  await expect(f.pending(undefined, true)).rejects.toThrow("forbidden");
  await expect(f.pending({ agent: undefined })).rejects.toThrow("forbidden");
  await expect(f.pending({ actor: agent.parent })).rejects.toThrow("forbidden");
  await expect(f.pending({ agent: { ...agent, parent: "other" } })).rejects.toThrow("forbidden");
  await expect(f.pending({ checkpoint: "different" })).rejects.toThrow("forbidden");
  await expect(f.pending({ origin: { ...packet.event.work, attempt: "other" } })).rejects.toThrow("forbidden");
  f.state.change = m => ({ ...m, custody: { ...m.custody, digest: "rotated" } });
  await expect(f.pending()).rejects.toThrow("forbidden");
  f.state.change = m => ({ ...m, scope: { ...m.scope, grant: { ...m.scope.grant, digest: "changed" } } });
  await expect(f.flush(packet)).rejects.toThrow("forbidden");
  f.state.change = m => ({ ...m, supervisor: { ...m.supervisor, grant: { ...m.supervisor.grant, rev: "other" } } });
  await expect(f.pending()).rejects.toThrow("forbidden");
  f.state.change = m => ({ ...m, expires: 1 });
  await expect(f.pending()).rejects.toThrow("forbidden");
  f.state.change = m => ({ ...m, agent: { ...agent, definition: "other" } });
  await expect(f.pending()).rejects.toThrow("forbidden");
  f.state.change = undefined;
  const saved = (await f.seat.readMembers(f.parent))[agent.id];
  await f.seat.saveMember(f.parent, agent.id, { ...saved, operation: "task" });
  await expect(f.pending()).rejects.toThrow("forbidden");
  await f.seat.saveMember(f.parent, agent.id, saved);
  f.state.task = false;
  await expect(f.pending()).rejects.toThrow("forbidden");
  f.state.task = true;
  f.state.member = false;
  expect((await f.coverage()).unavailable).toBe("forbidden");
  await expect(f.flush(packet)).rejects.toThrow("forbidden");
  f.state.member = true;
  await expect(f.flush({ ...packet, input: packet.input + 1 })).rejects.toThrow("forbidden");
  expect(f.history).toEqual([]);
  await expect(f.flush(packet)).rejects.toThrow("lost");
  await f.end();
  const g = await f.open(true);
  expect(await g.pending()).toEqual(packet);
  g.state.lost = false;
  g.state.revokeOnAck = true;
  await expect(g.flush(packet)).rejects.toThrow("forbidden");
  g.state.revoked = g.state.revokeOnAck = false;
  expect(await g.pending()).toEqual(packet);
  expect(await g.flush(packet)).toBe(1);
  expect(g.history).toEqual(["recorded", "duplicate", "duplicate"]);
  await expect(g.pending()).rejects.toThrow("unknown");
  expect(g.script.requests).toHaveLength(1);
});

test("the installed factory takes up one existing member and reports the original submission", async () => {
  const f = await fixture();
  await expect(f.work.start(f.grant.scope, f.start)).rejects.toThrow("forbidden");
  await expect(f.begin().then(() => { throw Error("lost"); })).rejects.toThrow("lost");
  expect(await f.app.recover(f.life, f.original)).toMatchObject({ state: "committed", op: f.start.op });
  const created = await f.begin();
  expect(created.pieces.items[0].state).toBe("queued");
  await f.completion.promise;
  expect((await f.view(created.assignment)).items[0].state).toBe("completed");
  expect(f.script.requests.length).toBe(1);
  expect(f.budget.used.calls).toBe(1);
  const text = JSON.stringify(f.script.requests[0].messages);
  for (const ref of f.start.basis.sources) {
    const content = KIT_SEED.files.find(file => file.level === "global" && ref.id === "@global/" + file.path);
    expect(text).toContain(content!.text.trim());
  }
  expect(await f.begin()).toEqual(created);
  expect(await f.seat.activeHelpers()).toHaveLength(0);
  expect(f.log).toEqual([]);
});

test("a held placed generation is taken up once after SQLite reopen, preserving its reporter and original receipt", async () => {
  const f = await fixture(true);
  f.flags.hold = true;
  const created = await f.begin();
  await Promise.all([f.dispatch.promise, f.observing.promise]);
  const first = await f.seat.liveGeneration(f.child, f.seat.own);
  const request = created.pieces.items[0].current!.submission;
  const original = await f.seat.harness.commit(tx => tx.submissionByRequest(f.child, request), f.seat.own);
  expect(original?.status).toBe("placed");
  expect(first?.inputs).toEqual([original!.id]);
  expect(await f.seat.find(agent.id, f.seat.own)).toBeUndefined();
  await expect(f.seat.loop(f.child, { fresh: false }, f.seat.own)).rejects.toThrow("work_claim");
  expect(f.script.requests).toHaveLength(0);
  await f.end();
  f.flags.hold = false;
  const g = await f.open(true);
  await g.completion.promise;
  const final = await g.view(created.assignment);
  expect(final.items[0].state).toBe("completed");
  const taken = g.observed.filter(p => p.input !== undefined);
  expect(taken).toHaveLength(1);
  expect(taken[0]).toMatchObject({ submission: request, input: original!.id, task: original!.notify!.taskId,
    checkpoint: original!.notify!.key, generationTask: first!.taskId });
  expect(g.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(g.script.requests).toHaveLength(1);
  const target = final.items[0].result!;
  const chunk = await g.app.run(await g.ticket("result", target), g.original, target,
    s => g.work.result(s, target, { from: 0, to: 5 }));
  expect(chunk.text).toBe("green");
  expect(await g.app.recover(g.life, g.original)).toMatchObject({ op: g.start.op, state: "committed" });
  expect(await g.begin()).toEqual(created);
  expect(await g.seat.activeHelpers()).toHaveLength(0);
  expect(g.log).toEqual([]);
});

test("the Team pause holds admission until a signed wake and a lost event acknowledgement repeats only publication", async () => {
  const f = await fixture();
  f.flags.paused = f.flags.lost = true;
  const { assignment } = await f.begin();
  await Promise.all([f.dispatch.promise, f.duplicate.promise]);
  const queued = (await f.view(assignment)).items[0];
  expect(queued.state).toBe("queued");
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  expect(f.script.requests).toHaveLength(0);
  f.flags.paused = false;
  const c = { assignment, op: "wake", piece: queued.id, expectedRev: queued.rev };
  const key = queued.current!.submission;
  const input = { c, key };
  await f.app.run(await f.ticket("admit", input), f.original, input,
    s => f.app.withService(s, "admit", ({ seat, service }) =>
      seat.harness.commit(tx => service.wake(tx, s, c, key), seat.own)));
  await f.completion.promise;
  expect(f.script.requests).toHaveLength(1);
  expect([...f.acks.values()]).toContainEqual(["recorded", "duplicate"]);
  expect(f.log).toEqual([]);
});

test("the signed sender steers the existing held input and its Team hears both on one take-up", async () => {
  const f = await fixture();
  f.flags.hold = true;
  const { assignment } = await f.begin();
  await f.observing.promise;
  const piece = (await f.view(assignment)).items[0];
  const command = { assignment, piece: piece.id, op: "change", expectedRev: piece.rev };
  const request = { command, args: [agent.id, f.delta, "urgent"] };
  const ticket = await f.ticket("steer", request);
  const send = () => f.app.run(ticket, f.original, request, s => f.work.steer(s, command, agent.id, f.delta, "urgent"));
  const response = await send();
  if (!response.ok) throw Error(response.cause);
  await f.delivery.promise;
  expect(await send()).toEqual(response);
  expect(f.script.requests).toHaveLength(0);
  f.flags.hold = false;
  f.released.resolve();
  await Promise.all([f.completion.promise, f.reported.promise]);
  expect((await f.seat.harness.commit(tx => messages.get(tx, response.message.id), f.seat.own))?.state).toBe("sent");
  expect(f.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(f.log).toEqual([]);
});

test("revoked custody interrupts a parked dispatch without a runner or lost acknowledgement", async () => {
  const f = await fixture();
  f.flags.paused = true;
  const { assignment } = await f.begin();
  await f.dispatch.promise;
  await f.custody.revoke();
  f.flags.paused = false;
  const interrupted = Promise.withResolvers<void>();
  const record = f.host.work!.record;
  f.host.work!.record = async (s, event) => {
    const ack = await record(s, event);
    if (event.kind === "interrupted") interrupted.resolve();
    return ack;
  };
  await f.app.recheck(f.life, f.original, assignment);
  await interrupted.promise;
  const state = await f.seat.harness.commit(tx => heads.get(tx, assignment), f.seat.own);
  expect(state?.slots[0].view.state).toBe("interrupted");
  expect(f.script.requests).toHaveLength(0);
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  await expect(f.view(assignment)).rejects.toThrow("forbidden");
  expect(await f.app.recover(f.life, f.original)).toMatchObject({ op: f.start.op, state: "committed" });
});

test("a local assignment submits the scoped file to the active runner", async () => {
  const hold = gate();
  const s = await stage({ durable: true, files: { "Ledger.md": "Use the north door." },
    answers: [{ pieces: [{ hold }, { text: "<reply>Ready.</reply>" }] }, { pieces: [{ text: "<reply>North.</reply>" }] }] });
  const req = request("assignment", { lead: "lead" });
  const done = s.turn(req);
  try {
    await s.model.received(1);
    const scope = localScope(s.env.id, req.scope);
    const { agent } = s.trace.of("call_started")[0]!;
    const file = await s.env.files.read(req.scope, "@global/Ledger.md");
    if (file.status !== "read") throw Error(file.status);
    const briefRef = { space: scope.path.space, id: file.path, kind: "file", rev: file.hash, digest: file.hash };
    const work = s.harness.work!;
    const result = await work.start(scope, { op: "send", origin: { root: scope.grant },
      basis: { scope: scope.path, sources: [briefRef], reads: [], contracts: [] },
      pieces: [{ ...defaults, slot: 0, target: agent!.id, briefRef, material: [], reportTo: scope.principal }] });
    if (!result.ok) throw Error(result.cause);
    expect(result.pieces.items[0]?.state).toBe("queued");
    let read = await work.read(scope, result.assignment);
    for (let i = 0; i < 100 && "items" in read && read.items[0]?.state === "queued"; i++) {
      await Bun.sleep(2);
      read = await work.read(scope, result.assignment);
    }
    expect(read).toMatchObject({ items: [{ state: "running" }] });
    const piece = result.pieces.items[0]!;
    const history = await work.details(scope, { section: "attempts", assignment: result.assignment,
      rev: result.rev, piece: piece.id, pieceRev: piece.rev }, {});
    const { submission, ...attempt } = history.items[0]!;
    const coverage = await s.harness.evidence!.coverage(scope, { work: attempt, recipient: agent!.id });
    expect(coverage.items.map(row => row.status)).toEqual(["offered", "admitted"]);
  } finally { hold.open(); await done; await s.close(); }
});

test("ordinary folder hosts keep their opener and closed work rejects the original grant", async () => {
  const dir = await mkdtemp(join(tmpdir(), "work-ordinary-"));
  try {
    const host = await createFolderHost({ dir, user });
    const harness = createHarness(host);
    const scope = localScope(host.id, root);
    expect((await harness.work!.list(scope, {})).items).toEqual([]);
    await expect(harness.work!.list({ ...scope, principal: "other" }, {})).rejects.toThrow("forbidden");
    await harness.close();
    await host.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
  const f = await fixture();
  await f.end();
  await expect(f.work.start(f.grant.scope, f.start)).rejects.toThrow("forbidden");
});

test("a denied operation cannot reserve a member, and a changed role during setup cannot make a request", async () => {
  const f = await fixture();
  f.flags.deny = true;
  await expect(f.begin()).rejects.toThrow("forbidden");
  expect(f.observed).toEqual([]);
  f.flags.deny = false;
  f.setup.duringMeans = () => { f.flags.wrong = true; };
  const created = await f.begin();
  await f.prepared.promise;
  const run = await f.seat.liveGeneration(f.child, f.seat.own);
  expect(run?.inputs).toHaveLength(1);
  expect(f.seat.isTaken(f.child)).toBe(false);
  expect(f.script.requests).toHaveLength(0);
  expect(f.budget.used.calls).toBe(0);
  expect(await f.begin()).toEqual(created);
});

test("aborting the placed generation reports one interruption without taking a second input", async () => {
  const f = await fixture();
  f.flags.hold = true;
  const created = await f.begin();
  await f.observing.promise;
  const run = await f.seat.liveGeneration(f.child, f.seat.own);
  await f.seat.harness.abortTask(run!.taskId, f.seat.own);
  await f.completion.promise;
  expect((await f.view(created.assignment)).items[0].state).toBe("interrupted");
  f.flags.hold = false;
  f.released.resolve();
  expect(await f.begin()).toEqual(created);
  expect(f.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(f.script.requests).toHaveLength(0);
  expect(await f.seat.activeHelpers()).toEqual([]);
});

test("an independent assignment port can bind a real lease and writer without folder callbacks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "work-port-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await layFolderSeed(KIT_SEED, dir);
  let controller!: FolderController;
  const host = await createFolderHost({
    dir, user, authority: {
      key: randomBytes(32), connect(c) { controller = c; }, limits: () => limits,
      registry: () => ({ rev: "r", actions: [], roles: [], predicates: [] }),
      async hold() { return { current: () => true, release() {} }; }, async inventory() { return; },
    }
  });
  const use = { kind: "work", action: "list", target: origin.root } as const;
  const ticket = await controller.enroll({ ...root, root: root.session, principal: agent.parent,
    space: "room", grant: "list", generation: "g1", revision: "r1", expires: Date.now() + 90000,
    checkpoint: "read", origin, files: [], workflows: [], access: use });
  let reads = 0;
  let writers = 0;
  host.work!.assignments = { ...host.work!.assignments! };
  expect(() => createHarness(host)).toThrow("forbidden");
  host.work!.assignments = {
    request: () => use,
    async writer(owner, file) {
      expect(owner).toEqual(root);
      expect(Object.hasOwn(owner, "chat")).toBe(true);
      expect(file).toBe(await host.durable!.file({ user, session: root.session }));
      const lease = await host.authority!.acquire();
      if (!lease) return;
      try {
        writers++;
        return { store: lease.store, retryMs: lease.limits.retryMs };
      } finally { lease.release(); }
    },
    async invocation(scope, action, input, writing) {
      if (writing || action !== "list" || scope.principal !== agent.parent ||
          !Array.isArray(input) || input[0] !== action || "executor" in scope) return;
      reads++;
      return { node: agent.parent };
    },
    async producer() { throw Error(); }, async edge() { throw Error(); },
    async member() { throw Error(); }, async material() { throw Error(); },
  };
  const harness = createHarness(host);
  try {
    await expect(harness.work!.list(ticket.scope, {})).rejects.toThrow("forbidden");
    expect(writers).toBe(0);
    const page = await ticket.run(s => harness.work!.list(s, {}));
    expect(page.unavailable).toBe("unknown");
    expect(reads).toBeGreaterThan(0);
    expect(writers).toBe(1);
    host.work!.assignments = undefined;
    await expect(ticket.run(s => harness.work!.list(s, {}))).rejects.toThrow("forbidden");
  } finally { await harness.close(); await host.close(); }
});

test("incomplete material cannot be charged, admitted or silently replaced", async () => {
  const f = await fixture();
  const port = f.host.work!.assignments!;
  const material = port.material.bind(port);
  port.material = async (...args) => (await material(...args))?.slice(0, 1);
  const response = await f.begin();
  expect(response.pieces.items[0].state).toBe("refused");
  expect((await f.view(response.assignment)).items[0].state).toBe("refused");
  expect(await f.begin()).toEqual(response);
  expect(f.budget.used.calls).toBe(0);
  expect(f.observed.some(p => p.action === "admit")).toBe(false);
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
});

test("a join reads the actual saved member queue before creating its Pi tasks", async () => {
  const f = await fixture();
  f.flags.hold = true;
  const { assignment } = await f.begin();
  await f.observing.promise;
  const state = await f.view(assignment);
  const command = { assignment, op: "join", expectedRev: state.rev };
  const selector = { kind: "all" as const };
  const request = { command, args: selector };
  const joined = await f.app.run(await f.ticket("join", request), f.original, request,
    s => f.work.join(s, command, selector));
  if (!joined.ok) throw Error(joined.cause);
  expect(joined.join.state).toBe("waiting");
  expect(f.script.requests).toHaveLength(0);
});

test("two signed owners transfer a held member without replacing its submission or reporter", async () => {
  const f = await fixture(false, defaults, { kind: "all" }, true);
  f.flags.hold = true;
  const { assignment } = await f.begin();
  await f.observing.promise;
  const watch = { recipient: agent.parent, mode: "passive" as const, changes: ["completed" as const] };
  const command = { assignment, op: "observe", expectedRev: (await f.view(assignment)).rev };
  const request = { command, args: watch };
  const followed = await f.app.run(await f.ticket("subscribe", request), f.original, request,
    s => f.work.subscribe(s, command, watch));
  if (!followed.ok) throw Error(followed.cause);
  const from = await f.seat.harness.commit(tx => heads.get(tx, assignment), f.seat.own);
  expect(from?.follows).toHaveLength(1);
  expect(from?.joins).toHaveLength(1);
  const offer = await f.offer(assignment);
  await expect(offer.send().then(() => { throw Error("lost"); })).rejects.toThrow("lost");
  const receipt = await offer.send();
  if (!receipt.ok) throw Error(receipt.cause);
  expect(await offer.send()).toEqual(receipt);
  const to = await f.seat.harness.commit(tx => heads.get(tx, assignment), f.seat.own);
  expect(to?.follows).toHaveLength(0);
  expect(to?.joins).toHaveLength(0);
  expect(to?.slots[0].placement?.owed).toBe(true);
  expect(to?.slots[0].owner.principal).toBe(offer.to);
  expect(to?.slots[0].placement).toEqual(from?.slots[0].placement);
  expect(to?.slots[0].limits).toEqual(from?.slots[0].limits);
  expect(to?.slots[0].input.reportTo).toBe(offer.to);
  expect((await f.view(assignment, f.nextTicket)).items[0].current).toEqual(offer.piece.current);
  await expect(f.view(assignment)).rejects.toThrow();
  await f.grant.revoke();
  await f.end();
  f.flags.hold = false;
  const g = await f.open(true, { grant: f.grant, assignment });
  await g.completion.promise;
  expect(await g.app.recover(g.life, g.original, offer.limits.acceptance)).toMatchObject({ op: "pass", state: "committed" });
  await expect(g.app.recover(g.life, g.original, { ...offer.limits.acceptance, rev: "other" })).rejects.toThrow();
  const piece = (await g.view(assignment, g.nextTicket)).items[0];
  expect(piece.state).toBe("completed");
  expect(g.observed.filter(p => p.input)).toHaveLength(1);
  expect(g.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(g.script.requests).toHaveLength(1);
  expect(g.budget.used.calls).toBe(1);
  const target = piece.result!;
  const result = await g.app.run(await g.nextTicket("result", target), g.original, target,
    scope => g.work.result(scope, target, { from: 0, to: 5 }));
  expect(result.text).toBe("green");
  expect(await g.seat.activeHelpers()).toEqual([]);
  expect(g.log).toEqual([]);
});

for (const lifetime of ["standing", "job"] as const) {
  test("a saved " + lifetime + " member reattaches to the same run on restart", async () => {
    const f = await fixture(true, { ...defaults, lifetime });
    f.flags.hold = true;
    const { assignment } = await f.begin();
    await f.observing.promise;
    const run = await f.seat.liveGeneration(f.child, f.seat.own);
    await f.end();
    f.flags.hold = false;
    const g = await f.open(true);
    await g.completion.promise;
    const piece = (await g.view(assignment)).items[0];
    expect(piece.state).toBe("completed");
    expect(piece.result?.work.run).toBe("run-1");
    expect(piece.result?.work.job).toBe(lifetime === "job" ? "run-1" : undefined);
    expect(g.observed.filter(p => p.generationTask === run!.taskId)).toHaveLength(1);
    expect(g.observed.filter(p => p.action === "settle")).toHaveLength(1);
    expect(g.script.requests).toHaveLength(1);
    expect(g.budget.used.calls).toBe(1);
    expect(await g.seat.activeHelpers()).toEqual([]);
    expect(g.log).toEqual([]);
  });
}

test("the consenting owner is checked again when a paused dispatch changes hands", async () => {
  const f = await fixture(true);
  f.flags.paused = true;
  const { assignment } = await f.begin();
  await f.dispatch.promise;
  const offer = await f.offer(assignment);
  f.flags.paused = false;
  const receipt = await offer.send();
  if (!receipt.ok) throw Error(receipt.cause);
  await f.completion.promise;
  const piece = (await f.view(assignment, f.nextTicket)).items[0];
  expect(piece.current).toEqual(offer.piece.current);
  expect(piece.state).toBe("completed");
  expect(f.script.requests).toHaveLength(1);
  expect(f.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(f.log).toEqual([]);
});

test("a revoked acceptance cannot move the member or confer reader access", async () => {
  const f = await fixture();
  f.flags.paused = true;
  const { assignment } = await f.begin();
  await f.dispatch.promise;
  const offer = await f.offer(assignment);
  await offer.accepted.revoke();
  await expect(offer.send()).rejects.toThrow();
  expect((await f.view(assignment)).items[0]).toEqual(offer.piece);
  await expect(f.view(assignment, f.nextTicket)).rejects.toThrow();
  expect(f.script.requests).toHaveLength(0);
});

test("an accepted offer cannot resurrect an exact submission cancelled before its commit", async () => {
  const f = await fixture();
  f.flags.paused = true;
  const { assignment } = await f.begin();
  await f.dispatch.promise;
  const offer = await f.offer(assignment);
  const command = { ...offer.command, ...offer.piece.current!, target: "submission" as const, op: "stop" };
  const input = { command, args: null };
  const cancelled = await f.app.run(await f.ticket("cancel", input), f.original, input, s => f.work.cancel(s, command));
  if (!cancelled.ok) throw Error(cancelled.cause);
  expect(await offer.send()).toMatchObject({ ok: false, cause: "conflict" });
  expect((await f.view(assignment)).items[0].state).toBe("cancelled");
  await expect(f.view(assignment, f.nextTicket)).rejects.toThrow();
  expect(f.script.requests).toHaveLength(0);
  expect(await f.seat.activeHelpers()).toEqual([]);
});

test("incomplete material after reconstruction leaves the original input unclaimed", async () => {
  const f = await fixture();
  f.setup.duringMeans = () => { f.host.work!.assignments!.material = async () => undefined; };
  await f.begin();
  await f.prepared.promise;
  expect(f.seat.isTaken(f.child)).toBe(false);
  expect(f.script.requests).toHaveLength(0);
  expect(f.budget.used.calls).toBe(0);
});

for (const cap of [{ cost: 1 }, { askAt: 1 }]) {
  test("a saved member cannot bypass an unsupported " + Object.keys(cap)[0] + " ceiling", async () => {
    const f = await fixture(false, { ...defaults, budgetLimit: { ...defaults.budgetLimit, ...cap } });
    const response = await f.begin();
    expect(response.pieces.items[0].state).toBe("refused");
    expect(f.budget.used.calls).toBe(0);
    expect(f.script.requests).toHaveLength(0);
    expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  });
}

test("an initial join follows the actual member through Pi placement", async () => {
  const f = await fixture(true, defaults, { kind: "one", slots: [1] });
  f.flags.hold = true;
  const response = await f.begin();
  expect(response.join?.state).toBe("waiting");
  await f.dispatch.promise;
  const live = await f.view(response.assignment);
  expect(live.items[0].state).toBe("running");
  expect(f.log).toEqual([]);
});

test("a different saved launch cannot use the same actor and conversation to take a placed input", async () => {
  const f = await fixture(true);
  f.flags.hold = true;
  await f.begin();
  await f.observing.promise;
  await f.seat.saveMember(f.parent, agent.id, { ref: agent, parent: { agent: agent.parent, run: "run-1", call: "other" },
    session: "child-session", conversation: f.child, level: 1, kept: true, over: false, messages: 0, operation: "sub", task: "" });
  await f.end();
  f.flags.hold = false;
  const g = await f.open(true);
  await g.prepared.promise;
  expect(g.script.requests).toHaveLength(0);
  expect(g.budget.used.calls).toBe(0);
  expect(g.seat.isTaken(f.child)).toBe(false);
  expect((await g.seat.liveGeneration(g.child, g.seat.own))?.inputs).toHaveLength(1);
});

test("a replaced producer role cannot publish the previous generation's answer", async () => {
  const f = await fixture();
  f.flags.staleReporter = true;
  const { assignment } = await f.begin();
  await f.completion.promise;
  const piece = (await f.view(assignment)).items[0];
  expect(piece.state).toBe("interrupted");
  expect(piece.result).toBeUndefined();
  expect(f.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(f.script.requests).toHaveLength(1);
});

test("loss of the receiving grant inside the writer leaves the old owner and receipt untouched", async () => {
  const f = await fixture(true);
  f.flags.paused = true;
  const { assignment } = await f.begin();
  await f.dispatch.promise;
  const offer = await f.offer(assignment);
  const port = f.host.work!.assignments!;
  const read = port.member.bind(port);
  let seen = 0;
  port.member = async (id, by) => {
    const result = await read(id, by);
    if (!by && id === offer.to && ++seen === 2) await offer.accepted.revoke();
    return result;
  };
  await expect(offer.send()).rejects.toThrow();
  expect(seen).toBe(2);
  await expect(f.app.recover(f.life, f.original, offer.limits.acceptance)).rejects.toThrow();
  expect((await f.view(assignment)).items[0]).toEqual(offer.piece);
  expect(f.script.requests).toHaveLength(0);
});

test("only the new owner can steer the same placed input after handoff", async () => {
  const f = await fixture();
  f.flags.hold = true;
  const { assignment } = await f.begin();
  await f.observing.promise;
  const offer = await f.offer(assignment);
  const handoff = await offer.send();
  if (!handoff.ok) throw Error(handoff.cause);
  const piece = (await f.view(assignment, f.nextTicket)).items[0];
  const command = { assignment, piece: piece.id, op: "steer", expectedRev: piece.rev };
  const request = { command, args: [agent.id, f.delta, "urgent"] };
  const steer = (ticket: FolderGrant) => f.app.run(ticket, f.original, request,
    s => f.work.steer(s, command, agent.id, f.delta, "urgent"));
  expect((await steer(await f.ticket("steer", request))).ok).toBe(false);
  const ticket = await f.nextTicket("steer", request);
  const sent = await steer(ticket);
  if (!sent.ok) throw Error(sent.cause);
  await f.delivery.promise;
  expect(await steer(ticket)).toEqual(sent);
  f.flags.hold = false;
  f.released.resolve();
  await Promise.all([f.completion.promise, f.reported.promise]);
  const message = await f.seat.harness.commit(tx => messages.get(tx, sent.message.id), f.seat.own);
  expect(message).toMatchObject({ state: "sent", from: offer.to });
  expect(f.observed.filter(p => p.action === "settle")).toHaveLength(1);
  expect(f.script.requests).toHaveLength(1);
  expect(f.log).toEqual([]);
});
