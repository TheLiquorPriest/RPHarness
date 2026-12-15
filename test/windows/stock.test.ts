// Real folder admission, Pi documents, evidence dispatch and window destinations.
import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthorityUse, ToolAdmission, TrustedChatScope } from "../../src/contract";
import { Seats } from "../../src/durable/seats";
import { createArtifactService } from "../../src/artifacts/service";
import { definitionRef } from "../../src/artifacts/declarations";
import { Context, heads, revisions, type Authority, type Options } from "../../src/artifacts/store";
import { createEvidence } from "../../src/evidence/service";
import { key } from "../../src/evidence/storage";
import { withAuthority, type Binding } from "../../src/harness/authority";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { stockWindows, windowUse, type WindowProducer } from "../../src/harness/stock-windows";
import { createFolderHost, type FolderController, type FolderEnrollment } from "../../src/hosts/folder";
import { KIT_SEED } from "../../src/testing/kit/seed";
import type { Entry } from "../../src/windows/authority";
import { windowUnit, type WindowPlan } from "../../src/windows/checkpoint";
import { openWindows } from "../../src/windows/open";
import { hash, same, type Seat } from "../../src/windows/storage";
import { layFolderSeed } from "../hosts/folder-kit";
import { FakeClock, TraceRecorder } from "../loop/support";
import { RunTrace } from "../../src/loop";
import { lineOf } from "./support";

