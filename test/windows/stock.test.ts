// Real folder admission, Pi documents, evidence dispatch and window destinations.
import { AsyncLocalStorage } from "node:async_hooks";
import type { AuthorityLease, FenceDecision, ProducerBriefing, ProducerBriefingReceipt, ProducerLeadSession, ReplyDelegation, SpeechReply, ReplyPermit, ReplyReleaseCandidate,
  ReplyRequest, ReplySink, ToolCtx, TurnRequest } from "rp-harness/contract";
import { createHarness } from "rp-harness";
import { SHIPPED_GUIDANCE } from "rp-harness/helpers";
import { scriptedModel, rigModels, type Answer, type RecordedRequest } from "rp-harness/testing/rig";
import { artifactUnit, mountContracts } from "../../src/harness/stock-contract-tools";
import { createStockEvidence } from "../../src/harness/stock-evidence";
import { stockProducer } from "../../src/harness/stock-producer";
import { PiSessionStore } from "../../src/durable/session-record";
import { carryTarget, stockReply } from "../../src/harness/stock-reply";
import { replyEdit, replyRelease, type ReplyWork } from "../../src/tools/reply";
import { transact } from "../../src/windows/actions";
import { expect, spyOn, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { ArtifactReply, ArtifactsApi, AuthorityUse, ContractFences, ContractsApi, Definition, EffectIntent, JsonObject, Ref,
  ToolAdmission, TrustedChatScope } from "rp-harness/contract";
import { artifactTarget } from "../../src/harness/authority-artifacts";
import { stockArtifacts } from "../../src/harness/stock-artifacts";
import { Seats } from "../../src/durable/seats";
import { createArtifactService } from "../../src/artifacts/service";
import { definitionRef } from "../../src/artifacts/declarations";
import { Context, heads, revisions, type Authority, type Options } from "../../src/artifacts/store";
import { createEvidence } from "../../src/evidence/service";
import { EvidenceTransaction } from "../../src/evidence/transaction";
import { key } from "../../src/evidence/storage";
import { withAuthority, type Binding } from "../../src/harness/authority";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { stockWindows, windowUse, type WindowProducer } from "../../src/harness/stock-windows";
import { createFolderHost, type FolderController, type FolderEnrollment } from "rp-harness/hosts/folder";
import { KIT_SEED } from "../../src/testing/kit/seed";
import type { ContractFacet, ContractGrant, ContractRegistration, ProducerPort, ProducerTurnAdmission, WindowDirectoryEntry as Entry, WindowPlan } from "rp-harness/contract";
import { windowUnit } from "../../src/windows/checkpoint";
import { openWindows } from "../../src/windows/open";
import { hash, heads as windowHeads, same, type Head, type Seat } from "../../src/windows/storage";
import { layFolderSeed } from "../hosts/folder-kit";
import { FakeClock, TraceRecorder } from "../loop/support";
import { anthropicStream, anthropicTurn, bodyOf, chatStream, chunk, eventStream, rig as modelRig } from "../model/support";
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

for (const mode of ["memory", "reopened SQLite", "lost SQLite", "revoked SQLite", "tools SQLite", "registration SQLite", "fresh SQLite", "refused SQLite", "candidate SQLite", "standing SQLite", "delegated SQLite", "outline SQLite",
  "given SDK SQLite", "omitted SDK SQLite", "given Responses SDK SQLite", "omitted Responses SDK SQLite",
  "given Anthropic SDK SQLite", "omitted Anthropic SDK SQLite"]) test("protected reply tools and exact release carry on " + mode, async () => {
  const sdk = mode.endsWith("SDK SQLite");
  const omit = mode.startsWith("omitted ");
  const responses = mode.includes("Responses");
  const anthropic = mode.includes("Anthropic");
  const api = responses ? "openai-responses" : anthropic ? "anthropic-messages" : "openai-completions";
  const field = responses ? "input" : "messages";
  const outline = sdk || mode === "outline SQLite";
  const delegated = mode === "delegated SQLite";
  const standing = outline || delegated || mode === "standing SQLite";
  const writers = new AsyncLocalStorage<AuthorityLease>();
  const ask = { part: "p1", beats: ["b02", "b01"], brief: JSON.stringify({ tide: "ebb", depth: 3, mark: "Æ🌊" }) };
  let verifiedDraft: Ref | undefined;
  let assigned: ContractFacet["writer"];
  let last: ReplyDelegation | undefined;
  const placementOf = () => last;
  let previous: { placement: ReplyDelegation; text: string; run: string } | undefined;
  let written: string | undefined;
  let writerPermits = 0;
  const toolsTurn = standing || mode === "tools SQLite" || mode === "fresh SQLite" || mode === "refused SQLite";
  const disk = mode !== "memory";
  const dir = await mkdtemp(join(tmpdir(), "placed-"));
  const where = KIT_SEED.scope;
  const { user, chat, session } = where;
  const to = { ...where, turn: "kit-turn-2" };
  const by = { id: "keeper", definition: "kit-keeper", key: "kit-keeper" };
  const writer = { id: "writer", definition: by.definition, key: "keeper-b" };
  const run = "day";
  const work = { assignment: "ledger", session, attempt: "first", run };
  const secret = randomBytes(32);
  const settings = DEFAULT_SETTINGS.durable;
  const limits = { rows: 8, bytes: 65536, scan: 160, preview: 128, chunk: 8, nodes: 1000, depth: 30, documentBytes: 65536,
    pieces: 8, observers: 4, graph: 20, inputBytes: 4096, minCheckMs: 10, maxCheckMs: 500, retryMs: 500 };
  let controller!: FolderController;
  let active: AuthorityLease | undefined;
  let readable = true;
  let lead = 0;
  let opened: ProducerLeadSession | undefined;
  const position = () => opened?.standing ?? opened;
  let choose: ContractFacet["choose"];
  let complete: (() => Promise<void>) | undefined;
  const candidates = mode === "candidate SQLite";
  const scene = candidates || outline || mode === "standing SQLite" ? ["Place.md", "Teller.md", "Person.md"] : [];
  let approve: ((g: AuthorityLease, request: ReplyRequest, permit: ReplyPermit, candidate?: ReplyReleaseCandidate) => boolean) | undefined;
  let approvedEffect: EffectIntent | undefined;
  let wrongRoster = false;
  let bindingRev = "";
  const operations = new Map<string, ToolAdmission>();
  const plans = new Map<string, WindowPlan>();
  const firstPart = { window: "reply", part: "tide", text: "red" };
  const editPart = { part: "tide", text: "amber" };
  const search: JsonObject = outline ? { words: "contract_check artifact_create artifact_lock artifact_bind" } : { words: "contract_check", limit: 1 };
  let expectedWrite: { name: string; args: JsonObject } | undefined;
  const commits: (Extract<ArtifactReply, { ok: true }> & { action: string })[] = [];
  let withheldOp: string | undefined;
  let loseReturn = false;
  const resolve = { name: "contract_check", args: { mode: "resolve", name: "log" } };
  const check = { name: "contract_check", args: { mode: "bindings", limit: 1 } };
  const script = [
    { pieces: [{ call: "window_write", args: firstPart, id: "write" }] },
    { pieces: [{ call: "reply_edit", args: editPart, id: "change" }] },
    { pieces: [{ call: "reply_release", args: {}, id: "publish" }] },
  ];
  const planned = new Map<string, string>();
  let lose = false;
  let substituted = false;
  let switchUse = false;
  let replaceOnField = false;
  let original: import("../../src/contract").Receipt | undefined;
  const decisions = new Map<string, FenceDecision>();
  const proofs = new Map<string, Ref>();
  const use = new AsyncLocalStorage<AuthorityUse>();
  const record = { kind: "evidence" as const, action: "record" as const,
    target: { kind: "turn", space: "sea", id: where.turn, rev: run, digest: hash(where) } };
  const input = { ...where, root: session, space: "sea", principal: "author", generation: "first",
    grant: "reader", revision: "one", expires: Number.MAX_SAFE_INTEGER, checkpoint: "initial", origin: work,
    agent: by, run, files: ["@global/TURN.md"], workflows: ["log"], rights: ["start", "reply.mend", "reply.release", ...(delegated ? ["windows.reply"] : [])].map(right => ({ right, state: right === "windows.reply" ? "write" : "yes" })),
    access: record, producer: { role: "lead", session, withdrawn: [], parts: [], reads: [] } };
  const entry = (turn: string, name: string): Entry => ({
    target: { id: turn + "-" + name, name, membership: "members", access: "one", state: "active", life: "turn" },
    members: [{ who: "@" + by.definition, as: "owner" },
      ...name === "reply" ? [{ who: "@" + writer.key, as: "writer" as const }] : []], aliases: [], children: [],
    rights: ["create", "read", "revise", "release", "carry"],
  });
  const rights = { window: "start", window_write: "start", artifact_list: "start", artifact_read: "start",
    artifact_history: "start", artifact_diff: "start", contract_check: "start", artifact_create: "start",
    artifact_revise: "start", artifact_lock: "start", artifact_amend: "start", artifact_sign: "start",
    artifact_share: "start", artifact_bind: "start", contract_rebind: "start" };
  const write = { lane: "book", actions: ["record"] };
  const registration: ContractRegistration = { rights, policy: { window_write: write, artifact_create: write, artifact_revise: write,
    artifact_lock: write, artifact_amend: write, artifact_sign: write, artifact_share: write, artifact_bind: write, contract_rebind: write } };
  const joint = mode === "outline SQLite" || candidates;
  async function open(threeSources = false, variant = "") {
    const issued = new WeakMap<AuthorityLease, AuthorityLease | undefined>();
    const grants = new WeakMap<ContractGrant, AuthorityLease>();
    const seen = { bound: 0, grant: 0, turn: 0, fault: false };
    const host = await createFolderHost({ user, dir, durable: true, clock: new FakeClock(),
      authority: { key: secret, connect(c) { controller = c; }, limits: () => threeSources ? { ...limits, scan: 100 } : limits,
        registry: () => ({ rev: "one", actions: standing ? ["reply.release", "phase.play", "draft.accept", "draft.edit"] : ["reply.release"],
          roles: standing ? ["editor"] : [], predicates: [] }),
        async hold() { return { current: () => true, release() {} }; },
        async inventory() { return { current: () => true, release() {} }; } } });
    const authority = host.authority!;
    const checkpointOf = (lease: AuthorityLease) => {
      if (!standing || use.getStore()?.kind !== "effect") return lease.checkpoint;
      const { path, principal, grant } = lease.scope;
      return hash([lease.origin, bindingRev, hash([path, "sheet-" + path.turn, principal, "editor", grant.rev])]);
    };
    const acquire = authority.acquire.bind(authority);
    authority.acquire = async () => {
      const lease = await acquire();
      if (!lease) return;
      const held: AuthorityLease = { ...lease, checkpoint: checkpointOf(lease), use: use.getStore() ?? lease.use,
        held: f => decisions.get(f.op)?.fence === f.id };
      issued.set(held, active);
      return held;
    };
    const port = authority.producer!;
    const read = port.record.bind(port);
    port.record = () => {
      const value = read();
      return value && { ...value, lead: writers.getStore() ? undefined : opened, proofs: [...proofs.values()] };
    };
    port.effect = (u, fn) => use.run(u, fn);
    port.authorize = async (call, admission, proof) => {
      if (!toolsTurn || !active?.current() || !active.agent || !active.scope.turn || call.from !== "rph" ||
        !proof || proof.argsDigest !== hash(call.gateArgs === undefined ? [call.args] : [call.args, call.gateArgs])) return;
      const stamp = hash([active.scope, active.agent, active.run, opened, call, proof]);
      const approvals = outline && call.name !== "workflow" ? [active.scope.grant, active.basis.contracts[0]!] : [];
      if (!admission) {
        if (planned.has(call.op)) return;
        planned.set(call.op, stamp);
      } else if (planned.get(call.op) !== stamp || call.op !== admission.op || call.invocation !== admission.invocation ||
        call.parent !== admission.parent || !same(admission.scope, active.scope) || !same(admission.work, active.origin) ||
        !same(admission.basis, active.basis) || !same(admission.approvals, approvals)) return;
      if (delegated && call.name === "write_reply" && call.tier === "read" && call.requiredRight === "windows.reply" && same(call.args, ask)) {
        if (admission) operations.set(call.op, admission);
        return { approvals: [], units: [] };
      }
      if (outline && expectedWrite && call.name === expectedWrite.name && !commits.some(c => "artifact_" + c.action === call.name) &&
        call.tier === "write" && call.requiredRight === "start" && call.right === "yes" &&
        same(call.permission, { lane: "book", setting: "auto" }) && same(call.args, expectedWrite.args) &&
        same(call.gateArgs, call.args) && call.parent && same(call.actions, write.actions)) {
        if (admission) operations.set(call.op, admission);
        return { approvals, units: [artifactUnit(active.scope, call.op, call.name, call.args, "record")] };
      }
      if (!delegated && standing && call.tier === "read" && (
        call.name === "tool_search" && same(call.args, search) ||
        call.name === "tool_use" && !call.permission && !call.permissions && !call.parent && !call.right &&
          (same(call.args, resolve) || same(call.args, check) || outline && same(call.args, expectedWrite)) ||
        call.name === check.name && call.requiredRight === "start" && call.right === "yes" &&
          (same(call.args, resolve.args) || same(call.args, check.args)) && same(call.gateArgs, call.args)
      )) {
        if (admission) operations.set(call.op, admission);
        return { approvals, units: [] };
      }
      if (standing && call.name === "workflow" && call.tier === "read" &&
        (same(call.args, { name: "log" }) || same(call.args, { phase: "play" }))) {
        if (admission) operations.set(call.op, admission);
        return { approvals: [], units: [] };
      }
      if (call.name === "reply_edit" && call.requiredRight === "reply.mend" && same(call.args, editPart) ||
        call.name === "reply_release" && call.requiredRight === "reply.release" && same(call.args, {})) {
        if (admission?.intents.length) return;
        if (admission) operations.set(call.op, admission);
        return { approvals: [], units: [] };
      }
      if (call.name !== "window_write" || call.requiredRight !== "start" || !same(call.args, firstPart)) return;
      const id = entry(active.scope.turn, "reply").target.id;
      const rev = [...proofs.values()].find(r => r.kind === "window" && r.id === id)?.rev;
      if (!rev) return;
      const plan: WindowPlan = { id, actionId: "record", index: 0, expected: rev, sources: [],
        action: { kind: "write", name: "reply", part: firstPart.part, by: active.agent, change: { text: firstPart.text } } };
      const { host, user, chat, principal, path, generation } = active.scope;
      const resolved = hash(plan);
      const unit = { action: plan.actionId, kind: plan.actionId, resolved, target: { space: path.space, id,
        kind: "window-effect", rev: hash([call.op, plan.index]),
        digest: hash([host, user, chat, principal, path, generation, call.op, plan.index, resolved]) } };
      if (!admission) plans.set(call.op, plan);
      else {
        const target = { action: unit.action, target: unit.target };
        const intent = hash([proof.identity, proof.argsDigest, unit.resolved, target, hash([[]])]);
        if (!same(plans.get(call.op), plan) || !same(admission.intents, [{ op: call.op, index: plan.index, actor: principal,
          origin: active.origin, basis: active.basis, kind: unit.kind, target: id, argsDigest: intent }])) return;
        operations.set(call.op, admission);
      }
      return { approvals: [], units: [unit] };
    };
    const peer = host.contracts!;
    peer.prepare = async (scope, intent, action, proof) => {
      if (action !== "reply.release" || proof.bindingRev !== bindingRev ||
        candidates && !same(intent, approvedEffect)) throw new Error("forbidden");
      const id = hash([scope, intent, action, bindingRev]);
      decisions.set(intent.op, { state: "unresolved", fence: id });
      return { prepared: true, checks: [], fence: { id, action, scope: scope.path, op: intent.op,
        index: intent.index, basis: intent.basis, grant: scope.grant, bindingRev, pinned: [] } };
    };
    peer.decision = async (_, op) => decisions.get(op);
    peer.finish = async (_, op, __, decision) => {
      expect(decisions.get(op)?.fence).toBe(decision.fence);
      decisions.set(op, decision);
      if (decision.state === "committed" && mode === "revoked SQLite" && placed.length === 1) {
        original = decision.receipt;
        readable = false;
      }
      return decision;
    };
    async function under<T>(spec: FolderEnrollment, fn: (s: TrustedChatScope) => Promise<T>) {
      const ticket = await controller.enroll(spec);
      return ticket.run(async s => {
        const prior = active;
        const lease = await authority.acquire();
        if (!lease || !s.chat) throw new Error("missing");
        active = lease;
        try { return await fn(s); } finally { active = prior; lease.release(); }
      });
    }
    const facet: ContractFacet = {
      registration,
      ...(standing && { choose: async (admission: ToolAdmission, workflow: Ref) => {
        if (!choose || !same(operations.get(admission.op), admission)) throw new Error("forbidden");
        await choose(admission, workflow);
      } }),
      current() {
        const g = writers.getStore() ?? active;
        if (!g?.current() || !g.scope.turn) return;
        const { scope, store, root, origin, actor, agent, run, basis, checkpoint, limits } = g;
        const grant: ContractGrant = { scope, store, root, origin, actor, agent, run, basis, checkpoint: checkpointOf(g), limits, current: () => g.current(),
          ...(standing && { role: "editor" }),
          use: substituted ? { kind: "summary", target: record.target } : use.getStore() ?? g.use,
          entries: ["reply", "outline"].map(n => {
            const e = entry(g.scope.turn!, n);
            if (outline && n === "outline") {
              e.target.artifact = "sheet-" + g.scope.turn;
              e.rights.push("lock");
              e.definition = { ref: definitionRef(basis.contracts[0]!, "page", schema), schema };
            }
            return e;
          }),
          permits: (a, phase) => same(operations.get(a.op), a) && !(phase === "disclosure" && a.op === withheldOp),
          witness: t => outline && t.artifact ? {
            role: { space: scope.path.space, kind: "role", id: t.artifact, part: "editor", rev: scope.grant.rev,
              digest: hash([scope.path, t.artifact, scope.principal, "editor", scope.grant.rev]) },
            membership: "owner", sources: [[basis.sources[0]!], [basis.sources[2]!], [basis.sources[2]!]],
          } : undefined,
          window: op => plans.has(op) ? { plan: plans.get(op)! } : undefined,
          field: (t, r) => {
            // Only the draft head supplements the producer record. The
            // outline's changing parts belong to the artifact destination.
            if (replaceOnField && t.name === "reply" && approvedEffect &&
              decisions.get(approvedEffect.op)?.state === "committed") substituted = true;
            if ("kind" in r && readable && !t.artifact) {
              proofs.set(hash(r), r);
              if (delegated && t.name === "reply" && r.kind === "window" && r.id === t.id && !r.part) verifiedDraft = r;
            }
            return readable;
          }, writable: () => readable, visible: () => readable,
          reply(req, candidate) {
            if (switchUse) substituted = true;
            if (!readable) return;
            if (req.action !== "release") expect(arguments.length).toBe(1);
            if (delegated && req.action === "write") {
              if (!written || !last?.completed || !same(g.agent, req.by) || req.run !== g.run ||
                req.digest !== hash([{ kind: "write", name: "reply", by: g.agent, part: ask.part, change: { text: written } }, ask.beats])) return;
              writerPermits++;
            }
            if (delegated && req.action === "release" && (!last?.completed || !writerPermits ||
              candidate?.form !== "narrator" || !same(candidate.names, [ask.part]) || !candidate.final ||
              candidate.sha256 !== last.completed.sha256 || candidate.writer !== last.conversation ||
              candidate.lead !== lead || !req.admission || req.call !== "publish" ||
              !same(req.admission, operations.get(req.admission.op)))) return;
            const permit = { op: hash([g.scope, req]), sources: [], ...(req.action === "release" && { release: {
              bindingRev, sessions: [{ key: position()?.key ?? "main", incarnation: wrongRoster ? "stale" : position()?.incarnation ?? "first", conversation: lead },
                ...last ? [{ key: writer.key, incarnation: last.incarnation, conversation: last.conversation }] : []],
              ...(last && { writer: writer.key }),
              lead: position()?.key ?? "main", windows: opened ? ["reply"] : ["reply", "outline"] } }) };
            return !approve || approve(g, req, permit, candidate) ? permit : undefined;
          } };
        grants.set(grant, g);
        return grant;
      },
      enter: async (u, fn) => {
        const v = await use.run(u, fn);
        if (outline && u.kind === "artifact" && (u.action === "create" || u.action === "lock")) {
          const result = v as ArtifactReply;
          if (!result.ok) throw Error(result.status);
          commits.push({ action: u.action, ...result });
          if (loseReturn) throw Error("lost");
        }
        return v;
      },
      async writer(caller, fn, placement) {
        if (delegated && assigned) return assigned(caller, fn, placement);
        if (!same(caller.by, writer) || caller.run !== run) throw new Error("forbidden");
        const next = { ...input, grant: "writer", agent: writer, producer: { ...input.producer, role: "writer" } };
        return under(next, fn);
      },
      async carry(side, request, fn) {
        const at = side === "source" ? where : to;
        const provisional = await controller.enroll({ ...input, ...at, grant: "enroll-" + side });
        return under({ ...input, ...at, grant: hash([side, request]), access: { ...record,
          target: carryTarget(provisional.scope as TrustedChatScope, side, request) } }, fn);
      },
    };
    if (joint) facet.observePinned = function(pinned, bound) {
      const owner = grants.get(pinned);
      const next = this.current();
      // current() checked the issuing lease. Only the exact same holder
      // and operation share that observation. A binding has its own life.
      if (!owner || !next || ((grants.get(next) !== owner || !same(next.use, pinned.use)) && !pinned.current())) return;
      if (bound) {
        if (issued.get(bound) !== owner || !same(bound.use, pinned.use) || !bound.current()) return;
        seen.bound++;
      } else seen.grant++;
      if (approvedEffect && decisions.get(approvedEffect.op)?.state === "committed" && variant.startsWith("joint-")) {
        seen.fault = true;
        if (variant === "joint-deny") return;
        if (variant === "joint-change") this.observePinned = () => this.current();
        if (variant === "joint-directory") pinned.entries[0]!.target.access = "changed";
      }
      return next;
    };
    Object.assign(port, { contractTools: facet } satisfies Pick<ProducerPort, "contractTools">);
    return { host, under, issued, seen };
  }
  await layFolderSeed(KIT_SEED, dir);
  for (const name of scene) await writeFile(join(dir, "files", name), name);
  const layout = join(dir, "files", ".prompts", "reply-part.md");
  const shipped = delegated ? await readFile(join(SHIPPED_GUIDANCE, ".prompts", "reply-part.md"), "utf8") : "";
  if (toolsTurn) {
    if (standing) for (const part of ["tool-search", "contract-answers", ...outline ? ["artifact-answers"] : []]) {
      const file = ".prompts/" + part + ".md";
      await Bun.write(join(dir, "files", file), Bun.file(join(import.meta.dir, "../../guidance", file)));
    }
    const keeper = KIT_SEED.files.find(f => f.path === ".agents/kit-keeper.md")!;
    if (delegated) {
      await mkdir(join(dir, "files", ".prompts"), { recursive: true });
      await writeFile(layout, shipped);
      const other = KIT_SEED.files.find(f => f.path === ".agents/narrator.md")!;
      await writeFile(join(dir, "files", ".agents/" + writer.key + ".md"),
        other.text.replace("name: narrator", "name: " + writer.key + "\nstanding: true"));
    }
    await writeFile(join(dir, "files", keeper.path), keeper.text.replace("skills:", delegated ?
      "standing: true\nwriter: " + writer.key + "\ntools: [workflow, window_write, write_reply, reply_edit, reply_release]\nskills:" : standing ?
      (outline ? "given: [turn:start]\n" : "") + "standing: true\ntools: [workflow, tool_search, tool_use, window_write, reply_edit, reply_release]\nskills:" : "tools: [window_write, reply_edit, reply_release]\nskills:"));
  }
  await writeFile(join(dir, "files", "config.yml"), "reply:\n  form: two-step\n");
  const header = { version: 1, definitions: { page: { version: 1, storage: "window", parts: [{ key: "row", type: "text" }] } }, uses: [] };
  const schema: Definition = { version: 1, storage: outline ? "window" : "document", parts: outline ? [
    { key: "end", type: "text" },
    { key: "beat", repeat: "bNN", min: 2, type: "record", fields: { mode: "text", people: "ref[]", place: "ref",
      teller: "ref", purpose: "text", carries: "text", depends: { type: "list", items: "part", required: false } } },
  ] : [{ key: "row", type: "text" }] };
  const declared = { version: 1, definitions: { page: schema }, uses: [{ id: "plan", role: "editor", definition: "page@1",
    fresh: "current", scope: "work", require: "present", ...(outline && { window: "outline" }),
    before: ["phase.play", "draft.accept", "draft.edit", "reply.release"] }] };
  const file = join(dir, "files", ".workflows", "log.md");
  const workflowFile = "---\n" + (standing ? "phases: { play: play }\n" : "") +
    "contracts: " + JSON.stringify(standing ? declared : header) + "\n---\n";
  await writeFile(file, workflowFile);
  if (standing || mode === "fresh SQLite" || mode === "refused SQLite" || candidates) {
    // The host knows its request and assignment. Only the handoff can tell it
    // which agent, run and committed session actually took the turn.
    // Compute the host fingerprint independently from the package internals.
    const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value, (_, item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item)).digest("hex");
    const sessions: ProducerLeadSession[] = [];
    const runs = new Set<string>();
    let parent: string | null = null;
    try {
      for (const variant of sdk ? ["first"] : outline ? ["first", "reopen", "denied", "lost-return", "withdrawn", "swapped", "receipt", "changed-block", "withdrawn-block", "user-copy"] :
        delegated ? ["first", "reopen", "substitute", "revoked", "replacement", "draft", "withhold", "changed", "plain"] : standing ? ["first", "reopen", "parent", "sibling", "pending", "withdraw", "stop", "drift", "branch", "file"] :
        candidates ? ["first", "reopen", "decline", "swap", "withdraw", "joint-deny", "joint-change", "joint-directory", "field"] :
        mode === "fresh SQLite" ? ["first", "reopen", "replace"] :
        ["absent", "missing", "request", "deny", "stale", "abort", "actor", "conversation", "incarnation",
          "replaced", "ticket-deny", "ticket-remove", "ticket-throw", "ticket-cursor", "roster", "later", "dispatch"]) {
        if (delegated && variant === "plain") await rm(layout);
        const threeSources = scene.length > 0 && (candidates || variant === "first" || variant === "reopen");
        const { host, under, issued: leases, seen } = await open(threeSources, variant);
        const authority = host.authority!;
        const port = authority.producer!;
        if (standing && variant === "reopen") Reflect.deleteProperty(port.contractTools!, "choose");
        if (variant === "branch") parent = null;
        const first = variant === "first";
        wrongRoster = variant === "roster";
        complete = undefined;
        choose = undefined;
        bindingRev = "";
        last = undefined;
        written = undefined;
        writerPermits = 0;
        verifiedDraft = undefined;
        const withheld = delegated && ["changed", "withhold", "draft"].includes(variant);
        const good = delegated && variant === "plain" || mode === "fresh SQLite" || (standing || candidates) && (first || variant === "reopen");
        const live = variant !== "replace";
        const late = variant === "dispatch" || variant === "later";
        const authorized = standing || good || wrongRoster || late || candidates;
        const at = first ? where : { ...where, turn: "turn-" + variant };
        const files = scene.length && (outline || candidates || first || variant === "reopen") ? scene.map(name => "@global/" + name) : input.files;
        const prompt = structuredClone(KIT_SEED.prompts[0]!.messages);
        let rendered = "";
        const digest = (text: string) => createHash("sha256").update(text).digest("hex");
        let issued: ProducerBriefing | undefined;
        let observedBrief: ProducerBriefingReceipt | undefined;
        const stages: string[] = [];
        let replaced = false;
        let revoked = false;
        if (outline) {
          const refs = await Promise.all(files.map(async id => {
            const file = await host.files.read(at, id, { start: 1, end: 1 });
            if (file.status !== "read") throw Error(file.status);
            return { space: input.space, kind: "file", id, rev: file.hash, digest: file.hash };
          }));
          issued = { origin: "given", name: "turn:start",
            pointers: refs.map(source => ({ source, digest: digest(JSON.stringify(source)) })) };
          const attach = host.events.attachments.bind(host.events);
          host.events.attachments = async (scope, reader, wanted, moment) => {
            const blocks = await attach(scope, reader, wanted, moment);
            if (!wanted.some(item => item.ref === issued!.name && item.from === "definition" && !item.own)) return blocks;
            if (!active?.current() || !same(reader, active.agent) || !moment.stretch || scope.turn !== at.turn ||
              issued!.rendered || variant === "user-copy") return blocks;
            rendered = JSON.stringify([at.turn, ...refs]);
            let from = JSON.stringify([at.turn]).length;
            const spans = refs.map(source => {
              const span = { from, to: from + JSON.stringify(source).length };
              from = span.to + 1;
              return span;
            });
            issued!.rendered = { digest: digest(rendered), spans };
            return [...blocks, { name: issued!.name, text: rendered }];
          };
          // Only the adversarial turn carries a copy in the player's message.
          if (variant === "user-copy") prompt.at(-1)!.content = JSON.stringify([at.turn, ...refs]);
          const read = port.record.bind(port);
          port.record = () => {
            const value = read();
            if (revoked && value?.lead) return { ...value, briefing: issued, withdrawn: [at.turn] };
            return value?.lead ? { ...value, briefing: replaced ?
              { ...issued!, rendered: { ...issued!.rendered!, digest: digest("[]") } } : issued } : value;
          };
        }
        await host.givePrompt(at, { messages: prompt }, standing ? parent : null);
        const origin = { assignment: "ledger", session, attempt: variant };
        const req: TurnRequest = { scope: at, lead: by.definition, kind: "new", work: origin,
          parent: standing ? parent : variant === "reopen" ? where.turn : null, prompt, briefing: [], since: [], carry: "nothing" };
        parent = at.turn;
        const target = { ...record.target, id: at.turn, rev: input.generation,
          digest: hash([variant === "request" ? { ...req, carry: "all" } : req]) };
        const initial = { ...input, ...at, files, agent: undefined, run: undefined, rights: [], origin,
          grant: "prior-" + variant, access: { ...record, target } };
        const cancel = new AbortController();
        let current = true;
        let released = 0;
        let offered = 0;
        let actors = 0;
        let observed = 0;
        let actor: AuthorityLease | undefined;
        let stalePlay: (() => Promise<void>) | undefined;
        opened = undefined;
        const before = operations.size;
        const manual = (good && live && !candidates) || late;
        const substitute = variant === "parent" || variant === "sibling";
        const carriers = new Map<string, ToolAdmission>();
        commits.length = 0;
        expectedWrite = undefined;
        withheldOp = undefined;
        loseReturn = variant === "lost-return";
        const authorizations: string[] = [];
        const nested: ToolAdmission[] = [];
        let changed = false;
        const authorize = port.authorize.bind(port);
        port.authorize = async (call, admission, proof) => {
          if (issued) {
            const receipt = proof?.briefing;
            if (!receipt || !active?.current() || !same(receipt.scope, active.scope) || !same(receipt.lead, opened) ||
              !same(receipt.recipient, active.agent) || receipt.run !== active.run || receipt.role !== "stretch" ||
              receipt.conversation !== lead || !receipt.stretch || receipt.origin !== "given" || receipt.name !== issued.name ||
              receipt.messageRole !== "user" || receipt.block !== 0 || !same(receipt.rendered, issued.rendered) ||
              !same(receipt.pointers, issued.pointers) || receipt.status !== "request-visible" ||
              (observedBrief && !same(receipt, observedBrief))) return;
            observedBrief ??= structuredClone(receipt);
            if (sdk) stages.push(call.name + (admission ? ":dispatch" : ":plan"));
          }
          const decision = await authorize(call, admission, proof);
          if (proof?.briefing) {
            proof.briefing.name = "other";
            if (call.name === "artifact_create" && !admission) {
              replaced = variant === "changed-block";
              revoked = variant === "withdrawn-block";
            }
          }
          if (outline && expectedWrite && (call.name === expectedWrite.name || call.name === "tool_use")) {
            authorizations.push(call.name);
            if (call.name === "tool_use" && admission && carriers.has(call.op)) {
              expect(admission).toEqual(carriers.get(call.op)!);
              if (variant === "denied") return;
              if (variant === "withdrawn") withheldOp = commits[0]?.receipt.op;
            }
          }
          if (decision && admission && standing) {
            if (call.name === "tool_use") carriers.set(call.op, admission);
            if (call.name === check.name) nested.push(admission);
          }
          if (decision && admission && call.name === (variant === "later" ? "window_write" : "reply_release") && late) {
            changed = true;
            opened = { ...opened!, turnId: "substitute" };
          }
          return decision;
        };
        let generated: string | undefined;
        const checked: ReplyReleaseCandidate[] = [];
        let expected: Ref | undefined;
        let withdrawn = false;
        approvedEffect = undefined;
        replaceOnField = variant === "field";
        if (candidates) approve = (grant, request, permit, candidate) => {
          if (request.action !== "release") return !candidate;
          const head = request.expected;
          if (!candidate || !opened || !current || !grant.current() || !same(grant.agent, request.by) ||
            grant.run !== request.run || "root" in grant.origin || permit.sources.length ||
            !same(request, { by: grant.agent, run: grant.run, action: "release", expected: head, order: 0, digest: request.digest }) ||
            head?.kind !== "window" || head.id !== entry(at.turn, "reply").target.id || !proofs.has(hash(head)) ||
            !bindingRev || permit.release?.bindingRev !== bindingRev || candidate.lead !== opened.conversation ||
            candidate.form !== "message" || !candidate.final || candidate.names.length || candidate.writer !== undefined ||
            candidate.file !== undefined || !/^[a-f0-9]{64}$/.test(candidate.sha256)) return false;
          checked.push(candidate);
          const { form, final, names, sha256, lead, writer, file } = candidate;
          const digest = variant === "swap" ? hash(["other", sha256]) : sha256;
          if (hash([form, final, names, digest, lead, writer, file]) !== request.digest || variant === "decline") return false;
          const { path, generation } = grant.scope;
          const part = { space: path.space, kind: "reply-part", id: hash([path, generation, head.id, request.order]),
            rev: hash([request, permit]), digest };
          if (expected && !same(expected, part)) return false;
          expected ??= part;
          approvedEffect ??= { op: permit.op, index: 0, actor: grant.scope.principal, origin: grant.origin,
            basis: grant.basis, kind: "reply.release", target: part.id, argsDigest: hash([part, 0]) };
          // A host may retain or try to overwrite its own copy between checks.
          if (Reflect.set(candidate, "sha256", "other") || Reflect.set(names, 0, "other")) return false;
          if (variant === "withdraw" && decisions.get(permit.op)?.state === "committed") withdrawn = true;
          return !withdrawn;
        };
        const play = (id: string) => ({ pieces: [{ call: "workflow", args: { phase: "play" }, id }] });
        const chooseTool = { pieces: [{ call: "workflow", args: { name: "log" }, id: "choose" }] };
        const path = outline ? [chooseTool] : standing ? [chooseTool, play("before"), async () => {
          if (variant === "withdraw") current = false;
          if (variant === "stop") cancel.abort();
          if (delegated || good || substitute || variant === "drift" || variant === "file") {
            if (!complete) throw new Error("unselected");
            await complete();
            if (variant === "file") await writeFile(file, workflowFile + "\n");
          }
          return variant === "pending" ? script[0]! : play("after");
        }] : [];
        const discover = !delegated && standing && (outline || good || substitute) ? [
          { pieces: [{ call: "tool_search", args: search, id: "find" }] },
          { pieces: [{ call: "tool_use", args: resolve, id: "resolve" }] },
          { pieces: [{ call: "tool_use", args: check, id: "use" }] },
        ] : [];
        const finish = () => ({ pieces: [{ text: generated ?? "Amber" }] });
        const resultOf = (request: RecordedRequest, id: string) => {
          const msg = request.messages.findLast(m => m.role === "toolResult" && m.toolCallId === id);
          if (msg?.role !== "toolResult" || msg.content[0]?.type !== "text") throw Error(id);
          const text = msg.content[0].text;
          expect(msg.isError).toBe(false);
          return JSON.parse(text.slice(text.indexOf("{")));
        };
        const writing: Answer[] = outline ? [request => {
          const resolved = resultOf(request, "resolve");
          const book = resultOf(request, "use");
          expect(book.bindingRev).toBe(bindingRev);
          expect(book.items[0]).toMatchObject({ state: "pending", workflow: resolved.workflow, use: { id: "plan" } });
          const receipt = observedBrief!;
          const message = request.messages[receipt.message];
          if (message?.role !== "user" || typeof message.content === "string" || message.content[0]?.type !== "text") return finish();
          const content = message.content[0].text.slice(receipt.from, receipt.from + rendered.length);
          expect(digest(content)).toBe(receipt.rendered.digest);
          const received = receipt.pointers.map((p, i) => {
            const { from, to } = receipt.rendered.spans[i]!;
            const value = content.slice(from, to);
            expect(digest(value)).toBe(p.digest);
            return JSON.parse(value);
          });
          expect(received).toEqual(active!.basis.sources);
          const [place, teller, who] = received;
          if (!place || !teller || !who) throw Error("missing");
          const beat = { mode: "told", people: [who], place, teller };
          expectedWrite = { name: "artifact_create", args: { artifact: "sheet-" + at.turn,
            definition: resolved.definitions[0].definition,
            parts: [
              { key: "end", value: "C", sources: [place] },
              { key: "b01", value: { ...beat, purpose: "A", carries: "B" }, sources: [who] },
              { key: "b02", value: { ...beat, purpose: "B", carries: "C", depends: ["b01"] }, sources: [who] },
            ] } };
          return { pieces: [{ call: "tool_use", args: expectedWrite, id: "create" }] };
        }, request => {
          if (!good || request.messages.findLast(m => m.role === "toolResult")?.isError) return finish();
          const created = resultOf(request, "create").revision;
          expectedWrite = { name: "artifact_lock", args: { artifact: created.artifact, definition: created.definition,
            expectedRev: created.rev, parts: created.parts, role: "editor" } };
          return { pieces: [{ call: "tool_use", args: expectedWrite, id: "lock" }] };
        }] : delegated ? [...variant === "draft" ? [script[0]!] : [],
          { pieces: [{ call: "write_reply", args: ask, id: "delegate" }] },
          () => ({ pieces: [{ text: randomBytes(8).toString("hex") }] }), ...script.slice(2)] : manual ? script : [];
        const model = scriptedModel([...path, ...discover, ...writing, () => {
          if (candidates) {
            expect(opened && active?.current() && !!bindingRev).toBe(true);
            expect(checked).toHaveLength(0);
            generated = "Æ🌊" + randomBytes(8).toString("hex");
          }
          return finish();
        }]);
        const sent: string[] = [];
        const sink: ReplySink = { progress() {}, finish() {}, error() {}, content() { throw new Error("legacy"); },
          async accepted(part, _span, delta) {
            expect(part.run).toBe(active!.run!);
            expect(live ? actor?.current() : active?.current()).toBe(true);
            if (candidates) {
              expect(checked.length).toBeGreaterThan(1);
              expect(part.part).toEqual(expected!);
              expect(part.part.digest).toBe(createHash("sha256").update(delta).digest("hex"));
              expect(decisions.get(part.decision.receipt.op)).toEqual(part.decision);
              expect(sent).toEqual([]);
            }
            sent.push(delta);
            return "placed";
          } };
        const lifetime = new AbortController();
        const events: string[] = [];
        const found: unknown[] = [];
        const event = host.trace.event.bind(host.trace);
        let returnedBy: Pick<ReplyRequest, "by" | "run" | "call"> | undefined;
        host.trace.event = record => {
          if (delegated && returnedBy && record.run === returnedBy.run && same(record.agent, returnedBy.by) &&
            record.event.kind === "call_ended") written = record.event.text;
          if (active?.run && active.run === record.run && same(active.agent, record.agent)) {
            events.push(record.event.kind);
            if ((record.event.kind === "tool_started" || record.event.kind === "tool_ended") &&
              ["find", "resolve", "use", "create", "lock"].includes(record.event.callId)) found.push(record.event);
          }
          event(record);
        };
        let child: AuthorityLease | undefined;
        if (live) host.owner!.live = {
          activation: () => ({ lifetime: variant, signal: lifetime.signal }), head: () => undefined,
          actor(run, agent) {
            if (delegated && last && child?.current() && child.run === run && same(child.agent, agent)) {
              return { lease: child, member: { id: agent.id, kind: "stretch", run, agent, tag: at.turn, scope: at,
                generation: child.scope.generation, incarnation: last.incarnation }, approved: () => false,
                observe() { actors++; observed++; return () => { actors--; }; } };
            }
            if (!actor?.current() || !opened || actor.run !== run || !same(agent, actor.agent)) return;
            return { lease: actor, member: { id: agent.id, kind: "lead", run, agent, tag: at.turn, scope: at,
              generation: actor.scope.generation, incarnation: position()!.incarnation }, approved: () => false,
              observe() { actors++; observed++; return () => { actors--; }; } };
          },
        };
        let framed: string | undefined;
        let review: SpeechReply | undefined;
        let approvals = 0;
        if (delegated) {
          // The host can render its own approved fields before entering the tool.
          // Nothing in select supplies template values or unapproved draft bytes.
          const authorize = port.authorize.bind(port);
          port.authorize = async (call, admission, proof) => {
            const decision = await authorize(call, admission, proof);
            if (decision && admission && call.name === "write_reply" && !review) {
              const part = await h.parts.read(at, "prompt", "reply-part");
              const fields = { brief: ask.brief, part: ask.part };
              if (!verifiedDraft || (part ? !part.inForce || part.text !== shipped ||
                Buffer.byteLength(part.text) > limits.documentBytes : variant !== "plain")) return;
              const text = part ? (await h.parts.preview(at, "prompt", "reply-part", part.text, fields)).text?.trim() : ask.brief;
              if (!text || Buffer.byteLength(text) > limits.documentBytes) return;
              framed = text;
              review = { target: writer.key, window: structuredClone(verifiedDraft), admission: hash(admission),
                fields: hash(fields), content: hash(text),
                template: part ? { path: part.path, level: part.level, hash: createHash("sha256").update(part.text).digest("hex") } : null };
              if (variant === "changed") await writeFile(layout, shipped + "\n");
            }
            return decision;
          };
          port.speech = {
            select({ run, agent, call, op }) {
              const a = operations.get(op);
              const g = actor;
              if (!review || !a || review.admission !== hash(a) || !g?.current() || !g.agent || agent !== g.agent.id || call !== "delegate" || run !== g.run ||
                !same(a.work, g.origin) || g.use.kind !== "evidence") return;
              return { reply: review, scope: a.scope, member: { id: agent, kind: "lead", run, agent: g.agent, tag: at.turn, scope: at,
                generation: g.scope.generation, incarnation: position()!.incarnation }, scan: limits.scan, what: "turn",
                root: session, store: g.store, checkpoint: g.checkpoint, work: a.work, basis: a.basis, record: g.use.target,
                current: () => current && g.current() && !(variant === "revoked" && !!written),
                approve(m) {
                  approvals++;
                  return (variant !== "withhold" || approvals === 1) && !!framed && same(m, {
                    target: writer.key, attachments: [], waits: true, content: hash(framed),
                    input: hash({ text: framed, attach: [], wait: true, wake: true, urgent: false, purpose: "part" }) });
                } };
            },
          };
          assigned = async (caller, run, placement) => {
            if (!placement || caller.by.key !== writer.key || caller.by.definition !== writer.key ||
              caller.call !== "delegate" || !same(placement.parent, operations.get(placement.parent.op)) ||
              !same(placement.beats, ask.beats) || placement.part !== ask.part || !actor?.current() ||
              caller.run === actor.run || placement.conversation === lead || !placement.incarnation) throw Error("writer");
            if (placement.completed) {
              if (!written || !same({ ...last, completed: placement.completed }, placement) ||
                !same(returnedBy, caller) || placement.completed.sha256 !== createHash("sha256")
                  .update(variant === "substitute" ? "other" : written).digest("hex")) throw Error("candidate");
            } else if (returnedBy) throw Error("duplicate");
            returnedBy = caller;
            last = placement;
            const spec = { ...input, ...at, agent: caller.by, run: caller.run,
              origin: { ...origin, run: caller.run, conversation: String(placement.conversation) },
              rights: [{ right: "windows.reply", state: "write" }], grant: placement.completed && variant === "replacement" ? "different" : "writer-" + variant,
              access: { ...record, target: { ...target, rev: caller.run } },
              producer: { ...input.producer, session: placement.session, role: "stretch" } };
            const ticket = await controller.enroll(spec);
            return ticket.run(async () => {
              const held = await authority.acquire();
              if (!held) throw Error("writer");
              try {
                if (!placement.completed) child = await authority.acquire();
                return await writers.run(held, run);
              } finally { held.release(); }
            });
          };
        }
        if (variant !== "missing") port.turn = async (turn, signal) => {
          offered++;
          const prior = active;
          if (!prior?.current() || !same(turn.scope, prior.scope) || !same(req, turn.request) ||
            !same(turn.agent, { ...by, id: turn.agent.id }) || runs.has(turn.run) || variant === "deny") return;
          runs.add(turn.run);
          if (variant === "abort") cancel.abort();
          const ticket: ProducerTurnAdmission = {
            current: () => current && !signal.aborted && prior.current(),
            release() { current = false; released++; },
            async enter(actual, play) {
              stalePlay = play;
              if (variant === "stale") current = false;
              if (variant === "replaced") port.turn = async () => undefined;
              lead = (actual.standing ?? actual).conversation;
              opened = variant === "incarnation" ? { ...actual, incarnation: "old" } : actual;
              const work = { ...origin, run: turn.run, conversation: String(lead + Number(variant === "conversation")) };
              const spec = { ...input, ...at, files, agent: variant === "actor" ? by : turn.agent, run: turn.run, origin: work,
                grant: "lead-" + variant, access: { ...record, target: { ...target, rev: turn.run } } };
              if (actual.standing) spec.producer = { ...spec.producer, role: "stretch", session: actual.standing.session };
              const pending = await controller.enroll(spec);
              spec.checkpoint = hash(["absent", pending.scope.path, work]);
              spec.grant = "release-" + variant;
              await under(spec, async s => {
                if (authorized) {
                  if (live) actor = await authority.acquire();
                  const basis = active!.basis;
                  if (scene.length) expect(basis.sources.map(r => r.id)).toEqual(files);
                  const workflow = basis.contracts[0]!;
                  const call = <T>(action: "resolve" | "rebind" | "create" | "bind" | "revise", args: unknown[], fn: () => Promise<T>) =>
                    use.run({ kind: "artifact", action, target: { space: s.path.space, kind: "artifact-call", id: action,
                      rev: s.generation, digest: hash([action, ...args]), ...(standing && { part: "editor" }) } }, fn);
                  if (standing) {
                    const select = async () => {
                      const r = await call("resolve", [workflow], () => h.contracts!.resolve(s, workflow));
                      if (r.status !== "resolved") throw Error(r.status);
                      const base = { work, basis, workflow, contractDigest: r.digest };
                      const selection: Parameters<ContractsApi["rebind"]>[3] = { ...base, comparison: basis.sources[0]!,
                        state: "declared", requirements: [{ use: "plan", state: "pending" }] };
                      const args = ["pick-" + variant, null, selection] as const;
                      const bound = await call("rebind", [...args], () => h.contracts!.rebind(s, ...args));
                      if (!bound.ok) throw Error(bound.status);
                      bindingRev = bound.bindingRev;
                      complete = async () => {
                        const definition = { space: workflow.space, kind: "definition", id: "page", rev: "1", digest: hash([workflow, schema]) };
                        const artifact = "sheet-" + at.turn;
                        const add = { definition, artifact, basis, expectedRev: null, op: "add-" + variant,
                          parts: [{ key: "row", value: "red", sources: basis.sources }] };
                        const made = await call("create", [add], () => h.artifacts!.create(s, add));
                        if (!made.ok) throw Error(made.status);
                        const link = { definition, artifact, basis, expectedRev: made.revision.rev, op: "link-" + variant,
                          bindingRev, selection: { ...base, use: "plan", state: "bound" as const, artifact: made.receipt.changes[0]! } };
                        const linked = await call("bind", [link], () => h.artifacts!.bind(s, link));
                        if (!linked.ok) throw Error(linked.status);
                        bindingRev = linked.affected[0]!.rev;
                        if (variant === "drift") {
                          const revise = { ...add, expectedRev: made.revision.rev, op: "move", parts: [{ key: "row", value: "amber", sources: basis.sources }] };
                          const moved = await call("revise", [revise], () => h.artifacts!.revise(s, revise));
                          if (!moved.ok) throw Error(moved.status);
                        }
                      };
                    };
                    if (variant === "reopen") await select();
                    choose = async (admission, source) => {
                      if (!same(admission.work, work) || !same(source, workflow)) throw Error("forbidden");
                      if (!bindingRev) await select();
                    };
                    await play();
                    if (delegated && variant === "reopen") throw new Error("lost");
                    return;
                  }
                  const resolution = await call("resolve", [workflow], () => h.contracts!.resolve(s, workflow));
                  if (resolution.status !== "resolved") throw new Error(resolution.status);
                  const selection = { work, basis, workflow, contractDigest: resolution.digest, comparison: basis.sources[0]!,
                    state: "empty" as const, proof: basis.sources[0]! };
                  const id = "choice-" + variant;
                  const bound = await call("rebind", [id, null, selection], () => h.contracts!.rebind(s, id, null, selection));
                  if (!bound.ok) throw new Error(bound.status);
                  bindingRev = bound.bindingRev;
                }
                await play();
                if (variant === "reopen") throw new Error("lost");
              });
            },
          };
          if (joint || variant.startsWith("ticket-")) ticket.currentWith = function(pending, writer, bound) {
            if (!this.current() || leases.get(pending) !== prior || writer === bound || !active ||
              leases.get(writer) !== active || leases.get(bound) !== active || active.run !== turn.run ||
              !pending.current() || !writer.current() || !bound.current()) return false;
            seen.turn++;
            if (variant === "ticket-remove") delete this.currentWith;
            if (variant === "ticket-cursor") bound.cursorKey[0] = bound.cursorKey[0]! ^ 1;
            if (variant === "ticket-throw") throw Error("stale");
            return variant !== "ticket-deny";
          };
          return ticket;
        };
        // Real Pi serializer and tool parser. Only the transport peer is offline.
        let omitted = false;
        const explanation = "Let me look.";
        const wire = sdk ? modelRig({ script(sent, index) {
          const messages = bodyOf(sent)[field];
          if (!Array.isArray(messages)) throw Error("messages");
          stages.push("fetch");
          const last = messages.at(-1);
          if (index > 0) {
            if (anthropic && last?.role === "user") {
              for (const block of last.content) if (block.type === "tool_result") stages.push(block.tool_use_id);
            }
            if (responses && last?.type === "function_call_output") stages.push(last.call_id);
            if (last?.role === "tool") stages.push(last.tool_call_id);
          }
          const tool = index === 0 ? chooseTool.pieces[0] : index === 1 ? discover[0]?.pieces[0] : undefined;
          if (anthropic) {
            const events = anthropicTurn(tool ? { text: explanation,
              tool: { id: tool.id, name: tool.call, input: tool.args } } : { text: "Amber" });
            if (tool && index === 1) {
              // Two independently identified reads in one assistant answer.
              const second = anthropicTurn({ tool: { id: "again", name: tool.call, input: tool.args } });
              events.splice(-2, 0, ...second.filter(e => e.index === 0).map(e => ({ ...e, index: 2 })));
            }
            return eventStream(anthropicStream(events));
          }
          if (responses) {
            const output: Record<string, unknown>[] = [{
              type: "message", id: "msg_" + index, role: "assistant", status: "completed",
              content: [{ type: "output_text", text: tool ? explanation : "Amber" }],
            }];
            if (tool) {
              if (index === 1) output.unshift({ type: "reasoning", id: "rs_1", summary: [] });
              output.push({ type: "function_call", id: "fc_" + tool.id, call_id: tool.id, name: tool.call,
                arguments: JSON.stringify(tool.args), status: "completed" });
            }
            return eventStream(anthropicStream([
              ...output.map((item, output_index) => ({ type: "response.output_item.done", output_index, item })),
              { type: "response.completed", response: { id: "resp_" + index, object: "response", status: "completed",
                output, usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } },
            ]));
          }
          return eventStream(chatStream(tool ? [
            chunk({ role: "assistant", content: explanation }), chunk({ tool_calls: [{ index: 0, id: tool.id, type: "function",
              function: { name: tool.call, arguments: JSON.stringify(tool.args) } }] }), chunk({}, "tool_calls"),
          ] : [chunk({ role: "assistant", content: "Amber" }), chunk({}, "stop")]));
        } }) : undefined;
        const connection = await wire?.layer.api.save(user, { provider: anthropic ? "anthropic-compatible" : "openai-compatible",
          auth: "none", name: "Fixture", baseUrl: "https://fixture.invalid/v1", api,
          model: anthropic ? "claude-sonnet-4-5" : "served-model" });
        const h = createHarness(host, { models: {
          agentModel: async () => {
            if (!wire || !connection) return model.agentModel("off");
            const agent = await wire.layer.agentModel({ user, connectionId: connection.id, model: null, effort: "off" });
            return { ...agent, streamFn: (m, context, options) => agent.streamFn(m, context, {
              ...options,
              onPayload(payload, sent) {
                stages.push(sent.api);
                if (omit) {
                  const rows = (payload as Record<string, { role?: string; content?: { text: string }[] }[]>)[field]!;
                  const part = rows[anthropic ? 0 : 1]?.content?.[0];
                  const span = issued!.rendered!.spans[1]!;
                  if (part?.text?.includes(rendered)) {
                    if (responses) {
                      // Keep every byte of the given frame but shift it past the next user item.
                      const next = rows[2];
                      if (next?.role !== "user" || next.content?.[0]?.text !== "") return payload;
                      rows[2] = rows[1]!;
                      rows[1] = next;
                    } else {
                      part.text = part.text.replace(rendered, rendered.slice(0, span.from) + rendered.slice(span.to));
                    }
                    omitted = true;
                  }
                }
                return payload;
              },
              onResponse(response) { stages.push("response:" + response.status); },
            }) };
          },
          models: () => wire ? wire.layer.models(user) : rigModels([model]), ended() {},
        } });
        // Change only what the checkpoint reads, after the real nested dispatch.
        // Both alternate identities belong to the same tool and standing work.
        const read = EvidenceTransaction.prototype.operation;
        const replace = (substitute || variant === "swapped") && spyOn(EvidenceTransaction.prototype, "operation").mockImplementation(
          async function(this: EvidenceTransaction, op) {
            const row = await read.call(this, op);
            if (variant === "swapped") {
              if (row?.answer && op === commits[0]?.receipt.op && authorizations.length === 5) {
                changed = true;
                return { ...row, answer: { ...row.answer, visible: hash("other") } };
              }
              return row;
            }
            if (!changed && nested.length === 2 && row?.parked && carriers.get(op)?.invocation === nested[1]!.parent) {
              const other = await read.call(this, nested[0]!.op);
              if (other) {
                changed = true;
                return variant === "parent" ? { ...row, admission: { ...row.admission, invocation: other.admission.parent! } } :
                  { ...row, parked: { task: other.fact.task } };
              }
            }
            return row;
          });
        const receipt = EvidenceTransaction.prototype.recoveryReceipt;
        const swapped = variant === "receipt" && spyOn(EvidenceTransaction.prototype, "recoveryReceipt").mockImplementation(
          async function(this: EvidenceTransaction, intent) {
            const r = await receipt.call(this, intent);
            if (intent.op !== commits[0]?.receipt.op || authorizations.length !== 5) return r;
            changed = true;
            return { ...r, attempt: "other" };
          });
        try {
          const result = await (variant === "absent" ? h.answer(req, sink, cancel.signal) : under(initial, () => h.answer(req, sink, cancel.signal)));
          expect(offered).toBe(["absent", "missing", "request"].includes(variant) ? 0 : 1);
          expect(released).toBe(["absent", "missing", "request", "deny"].includes(variant) ? 0 : 1);
          expect(actors).toBe(0);
          if (stalePlay) await expect(stalePlay()).rejects.toThrow();
          if (joint && good) {
            expect(seen.grant).toBeGreaterThan(0);
            expect(seen.bound).toBeGreaterThan(0);
            expect(seen.turn).toBeGreaterThan(0);
          }
          if (variant.startsWith("ticket-")) expect(seen.turn).toBeGreaterThan(0);
          if (standing) {
            expect(position()?.key, variant).toBe(by.key);
            if (wire) {
              expect(stages).toEqual(omit ? [api] : [
                api, "fetch", "response:200", "workflow:plan", "workflow:dispatch",
                api, "fetch", "choose", "response:200", "tool_search:plan",
                ...(anthropic ? ["tool_search:plan", "tool_search:dispatch"] : []),
                "tool_search:dispatch",
                api, "fetch", "find", ...(anthropic ? ["again"] : []), "response:200",
              ]);
              expect(omitted).toBe(omit);
              expect(wire.sent.length).toBe(omit ? 0 : 3);
              expect(model.requests).toHaveLength(0);
              expect(operations.size - before).toBe(omit ? 0 : anthropic ? 3 : 2);
              expect(commits).toHaveLength(0);
              if (!omit) {
                expect(bindingRev).not.toBe("");
                expect(observedBrief).toMatchObject({ status: "request-visible", transport: "transport", response: "response",
                  pointers: issued!.pointers, rendered: issued!.rendered, role: "stretch", message: 1, block: 0, messageRole: "user" });
                const receipt = observedBrief!;
                for (const [index, sent] of wire.sent.entries()) {
                  const messages = bodyOf(sent)[field];
                  if (!Array.isArray(messages)) throw Error("messages");
                  if (index > 0 && responses) {
                    expect(messages.slice(index === 1 ? -3 : -4).map(row => row.type)).toEqual([
                      ...(index === 2 ? ["reasoning"] : []), "message", "function_call", "function_call_output",
                    ]);
                    expect(messages.at(-3).content[0].text).toBe(explanation);
                  } else if (index > 0 && anthropic) {
                    expect(messages.at(-2).content[0].text).toBe(explanation);
                    expect(messages.at(-1).content.map((part: { type: string }) => part.type)).toEqual(
                      index === 1 ? ["tool_result"] : ["tool_result", "tool_result"]);
                  } else if (index > 0) {
                    expect(messages.at(-2).content).toBe(explanation);
                  }
                  const part = messages[receipt.message - (anthropic ? 1 : 0)];
                  expect(part?.role).toBe(receipt.messageRole);
                  expect(part.content[receipt.block].type).toBe(responses ? "input_text" : "text");
                  const text = part.content[receipt.block].text;
                  expect(digest(text.slice(receipt.from, receipt.from + rendered.length))).toBe(receipt.rendered.digest);
                  for (const [i, span] of receipt.rendered.spans.entries()) {
                    expect(digest(text.slice(receipt.from + span.from, receipt.from + span.to))).toBe(receipt.pointers[i]!.digest);
                  }
                }
              } else {
                expect(observedBrief).toBeUndefined();
                expect(bindingRev).toBe("");
              }
              continue;
            }
            if (variant === "user-copy" || variant === "changed-block" || variant === "withdrawn-block") {
              expect(replaced).toBe(variant === "changed-block");
              expect(revoked).toBe(variant === "withdrawn-block");
              expect(!!observedBrief).toBe(replaced || revoked);
              expect(model.requests).toHaveLength(replaced || revoked ? 5 : 0);
              if (replaced || revoked) expect(authorizations).toEqual(["tool_use", "tool_use", "artifact_create"]);
              expect(commits).toHaveLength(0);
              expect(result.released).toBe(false);
              continue;
            }
            if (variant === "branch") {
              expect(result.released).toBe(false);
              expect(model.requests).toHaveLength(0);
              expect(sent).toEqual([]);
              continue;
            }
            expect(lead).not.toBe(opened!.conversation);
            if (delegated) {
              expect(actor?.current()).toBe(false);
              expect(review, variant).toBeDefined();
              expect(framed === ask.brief).toBe(variant === "plain");
              if (withheld) {
                const results = model.requests.at(-1)!.messages.filter(m => m.role === "toolResult");
                if (variant === "draft") expect(results.at(-2)).toMatchObject({ toolName: "window_write", isError: false });
                expect(results.at(-1)).toMatchObject({ toolName: "write_reply", isError: true });
                if (variant === "withhold") expect(approvals).toBeGreaterThan(1);
                else expect(approvals, variant).toBe(0);
                expect(events).not.toContain("spoke");
                expect(observed).toBe(1);
                expect(child).toBeUndefined();
                expect(written).toBeUndefined();
                expect(sent).toEqual([]);
                expect(result.released).toBe(false);
                continue;
              }
              expect(approvals).toBeGreaterThan(1);
              expect(child?.current()).toBe(false);
              expect(observed).toBe(2);
              expect(written).toBeDefined();
              expect(!!writerPermits).toBe(good);
              expect(!!placementOf()?.completed).toBe(good || variant === "replacement");
              const response = model.requests[5]!.messages.filter(m => m.role === "toolResult").at(-1);
              expect(response).toMatchObject({ toolName: "write_reply", isError: !good });
              expect(sent).toEqual(good ? [written!] : []);
              expect(result.released).toBe(good);
              if (good) {
                const p = placementOf()!;
                expect(p.completed).toBeDefined();
                expect(result.status).toBe("released");
                expect(result.reply).toBe(written!);
                expect(model.requests).toHaveLength(7);
                expect(p.parent.work.conversation).toBe(String(lead));
                expect(p.parent.scope.turn).toBe(at.turn);
                if (previous) {
                  expect(p.parent.op).not.toBe(previous.placement.parent.op);
                  expect(p.parent.invocation).not.toBe(previous.placement.parent.invocation);
                  expect(child!.run).not.toBe(previous.run);
                  expect(p.session).toBe(previous.placement.session);
                  expect(p.incarnation).toBe(previous.placement.incarnation);
                  expect(p.conversation).toBe(previous.placement.conversation);
                  expect(JSON.stringify(model.requests[4]!.messages)).toContain(previous.text);
                }
                previous = { placement: p, text: written!, run: returnedBy!.run };
                if (variant !== "plain") sessions.push(opened!);
              }
              continue;
            }
            expect(observed, variant).toBe(1);
            expect(actor?.current()).toBe(false);
            const outputs = (index: number) => model.requests[index]!.messages.filter(m => m.role === "toolResult");
            expect(outputs(1).at(-1)).toMatchObject({ toolName: "workflow", isError: false });
            if (outline) {
              expect(prompt).toEqual(KIT_SEED.prompts[0]!.messages);
              expect(observedBrief).toMatchObject({ form: "pointer", transport: "unknown", response: "unknown",
                scope: { turn: at.turn }, lead: opened!, pointers: issued!.pointers });
              expect(observedBrief!.entry).toBeGreaterThan(0);
              expect(observedBrief!.contribution).toBeGreaterThanOrEqual(0);
              expect(model.requests[0]!.messages[observedBrief!.message]?.role).toBe("user");
              expect(JSON.stringify(found)).not.toContain(observedBrief!.request);
              const sequence = (name: string) => ["tool_use", "tool_use", name, name, "tool_use"];
              expect(authorizations, variant).toEqual([...sequence("artifact_create"), ...good ? sequence("artifact_lock") : []]);
              expect(commits.map(c => c.action)).toEqual(good ? ["create", "lock"] : ["create"]);
              expect(outputs(2).at(-1)).toMatchObject({ toolName: "tool_search", isError: false });
              expect(found.slice(6)).toMatchObject(commits.flatMap(({ action }) => [
                { kind: "tool_started", tool: "artifact_" + action, callId: action, via: "tool_use", args: {} },
                { kind: "tool_ended", tool: "artifact_" + action, callId: action, result: { content: [] } },
              ]));
              for (const { receipt } of commits) {
                const child = operations.get(receipt.op)!;
                expect(receipt).toMatchObject({ index: 0, state: "committed", attempt: variant });
                expect(child.intents[0]!.target).toBe(receipt.destinationRef!.id);
                expect([...carriers.values()].find(a => a.invocation === child.parent)?.intents).toEqual([]);
              }
              const made = commits[0]!.revision;
              const returned = outputs(5).at(-1);
              expect(JSON.stringify(found)).not.toContain(made.rev);
              expect(returned, variant).toMatchObject({ toolName: "tool_use", toolCallId: "create", isError: !good });
              if (!good) {
                if (variant === "swapped" || variant === "receipt") expect(changed).toBe(true);
                if (variant === "withdrawn") expect(withheldOp === commits[0]!.receipt.op).toBe(true);
                expect(JSON.stringify(model.requests[5]!.messages)).not.toContain(made.rev);
                expect(model.requests).toHaveLength(6);
                continue;
              }
              expect(model.requests).toHaveLength(7);
              expect(outputs(0)).toHaveLength(first ? 0 : 6);
              expect(outputs(5)).toHaveLength(first ? 5 : 11);
              expect(outputs(6)).toHaveLength(first ? 6 : 12);
              const created = resultOf(model.requests[5]!, "create").revision;
              expect(created).toMatchObject({ rev: made.rev, digest: made.contentDigest, parts: made.parts });
              expect(made.parts.every(p => p.kind === "window-part")).toBe(true);
              expect(created.parts.map((p: Ref) => p.part)).toEqual(["end", "b01", "b02"]);
              const locked = resultOf(model.requests[6]!, "lock").attestation;
              expect(locked).toMatchObject({ kind: "lock", artifact: { rev: created.rev, digest: created.digest } });
              sessions.push(opened!);
              continue;
            }
            expect(outputs(2).at(-1)).toMatchObject({ toolName: "workflow", isError: true });
            expect(JSON.stringify(outputs(2).at(-1))).toContain("missing");
            if (good || substitute) {
              expect(outputs(3).at(-1)).toMatchObject({ toolName: "workflow", isError: false });
              expect(outputs(4).at(-1)).toMatchObject({ toolName: "tool_search", isError: false });
              expect(JSON.stringify(outputs(4).at(-1))).toContain(check.name);
              expect(outputs(5).at(-1)).toMatchObject({ toolName: "tool_use", toolCallId: "resolve", isError: false });
              expect(JSON.stringify(outputs(5).at(-1))).toContain("contractDigest");
              expect(carriers.size).toBe(2);
              expect(nested.map(n => n.parent)).toEqual([...carriers.values()].map(c => c.invocation));
              expect(new Set([...carriers.values(), ...nested].map(a => a.invocation)).size).toBe(4);
              expect(new Set([...carriers.values(), ...nested].map(a => a.op)).size).toBe(4);
              expect(found).toMatchObject([
                { kind: "tool_started", tool: "tool_search", callId: "find" },
                { kind: "tool_ended", tool: "tool_search", callId: "find", clean: true },
                { kind: "tool_started", tool: check.name, callId: "resolve", via: "tool_use" },
                { kind: "tool_ended", tool: check.name, callId: "resolve", clean: true },
                { kind: "tool_started", tool: check.name, callId: "use", via: "tool_use", args: {} },
                { kind: "tool_ended", tool: check.name, callId: "use", clean: !substitute, result: { content: [] } },
              ]);
              const bindings = outputs(6).at(-1);
              expect(bindings).toMatchObject({ toolName: "tool_use", toolCallId: "use", isError: substitute });
              if (substitute) {
                expect(changed).toBe(true);
                expect(JSON.stringify(bindings)).toContain("forbidden");
                expect(JSON.stringify(bindings)).not.toContain(bindingRev);
                continue;
              }
              expect(JSON.stringify(bindings)).toContain(bindingRev);
              expect(events.filter(e => e === "workflow")).toHaveLength(2);
              expect(model.requests).toHaveLength(10);
              expect(outputs(0)).toHaveLength(first ? 0 : 9);
              expect(outputs(9)).toHaveLength(first ? 9 : 18);
              for (const a of [...operations.values()].slice(before)) expect(a.work.conversation).toBe(String(lead));
              expect(result).toMatchObject({ status: "released", released: true, reply: "amber" });
              expect(sent).toEqual(["amber"]);
              sessions.push(opened!);
            } else {
              expect(result.released).toBe(false);
              expect(sent).toEqual([]);
              expect(events.filter(e => e === "workflow")).toHaveLength(1);
              if (variant === "stop" || variant === "file" || variant === "withdraw") expect(result.status).toBe("stopped");
              if (variant === "drift") expect(JSON.stringify(outputs(3).at(-1))).toContain("stale");
              if (variant === "pending") expect(outputs(3).at(-1)).toMatchObject({ toolName: "window_write", isError: true });
            }
            continue;
          }
          if (candidates) {
            expect(generated).toBeDefined();
            expect(checked.length).toBeGreaterThan(0);
            expect(new Set(checked).size).toBe(checked.length);
            expect(new Set(checked.map(c => c.names)).size).toBe(checked.length);
            for (const copy of checked) expect(copy).toEqual({ form: "message", final: true, names: [],
              lead: opened!.conversation, sha256: createHash("sha256").update(generated!).digest("hex") });
            expect(withdrawn).toBe(variant === "withdraw");
            if (!good) expect(sent).toEqual([]);
            expect(substituted).toBe(replaceOnField);
            expect(seen.fault).toBe(variant.startsWith("joint-"));
            expect(!!approvedEffect).toBe(good || withdrawn || replaceOnField || seen.fault);
          }
          if (good) {
            const reply = generated ?? (manual ? "amber" : "Amber");
            expect(result).toMatchObject({ status: "released", released: true, reply });
            expect(observed).toBe(live ? 1 : 0);
            if (live) expect(actor?.current()).toBe(false);
            expect(events[0]).toBe("run_started");
            expect(events).toContain("call_started");
            expect(events.at(-1)).toBe("run_ended");
            expect(operations.size - before).toBe(manual ? 3 : 0);
            expect(model.requests).toHaveLength(manual ? 4 : 1);
            if (manual) {
              const results = (index: number) => model.requests[index]!.messages.filter(m => m.role === "toolResult");
              // Reopening the same conversation with no carry starts this
              // request without any answer from the previous turn.
              expect(results(0)).toHaveLength(0);
              for (const [i, step] of script.entries()) {
                const next = results(i + 1);
                expect(next).toHaveLength(i + 1);
                expect(next.at(-1)).toMatchObject({ toolName: step.pieces[0]!.call, isError: false });
              }
              for (const admission of [...operations.values()].slice(before)) {
                expect(admission.work.conversation).toBe(String(opened!.conversation));
                expect(admission.scope.turn).toBe(at.turn);
                expect(admission.work.attempt).toBe(variant);
              }
            }
            expect(sent).toEqual([reply]);
            expect(opened!.firstEntry).toBeGreaterThan(0);
            sessions.push(opened!);
          } else {
            expect(result.released).toBe(false);
            expect(changed).toBe(late);
            expect(model.requests).toHaveLength(variant === "dispatch" ? 3 : authorized ? 1 : 0);
            expect(sent).toEqual([]);
            expect(observed).toBe(authorized ? 1 : 0);
            if (!authorized) expect(proofs.size).toBe(0);
          }
        } finally {
          if (replace) replace.mockRestore();
          if (swapped) swapped.mockRestore();
          lifetime.abort();
          await h.close();
          if (wire) {
            wire.sent.length = 0;
            await wire.done();
          }
          await host.close();
        }
      }
      if (standing && !sdk) {
        expect(sessions).toHaveLength(2);
        expect(sessions[0]!.standing).toEqual(sessions[1]!.standing);
        expect(sessions[0]!.turnId).not.toBe(sessions[1]!.turnId);
      }
      if (candidates) {
        expect(sessions).toHaveLength(2);
        expect(sessions[1]!.conversation).toBe(sessions[0]!.conversation);
        expect(sessions[1]!.incarnation).toBe(sessions[0]!.incarnation);
        expect(decisions.size).toBe(7);
      }
      if (mode === "fresh SQLite") {
        expect(runs.size).toBe(3);
        expect(new Set(sessions.map(s => s.turnId)).size).toBe(3);
        expect(new Set(sessions.map(s => s.incarnation)).size).toBe(1);
        expect(sessions[1]!.conversation).toBe(sessions[0]!.conversation);
        expect(sessions[2]!.conversation).not.toBe(sessions[0]!.conversation);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
    return;
  }
  if (mode === "registration SQLite") {
    try {
      for (const fault of ["missing", "malformed", "absent", "changed"]) {
        const { host, under } = await open();
        try {
          const port = host.authority!.producer!;
          const facet = port.contractTools!;
          if (fault === "missing" || fault === "malformed") {
            if (fault === "missing") Reflect.deleteProperty(facet, "registration");
            else Object.assign(facet, { registration: { ...registration, policy: { ...registration.policy,
              window_write: { lane: "book", actions: [] } } } });
            expect(() => createHarness(host)).toThrow("forbidden");
            continue;
          }
          if (fault === "absent") Reflect.deleteProperty(port, "contractTools");
          const model = scriptedModel([]);
          const ids = [run, by.id];
          const h = createHarness(host, { ids: () => ids.shift() ?? crypto.randomUUID(), models: {
            agentModel: async () => model.agentModel("off"), models: () => rigModels([model]), ended() {},
          } });
          try {
            if (fault === "changed") registration.rights.window = "";
            const prompt = KIT_SEED.prompts[0]!.messages;
            await host.givePrompt(where, { messages: prompt }, null);
            await under(input, async () => {
              const sent: string[] = [];
              const answer = await h.answer({ scope: where, parent: null, lead: by.definition, kind: "new", prompt,
                briefing: [], carry: "nothing", since: [] }, {
                progress() {}, finish() {}, error() {}, content(text) { sent.push(text); },
                async accepted(_, __, delta) { sent.push(delta); return "placed"; },
              }, new AbortController().signal);
              expect(answer).toMatchObject({ status: "failed", released: false });
              expect(model.requests).toHaveLength(0);
              expect(sent).toEqual([]);
            });
          } finally { await h.close(); }
        } finally { await host.close(); }
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
    return;
  }
  const { host, under } = await open();
  const seats = new Seats(disk ? host.durable : undefined, host.log, settings);
  seats.settingsOf = async () => settings;
  const replies = stockReply(host);
  const mount = mountContracts(host, seats, () => false, { line: () => lineOf(() => []) }, replies);
  const { producer } = stockProducer(host, () => false, mount.destination);
  mount.connect(createStockEvidence({ env: host, seats, producer, settings: () => settings }));
  const root = await seats.hold(where, settings);
  const { seat } = root;
  const placed: string[] = [];
  const sink: ReplySink = { progress() {}, finish() {}, error() {}, content() { throw new Error("legacy"); },
    async accepted(part, span, delta) {
      expect(span).toEqual({ from: 0, to: delta.length });
      expect(part.run).toBe(run);
      original = part.decision.receipt;
      placed.push(delta);
      if (lose) throw new Error("lost");
      return "placed";
    } };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    root.release();
    await mount.stock.close();
    mount.windows.close();
    await seats.close();
    await host.close();
  };
  try {
    await host.givePrompt(where, { messages: KIT_SEED.prompts[0]!.messages }, null);
    await host.givePrompt(to, { messages: KIT_SEED.prompts[1]!.messages }, where.turn);
    const store = new PiSessionStore({ seats, port: host.durable!, files: host.files, store: host.store, log: host.log,
      ids: () => crypto.randomUUID(), now: host.clock.now, settings: () => settings });
    const loaded = await store.read(where, { seat });
    const { conversationId: conversation } = await store.beginTurn(seat, where, { kind: "new", parent: null, lead: by.definition,
      continued: false, resuming: false, legacyLog: loaded.log });
    lead = conversation;
    await seat.harness.commit(async tx => {
      await tx.appendEntry(conversation, { kind: "rph.input", model: [{ role: "user", content: "day", timestamp: 1 }] });
    }, seat.own);
    const initial = await controller.enroll({ ...input, grant: "initial" });
    input.checkpoint = hash(["absent", initial.scope.path, work]);
    const mark = await under(input, async s => {
      const basis = active!.basis;
      const workflow = basis.contracts[0]!;
      const call = <T>(method: "resolve" | "rebind", args: unknown[], fn: () => Promise<T>) =>
        use.run({ kind: "artifact", action: method, target: artifactTarget(s.path.space, s.generation, method, args) }, fn);
      const resolution = await call("resolve", [workflow], () => mount.stock.contracts.resolve(s, workflow));
      if (resolution.status !== "resolved") throw new Error(resolution.status);
      const selection = { work, basis, workflow, contractDigest: resolution.digest, comparison: basis.sources[0]!,
        state: "empty" as const, proof: basis.sources[0]! };
      const bound = await call("rebind", ["choose", null, selection], () => mount.stock.contracts.rebind(s, "choose", null, selection));
      if (!bound.ok) throw new Error(bound.status);
      bindingRev = bound.bindingRev;
      await withAuthority(host, s, record, async binding => {
        const { options, auth } = mount.windows.bound(binding, undefined, undefined, seat);
        const saved = await seat.harness.commit(tx => transact({ ...options, async authorize() { return true; }, async settle() { return true; } },
          { tx, seat, scope: s, auth }, { op: "outline", expected: null, index: 0, sources: [],
            action: { kind: "make", name: "outline", by, made: { life: "turn", parts: [{ name: "start", text: "north" }] } } }), seat.own);
        proofs.set(hash(saved.cut.ref), saved.cut.ref);
        const view = await mount.windows.page(s, "outline", saved.cut.ref.rev, "parts", {});
        for (const row of view.items) if (row.section === "parts") proofs.set(hash(row.detail), row.detail);
      });
      const draft = replies.reply(where);
      expect(draft).toBe(mount.windows.run(where).reply());
      const caller = { by, run };
      await replies.change(where, caller, "make");
      await replies.change(where, caller, "write", "one", { text: "blue" });
      await replies.change(where, { by: writer, run }, "write", "two", { text: "bay" });
      expect(draft.part("two")?.by).toEqual(writer);
      expect(() => draft.write("one", "hidden", by)).toThrow();
      const send = (text: string, names: string[], final: boolean) => replies.release(where, {
        ...caller, seat, sink, text, names, final, lead, form: "narrator", joiner: "\n", current: () => true });
      const ctx: ToolCtx = { scope: where, agent: by, run, callId: "edit", signal: new AbortController().signal, onUpdate() {} };
      const tools: ReplyWork = {
        async edit(call) {
          await replies.change(where, { ...caller, call: ctx.callId }, "edit", call.part, { text: call.text! });
          return { content: [] };
        },
        async release(call) { await send(draft.part(call.through!)!.text, [call.through!], false); return { content: [] }; },
        async write() { throw new Error("unexpected"); },
      };
      switchUse = true;
      await expect(replies.change(where, caller, "edit", "one", { text: "red" })).rejects.toThrow();
      switchUse = substituted = false;
      await replies.refresh(where);
      expect(draft.part("one")?.text).toBe("blue");
      await replyEdit(tools, undefined).run({ part: "one", text: "green" }, ctx);
      expect(draft.joined("\n")).toBe("green\nbay");
      await expect(send("wrong", ["one"], false)).rejects.toThrow();
      readable = false;
      expect(() => draft.parts()).toThrow();
      await expect(send("green", ["one"], false)).rejects.toThrow();
      readable = true;
      await replies.refresh(where);
      await expect(replies.release(where, { ...caller, seat, sink, lead: lead + 1, text: "green", names: ["one"], final: false,
        form: "narrator", joiner: "\n", current: () => true })).rejects.toThrow();
      expect(placed).toEqual([]);
      if (!disk) {
        const seen: ReplyReleaseCandidate[] = [];
        const sha = (value: string) => createHash("sha256").update(value).digest("hex");
        approve = (_, request, __, candidate) => {
          if (!candidate) return request.action !== "release";
          const { form, final, names, sha256, lead, writer, file } = candidate;
          expect(hash([form, final, names, sha256, lead, writer, file])).toBe(request.digest);
          seen.push(candidate);
          return form === "narrator" && names.length === 1 && (final
            ? names[0] === "two" && sha256 === sha("\nbay") : names[0] === "one" && sha256 === sha("green"));
        };
        const whole = { ...caller, seat, sink, lead, names: [], final: true, joiner: "\n", current: () => true };
        const read = await host.files.read(where, input.files[0]!);
        if (read.status !== "read") throw new Error(read.status);
        const file = { path: read.path, hash: read.hash };
        await expect(replies.release(where, { ...whole, form: "file", file, text: read.text })).rejects.toThrow();
        expect(seen.at(-1)).toEqual({ form: "file", final: true, names: [], lead, file, sha256: sha(read.text) });
        expect(Reflect.set(seen[0]!.file!, "path", "other")).toBe(false);
        const conversation = await seat.conversation("writer", seat.own);
        await expect(replies.release(where, { ...whole, by: writer, writer: conversation, form: "narrator-live", text: "bay" })).rejects.toThrow();
        expect(seen.at(-1)).toEqual({ form: "narrator-live", final: true, names: [], lead, writer: conversation, sha256: sha("bay") });
        await expect(send("green\nbay", ["one", "two"], true)).rejects.toThrow();
        expect(seen.at(-1)).toEqual({ form: "narrator", final: true, names: ["one", "two"], lead, sha256: sha("green\nbay") });
        await expect(replies.release(where, { ...whole, form: "message", text: "a".repeat(limits.documentBytes + 1) })).rejects.toThrow();
        expect(seen).toHaveLength(3);
        expect(placed).toEqual([]);
      }
      await replyRelease(tools, undefined).run({ through: "one" }, { ...ctx, callId: "first" });
      expect(draft.isReleased("one")).toBe(true);
      await expect(replies.change(where, caller, "edit", "one", { text: "wrong" })).rejects.toThrow();
      lose = !toolsTurn && mode !== "reopened SQLite";
      if (lose) {
        if (mode === "revoked SQLite") {
          await expect(send("\nbay", ["two"], true)).rejects.toThrow();
          expect(readable).toBe(false);
          expect(placed).toEqual(["green"]);
          readable = true;
        } else await expect(send("\nbay", ["two"], true)).rejects.toThrow("lost");
        await expect(send("\nbay", ["two"], true)).rejects.toThrow();
        const recovered = await replies.refresh(where);
        expect(recovered.value.pending).toBeTruthy();
        expect(recovered.placement?.cut.state).toBe("unresolved");
        expect(recovered.placement?.receipt).toEqual(original);
        return;
      }
      const { cut: mark } = await send("\nbay", ["two"], true);
      expect(mark.state).toBe("complete");
      expect(draft.released).toBe(true);
      await expect(send("\nbay", ["two"], true)).rejects.toThrow();
      return mark;
    });
    expect(placed).toEqual(mode === "revoked SQLite" ? ["green"] : ["green", "\nbay"]);
    if (!disk) return;
    await close();
    const next = await open();
    if (!mark) {
      const reopened = new Seats(next.host.durable, next.host.log, settings);
      reopened.settingsOf = async () => settings;
      const owner = stockReply(next.host);
      const attached = mountContracts(next.host, reopened, () => false, { line: () => lineOf(() => []) }, owner);
      const { producer } = stockProducer(next.host, () => false, attached.destination);
      attached.connect(createStockEvidence({ env: next.host, seats: reopened, producer, settings: () => settings }));
      try {
        await next.under(input, async () => {
          const { placement } = await owner.refresh(where);
          expect(placement?.cut.state).toBe("unresolved");
          expect(placement?.receipt).toEqual(original);
          await expect(owner.change(where, { by, run }, "make")).rejects.toThrow();
          expect(placed).toHaveLength(mode === "revoked SQLite" ? 1 : 2);
        });
        expect((await owner.carry(where, to)).carried).toEqual([]);
      } finally {
        await attached.stock.close();
        attached.windows.close();
        await reopened.close();
        await next.host.close();
      }
      return;
    }
    next.host.authority!.seat = owner => owner.user === user && owner.chat === chat ? {
      check: key => key.conversation === lead && active?.current() ? "owned" : "unknown",
      interrupted: () => false,
    } : undefined;
    const model = scriptedModel([
      ...toolsTurn ? script : [],
      { pieces: [{ text: "Amber" }] },
    ]);
    const ids = [run, by.id];
    const h = createHarness(next.host, { ids: () => ids.shift() ?? crypto.randomUUID(), models: {
      agentModel: async () => model.agentModel("off"), models: () => rigModels([model]), ended() {},
    } });
    try {
      const plan = { cut: mark, names: ["outline"] };
      expect((await h.windows.carry(where, to, { ...plan, cut: { ...mark, high: "42" } })).carried).toEqual([]);
      expect((await h.windows.carry(where, to, { ...plan, cut: { ...mark, sessions: [] } })).carried).toEqual([]);
      expect((await h.windows.carry(where, to, { ...plan, names: ["reply"] })).carried).toEqual([]);
      expect((await h.windows.carry(where, to, toolsTurn ? { names: plan.names } : plan)).carried).toEqual(["outline"]);
      expect((await h.windows.carry(where, to, toolsTurn ? { names: plan.names } : plan)).carried).toEqual(["outline"]);
      await next.under({ ...input, ...to, grant: "destination-reader" }, async () => {
        expect((await h.windows.read(to, "outline"))?.parts[0]?.versions[0]?.text).toBe("north");
        expect(await h.windows.read(to, "reply")).toBeUndefined();
      });
      const turn = { ...input, ...to, grant: "turn", origin: { ...work, conversation: String(lead) } };
      const start = await controller.enroll(turn);
      turn.checkpoint = hash(["absent", start.scope.path, turn.origin]);
      turn.grant = "release";
      await next.under(turn, async s => {
        const basis = active!.basis;
        const workflow = basis.contracts[0]!;
        const call = <T>(method: "resolve" | "rebind", args: unknown[], fn: () => Promise<T>) =>
          use.run({ kind: "artifact", action: method, target: artifactTarget(s.path.space, s.generation, method, args) }, fn);
        const resolution = await call("resolve", [workflow], () => h.contracts!.resolve(s, workflow));
        if (resolution.status !== "resolved") throw new Error(resolution.status);
        const selection = { work: turn.origin, basis, workflow, contractDigest: resolution.digest, comparison: basis.sources[0]!,
          state: "empty" as const, proof: basis.sources[0]! };
        const bound = await call("rebind", ["choice", null, selection], () => h.contracts!.rebind(s, "choice", null, selection));
        if (!bound.ok) throw new Error(bound.status);
        bindingRev = bound.bindingRev;
        const answer = await h.answer({ scope: to, parent: where.turn, lead: by.definition, kind: "new", prompt: KIT_SEED.prompts[1]!.messages,
          briefing: [], carry: "nothing", since: [] }, sink, new AbortController().signal);
        expect(answer).toMatchObject({ status: "released", released: true });
        expect(placed).toHaveLength(3);
        if (toolsTurn) {
          expect(operations.size).toBe(3);
          expect(answer).toMatchObject({ reply: "amber", form: "narrator" });
        }
      });
    } finally { await h.close(); await next.host.close(); }
  } finally { await close(); await rm(dir, { recursive: true, force: true }); }
});

test("an ordinary harness in memory keeps the existing reply sink", async () => {
  const dir = await mkdtemp(join(tmpdir(), "plain-"));
  const scope = KIT_SEED.scope;
  try {
    await layFolderSeed(KIT_SEED, dir);
    await writeFile(join(dir, "files", "config.yml"), "reply:\n  form: two-step\n");
    const host = await createFolderHost({ dir, user: scope.user, durable: false, clock: new FakeClock() });
    const model = scriptedModel([{ pieces: [{ text: "Amber" }] }]);
    const h = createHarness(host, { models: {
      agentModel: async () => model.agentModel("off"), models: () => rigModels([model]), ended() {},
    } });
    try {
      const sent: string[] = [];
      const prompt = KIT_SEED.prompts[0]!.messages;
      await host.givePrompt(scope, { messages: prompt }, null);
      const answer = await h.answer({ scope, parent: null, lead: "kit-keeper", kind: "new", prompt,
        briefing: [], carry: "nothing", since: [] }, {
        progress() {}, finish() {}, error() {}, content(text) { sent.push(text); },
        async accepted() { throw new Error("unexpected"); },
      }, new AbortController().signal);
      expect(answer.status).toBe("released");
      expect(sent.join("")).toBe("Amber");
    } finally { await h.close(); await host.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
