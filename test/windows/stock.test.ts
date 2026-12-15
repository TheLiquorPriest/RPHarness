// Real folder admission, Pi documents, evidence dispatch and window destinations.
import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { ArtifactsApi, AuthorityUse, ContractFences, ContractsApi, Definition, EffectIntent, Ref,
  ToolAdmission, TrustedChatScope } from "../../src/contract";
import { artifactTarget } from "../../src/harness/authority-artifacts";
import { stockArtifacts } from "../../src/harness/stock-artifacts";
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
import { hash, heads as windowHeads, same, type Head, type Seat } from "../../src/windows/storage";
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

// Exercise the private producer seam with a real signed folder lease and one
// chatless Pi root. Only the directory, destination and sink are fixture facts.
const placement = defineDocFamily<{ writes: number; text?: string }, null>({ kind: "fixture.beats", version: 1,
  scope: "session", family: true, initial: () => ({ writes: 0 }), checkpointWhen: () => true });

for (const disk of [false, true]) test("conditional window release and recovery on " + (disk ? "SQLite" : "memory"), async () => {
  const dir = await mkdtemp(join(tmpdir(), "beats-"));
  const { user, session } = KIT_SEED.scope;
  const secret = randomBytes(32);
  const origin = { assignment: "catalog", attempt: "first", run: "run" };
  const action = "reply.release";
  const spec: FolderEnrollment = {
    user, chat: undefined, session, root: "root", space: "pool", principal: "writer", generation: "g1",
    grant: "initial", revision: "r1", expires: 500, checkpoint: "initial", origin, run: origin.run,
    files: ["@global/TURN.md"], workflows: ["roster"],
    access: { kind: "summary", target: { space: "pool", id: "result", rev: "1", kind: "item", digest: hash("result") } },
  };
  const definition: Definition = { version: 3, storage: "window",
    parts: [{ key: "beat", repeat: "bNN", type: "record", fields: { label: "text" }, min: 1 }] };
  const header = { version: 1, definitions: { group: definition }, uses: [{
    id: "chosen", definition: "group@3", window: "outline", role: "editor", require: "locked", fresh: "pinned",
    scope: "work", when: { field: "beatCount", op: "gt", value: 1 }, before: [action],
  }] };
  const settings = DEFAULT_SETTINGS.durable;
  let controller!: FolderController;
  let peer!: ContractFences;
  let held = true;
  let readable = true;
  let releases = 0;
  // The folder produces local operations. For the opposite direction, associate
  // a participant request with an independently enrolled signed grant.
  const participants = new Map<string, AuthorityUse>();
  const aborts = new Map<string, { state: "aborted"; cause: string; fence: string }>();
  let sent = 0;
  let pinned: Ref | undefined;
  const unused = (): never => { throw new Error("unused"); };
  async function open() {
    const host = await createFolderHost({ user, dir, durable: true,
      clock: { now: () => 1, setTimeout: () => undefined, clearTimeout() {} },
      authority: { key: secret, connect(c) { controller = c; },
        registry: () => ({ rev: "one", actions: [action], roles: ["editor"], predicates: ["beatCount"] }),
        limits: () => ({ rows: 8, bytes: 32768, scan: 160, preview: 128, chunk: 8, nodes: 1000, depth: 30,
          documentBytes: 65536, pieces: 8, observers: 4, graph: 20, inputBytes: 4096,
          minCheckMs: 10, maxCheckMs: 500, retryMs: 500 }),
        async hold() { return { current: () => held, release() {} }; },
        async inventory() { return { current: () => held, release() {} }; } } });
    const seats = new Seats(disk ? host.durable : undefined, host.log, settings);
    seats.settingsOf = async () => settings;
    const root = await seats.hold({ user, session: spec.root }, settings);
    const windows = stockWindows(host, seats, {
      scope: unused, enter: unused, unit: unused, detail: unused, projection: unused, role: unused, reply: unused,
      line: () => lineOf(() => []), async settled() {}, tell: unused,
      facts(binding) {
        const { scope, store, use, basis } = binding.lease;
        const recover = use.kind === "recover";
        const target = { id: "sheet", artifact: "group", name: "outline", life: "scene" as const,
          state: "active" as const, membership: "one", access: "one" };
        return { scope, store, current: binding.current, seat: () => root.seat,
          entries: [{ target, aliases: [], children: [],
            rights: recover ? ["release"] : ["read", "create", "revise", "lock", "pin", "release"],
            members: recover ? [] : [{ who: "writer", as: "owner" }],
            definition: { ref: definitionRef(basis.contracts[0], "group", definition), schema: definition } }],
          visible: () => !recover && readable, field: () => !recover && readable, writable: () => !recover,
          witness: () => ({ role: { space: spec.space, kind: "role", id: "group", part: "editor", rev: spec.revision,
            digest: hash([scope.path, "group", spec.principal, "editor", spec.revision]) },
            membership: "owner", sources: [basis.sources, basis.sources] }),
          pin(t, ref, fence, acquire) {
            if (recover && !acquire) releases++;
            return same(t, target) && same(ref, pinned) && !!fence && (!acquire || !recover);
          } };
      },
    });
    const acquire = host.authority!.acquire;
    host.authority!.acquire = async () => {
      const lease = await acquire();
      const use = lease && participants.get(lease.scope.grant.digest);
      return lease && use ? { ...lease, use } : lease;
    };
    const decision = host.contracts!.decision;
    host.contracts!.decision = (s, op, index) => {
      const d = aborts.get(hash([s, op, index]));
      return d ? Promise.resolve(d) : decision(s, op, index);
    };
    const connect = host.contracts!.connect;
    host.contracts!.connect = handle => { peer = handle; connect(handle); };
    const stock = stockArtifacts(host, seats, { windows: windows.hooks.windows,
      async confirmed(binding, i, receipt, tx) {
        const draft = await tx.doc(placement, i.op, null);
        const [part] = receipt.resultRefs;
        return binding.current() && draft.writes === 1 && !!draft.text && !!part &&
          hash(JSON.parse(draft.text)) === part.digest && same(receipt.changes, [part]) &&
          same(receipt.resultRefs, [part]) && hash([part, 0]) === i.argsDigest;
      } });
    return { stock, windows, host, seats, root, async close() {
      await stock.close();
      windows.close();
      root.release();
      await seats.close();
      await host.close();
    } };
  }
  await layFolderSeed(KIT_SEED, dir);
  await writeFile(join(dir, "files", ".workflows", "roster.md"), "---\ncontracts: " + JSON.stringify(header) + "\n---\n");
  let app = await open();
  try {
    const grant = (method: keyof ArtifactsApi | keyof ContractsApi, args: unknown[], checkpoint = "initial", role?: string) => {
      const target = artifactTarget(spec.space, spec.generation, method, args, role);
      return controller.enroll({ ...spec, grant: hash([target, checkpoint]), checkpoint,
        access: { kind: "artifact", target, action: method } });
    };
    const { scope, basis, store } = await controller.enroll(spec);
    const workflow = basis.contracts[0];
    const { artifacts, contracts } = app.stock;
    const resolved = await (await grant("resolve", [workflow])).run(s => contracts.resolve(s, workflow));
    if (resolved.status !== "resolved") throw new Error(resolved.status);
    const beat = (key: string) => ({ key, value: { label: key }, sources: basis.sources });
    const keys = disk ? ["b09"] : ["b09", "b03"];
    const input = { artifact: "group", definition: definitionRef(workflow, "group", definition),
      expectedRev: null, op: "add", basis, parts: keys.map(beat) };
    const made = await (await grant("create", [input])).run(s => artifacts.create(s, input));
    if (!made.ok) throw new Error(made.status);
    const ref = made.receipt.changes[0];
    const parts = made.revision.parts;
    expect(parts.map(p => p.part)).toEqual([...keys].sort());
    const part = parts[0]!;
    const range = [ref.id, ref.rev, part.part!, { from: 0, to: 64 }] as const;
    const read = await grant("read", [...range]);
    const body = await read.run(s => artifacts.read(s, ...range));
    if (!body.text) throw new Error(body.unavailable);
    const text = body.text;
    expect(text).toBe(JSON.stringify({ label: part.part }));
    const selection: Parameters<ContractsApi["rebind"]>[3] = { work: origin, workflow, basis, contractDigest: resolved.digest, comparison: basis.sources[0],
      state: "declared" as const, requirements: [{ state: "bound" as const, use: "chosen", artifact: ref }] };
    const args = ["select", null, selection] as const;
    const pick = await grant("rebind", [...args], hash(["absent", scope.path, origin]));
    const selected = await pick.run(s => contracts.rebind(s, ...args));
    if (!selected.ok) throw new Error(selected.status);
    const { bindingRev } = selected;
    const digest = (ordered: string[]) => hash([scope.path, origin, bindingRev, "beatCount", "chosen", ref, ordered]);
    const exact = digest([...keys].sort());
    const role = hash([scope.path, ref.id, scope.principal, "editor", scope.grant.rev]);
    const multiple = keys.length > 1;
    const expected = multiple ? hash([exact, role]) : exact;
    const check = async (checkpoint: string) => (await grant("check", [origin, action, bindingRev], checkpoint,
      multiple ? "editor" : undefined)).run(s => app.stock.contracts.check(s, origin, action, bindingRev));
    expect((await check(digest(multiple ? keys : ["b03"]))).status).toBe("unresolved");
    expect((await check(expected)).status).toBe(multiple ? "unlocked" : "satisfied");
    const intent = (op: string): EffectIntent => ({ op, index: 0, actor: scope.principal, origin, basis,
      kind: action, target: part.id, argsDigest: hash([part, 0]) });
    const writer = (i: EffectIntent, checkpoint = expected) => controller.enroll({ ...spec, checkpoint, grant: i.op,
      access: { kind: "effect", op: i.op, index: i.index, target: i.target, argsDigest: i.argsDigest, action, bindingRev } });
    const edit = { ...input, expectedRev: ref.rev, op: "insert", parts: [beat("b01")] };
    const revise = async () => (await grant("revise", [edit])).run(s => app.stock.artifacts.revise(s, edit));
    const sink = { async accepted(_: unknown, __: unknown, delta: string) {
      expect(delta).toBe(text);
      sent++;
      return "placed" as const;
    } };
    async function remote(op: string, checkpoint = expected) {
      const i = intent(op);
      const g = await controller.enroll({ ...spec, grant: op, checkpoint });
      participants.set(g.scope.grant.digest, { kind: "effect", local: false, intent: i, action, bindingRev });
      return {
        prepare: () => g.run(s => peer.prepare(s, i, action, { bindingRev })),
        async abort(fence: string) {
          participants.set(g.scope.grant.digest, { kind: "recover", op, index: 0 });
          const d = { state: "aborted" as const, fence, cause: "cancel" };
          aborts.set(hash([g.scope, op, 0]), d);
          await expect(g.run(s => peer.prepare(s, i, action, { bindingRev }))).rejects.toThrow();
          expect(await g.run(s => peer.finish(s, op, 0, d))).toEqual(d);
        },
      };
    }
    async function release(op: string, checkpoint = expected) {
      const i = intent(op);
      return (await writer(i, checkpoint)).effect(i, s => app.stock.effect(s, i, action, async ({ seat, auth, commits }) => {
        await expect(peer.prepare(s, i, action, { bindingRev })).rejects.toThrow();
        if (op === "revoked") held = false;
        if (op === "race") expect((await revise()).ok).toBe(true);
        const emit = () => commits.emit(s, op, 0, part, 0, text, sink);
        if (op === "race") {
          await expect(commits.preEmission(s, i, part, 0)).rejects.toThrow("unresolved");
          expect(await emit()).toBe("uncertain");
          return;
        }
        const p = await commits.preEmission(s, i, part, 0);
        if (op === "unlocked") {
          expect(p).toMatchObject({ prepared: false, checks: [{ status: "unlocked" }] });
          expect(await emit()).toBe("uncertain");
          return;
        }
        if (!p.prepared) throw new Error("denied");
        expect(p.fence.pinned).toContainEqual({ space: spec.space, kind: "predicate", id: "beatCount",
          rev: bindingRev, digest: exact });
        expect(p.fence.pinned).toContainEqual(pinned!);
        const accept = () => seat.harness.commit(async tx => {
          const draft = await tx.doc(placement, op, null);
          draft.writes++;
          draft.text = text;
          return commits.accept(s, p.fence, { state: "committed", op, index: 0, attempt: origin.attempt,
            seq: "1", prior: [], changes: [part], resultRefs: [part] }, part, 0, { tx, seat, auth, scope: s });
        }, seat.own);
        if (op === "hidden") {
          readable = false;
          try { await expect(accept()).rejects.toThrow(); }
          finally { readable = true; }
          expect((await seat.harness.snapshot(placement, op, seat.own))?.writes ?? 0).toBe(0);
          expect((await commits.abort(s, op, 0, "cancel"))?.state).toBe("aborted");
          expect(await emit()).toBe("refused");
          return;
        }
        await accept();
        if (op === "lost") throw new Error("lost");
        expect(await emit()).toBe("placed");
      }));
    }
    if (multiple) {
      await release("unlocked");
      expect(await (await remote("draft")).prepare()).toMatchObject({ prepared: false, checks: [{ status: "unlocked" }] });
      const lock = { ...input, op: "seal", expectedRev: ref.rev, parts, role: "editor" };
      const seal = await grant("lock", [lock], "initial", "editor");
      expect((await seal.run(s => artifacts.lock(s, lock))).ok).toBe(true);
      await expect(release("missing", exact)).rejects.toThrow("unresolved");
    }
    const live = await check(expected);
    expect(live.status).toBe("satisfied");
    const head = async () => {
      const { seat } = app.root;
      const ns = hash([scope.host, user, scope.chat, scope.path.space, scope.path.branch]);
      return (await seat.harness.snapshot(windowHeads, hash([ns, "sheet"]), seat.own))?.value as unknown as Head;
    };
    pinned = (await head()).cut.content;
    expect(pinned).toBeDefined();
    const other = await remote("participant");
    await expect((await remote("wrong", digest(["b01"]))).prepare()).rejects.toThrow("unresolved");
    const prepared = await other.prepare();
    if (!prepared.prepared) throw new Error("denied");
    expect(prepared.fence.pinned).toEqual([]);
    expect((await head()).pin).toMatchObject({ window: pinned!, fence: prepared.fence.id });
    readable = false;
    try { await expect(other.prepare()).rejects.toThrow("unresolved"); }
    finally { readable = true; }
    await other.abort(prepared.fence.id);
    expect((await head()).pin).toBeUndefined();
    releases = 0;
    try { await expect(release("revoked")).rejects.toThrow(); }
    finally { held = true; }
    await release("hidden");
    expect((await head()).pin).toBeUndefined();
    expect(sent).toBe(0);
    await release("placed");
    expect(sent).toBe(1);
    if (disk) {
      await expect(release("lost")).rejects.toThrow("lost");
      const original = (await head()).pin!;
      expect(original.window).toEqual(pinned!);
      expect(await revise()).toMatchObject({ status: "conflict" });
      await app.close();
      readable = false;
      app = await open();
      await controller.enroll(spec);
      expect(releases).toBe(2);
      expect((await head()).pin).toBeUndefined();
      const { seat } = app.root;
      expect(await seat.harness.snapshot(placement, "lost", seat.own)).toMatchObject({ writes: 1, text });
      await controller.recover(user, store, "lost", 0, s =>
        withAuthority(app.host, s, { kind: "recover", op: "lost", index: 0 }, async binding => {
          const bridge = app.windows.hooks.windows(binding, () => binding.hold(app.seats, settings));
          expect(await bridge.current!(pinned!)).toBe(false);
          expect(await bridge.valid(pinned!, parts, undefined)).toBe(false);
          await expect(peer.prepare(s, intent("lost"), action, { bindingRev })).rejects.toThrow();
          expect(await peer.decision(s, "lost", 0)).toMatchObject({ state: "committed", fence: original.fence,
            receipt: { op: "lost", changes: [part], resultRefs: [part] } });
        }));
      readable = true;
      await release("race");
      expect((await check(expected)).status).toBe("unresolved");
      await expect((await remote("late")).prepare()).rejects.toThrow("unresolved");
      expect((await head()).pin).toBeUndefined();
      expect(sent).toBe(1);
    }
  } finally {
    try { await app.close(); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