for (const disk of [false, true]) test("stock windows retain the Pi decision through reply loss on " + (disk ? "SQLite" : "memory"), async () => {
  const dir = await mkdtemp(join(tmpdir(), "window-"));
  const { user, chat, session } = KIT_SEED.scope;
  const where = { user, chat, session };
  const limits = { rows: 8, bytes: 32768, scan: 160, preview: 128, chunk: 8, nodes: 1000, depth: 30, documentBytes: 65536,
    pieces: 8, observers: 4, graph: 20, inputBytes: 4096, minCheckMs: 10, maxCheckMs: 500, retryMs: 500 };
  let controller!: FolderController;
  await layFolderSeed(KIT_SEED, dir);
  const host = await createFolderHost({ user, dir, durable: true, clock: new FakeClock(),
    authority: { key: randomBytes(32), connect(c) { controller = c; }, limits: () => limits,
      registry: () => ({ rev: "one", actions: ["save"], roles: ["maker"], predicates: [] }),
      async hold() { return { current: () => true, release() {} }; }, async receipt() {},
      async inventory() { return { current: () => true, release() {} }; } } });
  const settings = DEFAULT_SETTINGS.durable;
  function open() {
    const seats = new Seats(disk ? host.durable : undefined, host.log, settings);
    seats.settingsOf = async () => settings;
    return seats;
  }
  let seats = open();
  const destination = join(dir, "publication");
  await layFolderSeed(KIT_SEED, destination);
  const projection = await createFolderHost({ user, dir: destination });
  let writes = 0;
  try {
    const by = { id: "worker", definition: "kit-keeper", key: "gm" };
    const work = { assignment: "one", attempt: "first", run: "run" };
    const name = "campfire";
    const target = { space: "bay", id: "checkpoint", rev: "one", kind: "invocation", digest: "one" };
    const record = { kind: "evidence", action: "record", target } as const;
    const input: FolderEnrollment = { ...where, root: session, space: target.space, principal: "keeper", generation: "first",
      grant: "writer", revision: "one", expires: Number.MAX_SAFE_INTEGER, checkpoint: target.id, origin: work,
      files: [], workflows: [], run: work.run, agent: by, rights: [{ right: "start", state: "yes" }], access: record };
    const grant = await controller.enroll(input);
    const s = grant.scope as TrustedChatScope;
    const use = windowUse(s, "read", name);
    const view = await controller.enroll({ ...input, grant: "reader", access: use });
    const entry: Entry = { target: { id: "room", name, membership: "one", access: "one", state: "active", life: "scene" },
      members: [{ who: "@gm", as: "owner" }, { who: "@guest", as: "writer" }],
      aliases: ["old"], children: [], rights: ["read", "create", "revise", "say"] };
    let live: Seat | undefined;
    const schema = { version: 1, storage: "window" as const, parts: [{ key: "row", type: "text" as const, repeat: "rNN", min: 1 }] };
    const definition = definitionRef(target, "ledger", schema);
    const contract: Entry = { ...entry, target: { ...entry.target, name: "ledger", id: "sheet", artifact: "table" },
      aliases: [], rights: ["read", "create", "revise", "lock"], definition: { ref: definition, schema } };
    const options: Options = { port: host.contracts!, releaseAction: "save", limits: () => limits,
      now: () => host.clock.now(), cursorKey: randomBytes(32),
      async hold() { throw new Error("unexpected"); }, async withAuthority() { throw new Error("unexpected"); } };
    const artifactService = createArtifactService(options);
    const maker = { space: target.space, id: "table", kind: "role", part: "maker", rev: s.grant.rev,
      digest: hash([s.path, "table", s.principal, "maker", s.grant.rev]) };
    let witness = false;
    function artifact(binding: Binding) {
      const auth: Authority = {
        windows: stock.hooks.windows(binding, () => binding.hold(seats, settings)),
        workflows: () => [], workflow: () => undefined, lookup: () => undefined, predicate: () => undefined,
        definition: ref => same(ref, definition) ? schema : undefined,
        right: (id, who) => id === "table" && who === s.principal && binding.current(),
        role: (id, who, role) => id === maker.id && who === s.principal && role === maker.part ? maker : undefined,
        principal: who => who === s.principal, scope: () => false,
        visible: ref => ref.space === target.space && binding.current(), workPath: () => s.path,
        basis: b => same(b, grant.basis) ? "current" : "stale", work: () => false,
        absent: () => "verified", review: () => false, appliesTo: () => false, predicateValue: () => undefined,
        checkpoint: () => undefined, held: () => false, confirmed: async () => false,
      };
      return { auth, inTransaction: artifactService.inTransaction };
    }
    let plan: WindowPlan;
    let revision = "";
    let sent = 0;
    let reads = true;
    let release = false;
    let rollback = false;
    let lose = false;
    const active = async <T>(fn: (binding: Binding, seat: Seat, service: ReturnType<typeof createEvidence>) => Promise<T>) =>
      grant.run(scope => withAuthority(host, scope, record, async binding => {
        const held = await binding.hold(seats, settings);
        live = held.seat;
        const service = createEvidence({ store: () => grant.store, port: host.evidence!,
          hold: () => binding.hold(seats, settings), limits: () => limits, cursorKey: binding.lease.cursorKey,
          allows: sc => same(sc, s) && binding.current(), current: sc => same(sc, s) && binding.current(),
          confirms: (_, proof) => "intent" in proof && proof.intent.target === plan.id && binding.current(),
          lineage: () => [], now: () => host.clock.now() });
        try { return await fn(binding, held.seat, service); }
        finally { live = undefined; held.release(); }
      }));
    let next = 0;
    async function dispatch(action: WindowPlan["action"], mutation?: WindowPlan["artifact"]) {
      const op = "save-" + ++next;
      if (mutation) mutation.input.op = op;
      plan = { index: 0, actionId: "save", action, sources: [], expected: revision || null,
        id: mutation ? contract.target.id : entry.target.id, artifact: mutation };
      const unit = windowUnit(s, op, plan);
      return active(async (_, seat, service) => {
        const conversation = await seat.conversation("window", seat.own);
        const invocation = key(s, conversation, next);
        const fact = { task: next, conversation, identity: key(invocation), call: op, tool: action.kind, argsDigest: key(action) };
        const destination = { target: unit.target, action: unit.action };
        const intent = { op, index: 0, actor: s.principal, origin: work, basis: grant.basis, target: unit.target.id,
          kind: unit.kind, argsDigest: key(fact.identity, fact.argsDigest, unit.resolved, destination, key([])) };
        const admission: ToolAdmission = { scope: s, work, invocation, op, approvals: [], basis: grant.basis, intents: [intent], fences: [] };
        return seat.harness.commit(async tx => {
          const w = service.transaction(s, tx);
          await w.invocation({ admission, phase: "reserved", started: 0, fact, targets: [destination] });
          return w.dispatch(op);
        }, seat.own);
      });
    }

    const producer: WindowProducer = {
      projection: binding => ({
        places: sc => projection.files.places(sc),
        readBytes: (...args) => projection.files.readBytes(...args),
        write: (...args) => {
          if (!binding.current()) throw new Error("forbidden");
          writes++;
          return projection.files.write(...args);
        },
      }),
      scope: () => s, detail: () => view.scope, line: () => lineOf(() => []),
      facts: binding => ({ scope: binding.lease.scope, store: grant.store, entries: [entry, contract], seat: () => live,
        current: binding.current, writable: () => !release, field: () => true, visible: () => true,
        witness: () => ({ role: maker, membership: witness ? "owner" : "other", sources: [[], []] }) }),
      enter: (_, requested, fn) => {
        if (!reads || !same(use, requested)) throw new Error("forbidden");
        return view.run(fn);
      },
      unit: (admission, _, fn) => active(async (binding, seat, service) => {
        const answer = await fn({ binding, seat, service, plan, invocation: admission.invocation, checkpoint: input.checkpoint,
          artifact: plan.artifact ? artifact(binding) : undefined,
          outputDigest: plan.action.kind === "into" ? hash(plan.action.text) : undefined,
          async settle(_, cmd, cut) {
            if (rollback) return false;
            revision = cut.ref.rev;
            if (cmd.action.kind === "say") sent++;
            return true;
          } });
        if (lose) throw new Error("lost");
        return answer;
      }),
      role: () => "owner", reply() { throw new Error("unused"); }, async settled() {},
      async tell() { sent++; return true; },
    };
    let stock = stockWindows(host, seats, producer);
    const windows = () => openWindows({ scope: where, files: host.files, places: () => host.files.places(where),
      line: producer.line(where), log: host.log, trace: new RunTrace(new TraceRecorder(), where, work.run, new FakeClock()), track() {},
      inProcess: stock.process, matched: true });
    const made = { life: "scene", members: [entry.members[1]!] } as const;
    const create = { ...made, members: [...made.members] };
    const make = await dispatch({ kind: "make", name, by, made: create });
    expect(await windows().make(by, name, create)).toMatchObject({ refused: "not_writer" });
    expect(await windows().forCall!(make).make(by, name, create)).toHaveProperty("ok");
    const speech = await dispatch({ kind: "say", name, by, text: "one" });
    const say = (a = speech, text = "one") => windows().forCall!(a).say(by, name, text);
    expect(await say({ ...speech, invocation: "other" })).not.toHaveProperty("receipt");
    expect(await say(speech, "two")).not.toHaveProperty("receipt");
    rollback = true;
    expect(await say()).not.toHaveProperty("receipt");
    rollback = false;
    expect((await stock.read(where, name))?.conversation).toHaveLength(0);
    const first = await say();
    expect(first).toMatchObject({ hear: ["guest"], line: "l1", receipt: { state: "committed" } });
    expect(await windows().forCall!(speech).delivery!(name, first.receipt!, by)).toBe(true);
    expect(await windows().read({ ...by, id: "other" }, name)).toMatchObject({ refused: "not_member" });
    const original = await active((_, seat, service) => seat.harness.commit(tx =>
      service.transaction(s, tx).recoveryReceipt(speech.intents[0]!), seat.own));
    expect(first.receipt).toEqual(original);
    if (disk) {
      stock.close();
      await seats.close();
      seats = open();
      stock = stockWindows(host, seats, producer);
    }
    expect(await say()).toEqual({ refused: "unavailable", window: name, receipt: original, replay: true });
    expect(sent).toBe(1);
    entry.members[1]!.as = "reader";
    expect(await stock.read(where, name)).toBeUndefined();
    expect(await say()).not.toHaveProperty("receipt");
    entry.members[1]!.as = "writer";
    const into = await dispatch({ kind: "into", by, name, life: "scene", part: "row", text: "two" });
    const write = () => windows().forCall!(into).into!(by, name, "row", "two", "scene");
    release = true;
    expect(await write()).not.toHaveProperty("receipt");
    release = false;
    expect(await windows().forCall!(into).into!(by, "old", "row", "two", "scene")).not.toHaveProperty("receipt");
    reads = false;
    const committed = await write();
    expect(committed).toMatchObject({ refused: "unavailable", receipt: { state: "committed" } });
    expect((await write()).receipt).toEqual(committed.receipt);
    reads = true;
    const lost = await dispatch({ kind: "say", name, by, text: "two" });
    lose = true;
    const lostResult = await say(lost, "two");
    expect(lostResult.replay).toBe(false);
    expect(lostResult).toMatchObject({ refused: "unavailable", receipt: { state: "committed" } });
    lose = false;
    expect((await say(lost, "two")).receipt).toEqual(lostResult.receipt);
    expect(sent).toBe(2);
    expect((await stock.read(where, name))?.parts[0]?.versions).toHaveLength(1);
    const control = { op: "press", expectedRev: revision, epoch: s.path.epoch, attempt: work.attempt, run: work.run };
    const command = { kind: "tell", to: name, text: "owner" } as const;
    const press: AuthorityUse = { kind: "command", action: "tell", op: control.op, target: { ...target, id: name, rev: revision } };
    const owner = await controller.enroll({ ...input, agent: undefined, rights: undefined, grant: "owner", access: press });
    await owner.press(command, control, candidate => withAuthority(host, candidate.scope, press, async binding => {
      const held = await binding.hold(seats, settings);
      live = held.seat;
      try {
        expect(await binding.authorize(candidate, "admission")).toBe(true);
        const head = { target: name, rev: revision, generation: s.generation, epoch: control.epoch, run: work.run, attempt: work.attempt, members: [] };
        const tell = stock.tell(binding, live);
        const apply = (text: string) => held.seat.harness.commit(tx => tell({ candidate, head, tx, current: binding.current,
          command: { ...command, text } }), held.seat.own);
        expect(await apply("forged")).toMatchObject({ state: "refused" });
        expect(await apply(command.text)).toEqual({ state: "effective", value: "window" });
        expect(await apply(command.text)).toEqual({ state: "effective", value: "window" });
      } finally { live = undefined; held.release(); }
    }));
    expect(sent).toBe(3);
    expect((await stock.read(where, name))?.conversation.map(v => v.text)).toEqual(["one", "two", "owner"]);
    revision = "";
    const parts = [{ key: "r02", value: "two", sources: [] }, { key: "r01", value: "one", sources: [] }];
    const ledger = { ...create, parts: parts.map(p => ({ name: p.key, text: p.value })) };
    const admission = await dispatch({ kind: "make", by, name: "ledger", made: ledger }, { kind: "create",
      input: { artifact: "table", definition, expectedRev: null, op: "", basis: grant.basis, parts } });
    const createLedger = () => windows().forCall!(admission).make(by, "ledger", ledger);
    rollback = true;
    expect(await createLedger()).not.toHaveProperty("receipt");
    rollback = false;
    expect(await createLedger()).toMatchObject({ receipt: { state: "committed" }, refused: "unavailable" });
    const pageUse = windowUse(s, "page", "ledger", revision, "parts", {});
    const page = await controller.enroll({ ...input, grant: "ledger-page", access: pageUse });
    producer.enter = (_, __, fn) => page.run(fn);
    const readParts = (rev: string) => stock.page(page.scope as TrustedChatScope, "ledger", rev, "parts", {});
    expect((await readParts("wrong")).unavailable).toBe("forbidden");
    const body = await readParts(revision);
    expect(body.items.map(row => row.section === "parts" && row.name)).toEqual(["r01", "r02"]);
    const draft = await active(async (binding, seat) => {
      const context = new Context(options, s, artifact(binding).auth, limits, seat);
      const head = await context.get(heads, maker.id);
      return (await context.get(revisions, maker.id, head!.rev))!.revision;
    });
    const lock = await dispatch({ kind: "lock", name: "ledger", by }, { kind: "lock",
      input: { artifact: maker.id, definition, role: maker.part, expectedRev: draft.rev, op: "", basis: grant.basis, parts: draft.parts } });
    const seal = () => windows().forCall!(lock).lock(by, "ledger");
    expect(await seal()).not.toHaveProperty("receipt");
    witness = true;
    expect(await seal()).toMatchObject({ receipt: { state: "committed" }, refused: "unavailable" });
    const publication = await controller.enroll({ ...input, grant: "materialize",
      access: windowUse(s, "project", "ledger", revision) });
    contract.rights.push("project");
    producer.enter = (_, __, fn) => publication.run(fn);
    const project = (id: string) => stock.project(publication.scope as TrustedChatScope, "ledger", id);
    await expect(project("wrong")).rejects.toThrow();
    await project(revision);
    const count = writes;
    expect(count).toBeGreaterThan(0);
    await project(revision);
    expect(writes).toBe(count);
    const row = body.items[0]!;
    if (row.section !== "parts") throw new Error("parts");
    const rangeUse = { kind: "evidence", action: "range", target: row.detail } as const;
    const range = await controller.enroll({ ...input, grant: "ledger-range", access: rangeUse });
    producer.enter = (_, __, fn) => range.run(fn);
    expect((await stock.range(range.scope, row.detail, "text", { from: 0, to: 3 })).text).toBe("one");
    expect((await stock.range(range.scope, { ...row.detail, rev: "forged" }, "text", { from: 0, to: 3 })).unavailable).toBe("forbidden");
    artifactService.commits.close();
    producer.enter = (_, __, fn) => view.run(fn);
    await view.revoke();
    expect(await stock.read(where, name)).toBeUndefined();
    stock.close();
  } finally {
    await seats.close();
    await projection.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
