// §5.contracts, §5.recovery. Invented operations over the folder host and Pi Durable.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { createArtifactService } from "../../src/artifacts/service";
import { type Authority, pins } from "../../src/artifacts/store";
import { hash } from "../../src/artifacts/declarations";
import { loadGuidance } from "../../src/files";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AuthorityLease, AuthorityLimits, AuthorityUse, ContractsPort, EffectIntent, FenceDecision, Ref, StockTraceRecord, TrustedRunScope, WorkEvent, WorkLimits,
} from "../../src/contract";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { digest, inventory, same, sameScope, withAuthority } from "../../src/harness/authority";
import { createFolderHost, type FolderController, type FolderEnrollment, type FolderHost } from "../../src/hosts/folder";
import { folderReceipt } from "../../src/hosts/folder/authority-receipts";
import { journal } from "../../src/hosts/folder/authority-fences";
import { KIT_SEED } from "../../src/testing/kit/seed";
import { layFolderSeed } from "./folder-kit";

const { user, chat, session, turn } = KIT_SEED.scope;
const target: Ref = { space: "space", id: "item", rev: "v1", kind: "item", digest: "d1" };
const use = { kind: "summary", target } as const satisfies AuthorityUse;
const key = randomBytes(32);
const limits: AuthorityLimits = {
  rows: 5, bytes: 4096, scan: 32, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 8192,
  pieces: 8, observers: 4, graph: 20, inputBytes: 1024, minCheckMs: 100, maxCheckMs: 500, retryMs: 500,
};
function request(grant = "g"): FolderEnrollment & { chat: string } {
  return {
    user, chat, session, root: session, space: "space", principal: "reader", generation: "g1", grant,
    revision: "r1", expires: 500, checkpoint: "check", origin: { root: { ...target, kind: "request" } },
    files: [], workflows: [], access: use,
  };
}
let dir: string;
let now: number;
let held: boolean;
let files: string[];
let piPending: (() => Promise<boolean>) | undefined;
let piReceipt: ReturnType<typeof folderReceipt> | undefined;
let controller: FolderController;
let host: FolderHost;
async function open(durable: boolean | "read" = true, users: string | string[] = user) {
  host = await createFolderHost({
    dir, user: users, durable,
    clock: { now: () => now, setTimeout: () => undefined, clearTimeout() {} },
    authority: {
      key, connect(c) { controller = c; },
      registry: () => ({ rev: "registry1", actions: ["save"], roles: [], predicates: [] }),
      limits: () => limits,
      async hold() { return { current: () => held, release() {} }; },
      async receipt(...args) { return piReceipt?.(...args); },
      async inventory(_, found) {
        files = [...found];
        if (await piPending?.()) return;
        return { current: () => held, release() {} };
      },
    },
  });
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "authority-"));
  now = 1;
  piPending = undefined;
  piReceipt = undefined;
  held = true;
  await layFolderSeed(KIT_SEED, dir);
  await open();
});
afterEach(async () => {
  try { await host?.close(); } finally { await rm(dir, { recursive: true, force: true }); }
});

test("ordinary folder construction remains standalone and observers cannot enroll", async () => {
  await host.close();
  host = await createFolderHost({ dir, user });
  expect(host.authority).toBeUndefined();
  expect((await host.files.read(KIT_SEED.scope, "@global/TURN.md")).status).toBe("read");
  await host.close();
  await open("read");
  await expect(controller.enroll(request())).rejects.toThrow();
  expect(await host.authority!.acquire()).toBeUndefined();
  await host.close();
  await open(true, [user, "other"]);
  await expect(controller.enroll(request())).rejects.toThrow();
  await expect(controller.enroll({ ...request(), user: "other" })).rejects.toThrow();
});

test("admission is private, validates depth, revision and actor, and cannot escape a call", async () => {
  const grant = await controller.enroll(request());
  expect(await host.authority!.acquire()).toBeUndefined();
  await expect(withAuthority(host, grant.scope, use, async () => true)).rejects.toThrow();
  const lease = await grant.run(async s => {
    for (const invalid of [{ ...s, principal: "other" }, { ...s, generation: "g2" }, { ...s, chat: "else" }]) {
      await expect(withAuthority(host, invalid, use, async () => true)).rejects.toThrow();
    }
    await expect(withAuthority(host, s, { kind: "detail", target }, async () => true)).rejects.toThrow();
    await expect(withAuthority(host, s, { kind: "summary", target: { ...target, rev: "v2" } }, async () => true)).rejects.toThrow();
    const captured = await host.authority!.acquire();
    await withAuthority(host, s, use, async binding => {
      expect(binding.current()).toBe(true);
      expect(binding.lease.actor).toBe("reader");
      held = false;
      expect(binding.current()).toBe(false);
      held = true;
      expect(binding.current()).toBe(false);
    });
    return captured;
  });
  expect(lease?.current()).toBe(false);
  lease?.release();
});

test("chatless roots are explicit, concurrent, independently revocable and stable on reopening", async () => {
  const job = (root: string): FolderEnrollment => ({ ...request(), chat: undefined, turn: undefined, root, session: "nested" });
  const missing = job("one");
  Reflect.deleteProperty(missing, "chat");
  await expect(controller.enroll(missing)).rejects.toThrow();
  await expect(controller.enroll(job(""))).rejects.toThrow();
  const a = await controller.enroll(job("one"));
  const b = await controller.enroll(job("two"));
  expect(a.store).not.toBe(b.store);
  async function read(s: TrustedRunScope) {
    return withAuthority(host, s, use, async ({ lease }) => {
      expect(Object.hasOwn(lease.scope, "chat")).toBe(true);
      return [lease.root, lease.store, digest([...lease.cursorKey])];
    });
  }
  const [one, two] = await Promise.all([a.run(read), b.run(read)]);
  expect(one.slice(0, 2)).toEqual(["one", a.store]);
  expect(two.slice(0, 2)).toEqual(["two", b.store]);
  expect(one[2]).not.toBe(two[2]);
  await a.run(async () => {
    const lease = await host.authority!.acquire();
    await a.revoke();
    expect(lease?.current()).toBe(false);
    lease?.release();
  });
  await host.close();
  await open();
  await expect(controller.enroll(job("one"))).rejects.toThrow();
  expect(await (await controller.enroll(job("two"))).run(read)).toEqual(two);
  const changed = await controller.enroll({ ...job("one"), generation: "g2" });
  await changed.run(async s => {
    expect(s.generation).toBe("g2");
    now = 500;
    expect(await host.authority!.acquire()).toBeUndefined();
  });
  await expect(changed.run(read)).rejects.toThrow();
});

test("real files, workflows, durable grant integrity and the active branch are checked again", async () => {
  await expect(controller.enroll({ ...request(), turn })).rejects.toThrow();
  await host.givePrompt(KIT_SEED.scope, { messages: [] });
  const spec = { ...request(), turn, files: ["@global/TURN.md"], workflows: ["kit-night-watch"] };
  const grant = await controller.enroll(spec);
  expect(grant.basis.contracts[0].id).toBe("kit-night-watch");
  await grant.run(async scope => {
    const resolved = await host.evidence!.resolve(scope, grant.basis.sources, scope.principal);
    expect(resolved.status).toBe("resolved");
    expect((await host.evidence!.resolve(scope, grant.basis.sources, "other")).status).toBe("forbidden");
    expect((await host.evidence!.validate(scope, { ...grant.basis, sources: [] })).status).toBe("forbidden");
    const held = await host.authority!.acquire();
    await writeFile(join(dir, "files", "TURN.md"), "x");
    expect((await host.evidence!.validate(scope, grant.basis)).status).toBe("forbidden");
    expect(held?.current()).toBe(false);
    held?.release();
    expect(await host.authority!.acquire()).toBeUndefined();
  });
  const next = await controller.enroll({ ...request("next"), turn });
  await host.turnLeft(KIT_SEED.scope);
  await expect(next.run(async () => true)).rejects.toThrow();
  const altered = await controller.enroll(request("altered"));
  const keys = await host.store.list({ user }, "authority/grants/");
  for (const key of keys) await host.store.set({ user }, key, { body: "{}", mac: "wrong" });
  await expect(altered.run(async () => true)).rejects.toThrow();
});

test("private owner press binds complete arguments and requires admission before effect", async () => {
  const command = { kind: "command", action: "say", op: "o1", target: { ...target, id: "run" } } as const;
  const grant = await controller.enroll({ ...request(), run: "run", access: command });
  const control = { op: "o1", expectedRev: "v1", epoch: "g1", run: "run" };
  const variant = { kind: "say", run: "run", text: "x" } as const;
  await expect(grant.run(async () => true)).rejects.toThrow();
  await expect(grant.press({ ...variant, run: "wrong" }, control, async () => true)).rejects.toThrow();
  const original = await grant.press(variant, control, async candidate => {
    await withAuthority(host, candidate.scope, command, async binding => {
      expect(await binding.authorize(candidate, "effect")).toBe(false);
      expect(await binding.authorize(candidate, "admission")).toBe(true);
      expect(await host.owner!.authorize({ ...candidate, variant: { ...variant, text: "y" } }, "effect")).toBe(false);
      expect(await binding.authorize(candidate, "effect")).toBe(true);
      held = false;
      expect(await binding.authorize(candidate, "effect")).toBe(false);
      held = true;
    });
    return candidate;
  });
  expect(await host.owner!.authorize(original, "admission")).toBe(false);
  await expect(grant.press({ ...variant, text: "z" }, control, async () => true)).rejects.toThrow();
});

test("effective agent definition constrains work, recipient, action and budget", async () => {
  const limits: WorkLimits = { lifetime: "scoped", rightsLimit: ["start"], budgetLimit: { calls: 2 } };
  const input: FolderEnrollment = {
    ...request(), access: { kind: "work", action: "start", target: { ...target, id: "other" } }, run: "run",
    agent: { id: "worker", definition: "kit-keeper" }, rights: [{ right: "start", state: "yes" }],
    delegation: { recipient: { id: "other", definition: "narrator" }, generation: "other1", limits },
  };
  await expect(controller.enroll({ ...input, rights: [{ right: "sessions", state: "yes" }], agent: { ...input.agent!, plays: "person" } })).rejects.toThrow();
  const grant = await controller.enroll(input);
  await grant.run(async s => {
    const edge = { target: "other", origin: input.origin, basis: grant.basis };
    expect((await host.authority!.acquire())?.actor).toBe("worker");
    expect((await host.work!.resolveRecipient(s, "other")).resolved).toBe(true);
    expect((await host.work!.resolveRecipient(s, "worker")).resolved).toBe(true);
    expect((await host.work!.resolveRecipient(s, "unlisted")).resolved).toBe(false);
    expect((await host.work!.authorize(s, edge, "start", limits)).allowed).toBe(true);
    expect((await host.work!.authorize(s, edge, "cancel", limits)).allowed).toBe(false);
    expect((await host.work!.authorize(s, edge, "start", { ...limits, budgetLimit: {} })).allowed).toBe(false);
  });
});

test("paired trace follows the enrolled run and generation without copying tool output or credentials", async () => {
  const agent = { id: "worker", definition: "kit-keeper" };
  const grant = await controller.enroll({ ...request(), run: "run", agent, rights: [{ right: "start", state: "yes" }] });
  const row = { scope: { user, chat, session }, path: grant.scope.path, generation: grant.scope.generation, run: "run", at: 1 };
  const record: StockTraceRecord = {
    ...row, seq: 1, agent,
    event: { kind: "tool_update", invocation: "i", callId: "c", tool: "t", partial: { content: [], details: { marker: "private" } } },
  };
  host.trace.record!(record);
  await grant.run(async () => {
    host.trace.record!({ ...record, generation: "else" });
    host.trace.record!(record);
    const piece = { ...row, agent: agent.id, call: 1, attempt: 1, fromSeq: 1, toSeq: 1, text: "a", textAt: 0, marker: "private" };
    host.trace.stream!({ ...piece, run: "other" });
    host.trace.stream!(piece);
  });
  await host.trace.flush();
  const records = join(dir, "host", "chats", chat);
  const trace = await host.disk.text(join(records, "trace.jsonl"));
  expect(trace?.trim().split("\n").length).toBe(1);
  expect(trace).toContain("invocation");
  expect(trace).not.toContain("marker");
  expect(await host.disk.text(join(records, "deltas", "run.jsonl"))).not.toContain("marker");
  expect(await host.disk.info(join(records, "deltas", "other.jsonl"))).toBeUndefined();
});

test("Pi holds select the root database and stay private to the resolving operation", async () => {
  const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
  const seats = new Seats(host.durable, host.log, settings);
  try {
    const grant = await controller.enroll({ ...request(), chat: undefined, turn: undefined, root: "root", session: "child" });
    await grant.run(s => withAuthority(host, s, use, async binding => {
      const hold = await binding.hold(seats, settings);
      expect(binding.allowed(s, hold.seat, "summary")).toBe(true);
      expect(binding.allowed(s, hold.seat, "detail")).toBe(false);
      expect(binding.allowed({ ...s, principal: "else" }, hold.seat, "summary")).toBe(false);
      const path = (id: string) => host.durable!.file({ user, session: id });
      expect((await host.disk.info(await path("root")))?.kind).toBe("file");
      expect(await host.disk.info(await path("child"))).toBeUndefined();
      await hold.letGo();
      expect(binding.allowed(s, hold.seat, "summary")).toBe(false);
    }));
  } finally { await seats.close(); }
});

test("inventory requires an exclusive live barrier and enumerates unopened stores", async () => {
  const grant = await controller.enroll(request());
  const paths = await Promise.all([host.durable!.file({ user, chat }), host.durable!.file({ user, session: "job" }),
    host.durable!.earlier!({ user, chat, session })]);
  for (const path of paths) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "");
  }
  await grant.run(async () => { await expect(grant.barrier(() => true)).rejects.toThrow(); });
  const scope = await grant.barrier(async s => {
    expect(files).toEqual(paths.sort());
    expect(inventory(host, s)).toBe("ready");
    expect(inventory(host, { ...s, principal: "other" })).toBe("forbidden");
    await expect(grant.run(async () => true)).rejects.toThrow();
    held = false;
    expect(inventory(host, s)).toBe("stale");
    return s;
  });
  expect(inventory(host, scope)).toBe("forbidden");
});

test("durable producer intake accepts only the assigned event and deduplicates after reopen", async () => {
  const origin = { assignment: "a", attempt: "t" };
  const seed = await controller.enroll({ ...request("initial"), origin });
  const event: WorkEvent = {
    id: "event", sourceStore: seed.store, generation: seed.scope.generation, seq: "7", scope: seed.scope.path,
    work: origin, kind: "started", at: 1, audience: ["reader"], rev: target.rev,
  };
  const input: FolderEnrollment = {
    ...request(), origin, access: { kind: "evidence", action: "publish", target: { ...target, id: event.id, digest: digest(event) } },
  };
  const grant = await controller.enroll(input);
  await grant.publish(event, async s => {
    await expect(host.evidence!.publish(s, { ...event, seq: "8" })).rejects.toThrow();
    expect((await host.evidence!.publish(s, event)).status).toBe("recorded");
  });
  await host.close();
  await open();
  const again = await controller.enroll(input);
  await again.publish(event, async s => {
    await expect(host.work!.record(s, event)).rejects.toThrow();
    expect((await host.evidence!.publish(s, event)).status).toBe("duplicate");
  });
  const work = await controller.enroll({ ...input, grant: "record", access: {
    kind: "evidence", action: "record", target: { ...target, id: event.id, digest: digest(event) },
  } });
  await work.publish(event, async s => expect((await host.work!.record(s, event)).status).toBe("duplicate"));
});

test("only the owning receipt confirms a committed effect after principal change", async () => {
  const origin = { assignment: "a", attempt: "t" };
  const access = { kind: "effect", action: "save", op: "op", index: 0, argsDigest: "x", bindingRev: "r", target: "item" } as const;
  const grant = await controller.enroll({ ...request(), origin, access });
  const intent: EffectIntent = { op: "op", index: 0, actor: grant.scope.principal, origin, basis: grant.basis, kind: "save", target: "item", argsDigest: "x" };
  let decision: FenceDecision | undefined;
  const connect = () => host.contracts!.connect({
    async prepare() { throw new Error(); },
    async finish() { throw new Error(); },
    async decision(s, op, index) {
      expect(s.principal).toBe("reader");
      expect(op).toBe("op");
      expect(index).toBe(0);
      return decision;
    },
  });
  connect();
  const fence = await grant.effect(intent, async s => {
    const reply = await host.contracts!.prepare(s, intent, "save", { bindingRev: access.bindingRev });
    if (!reply.prepared) throw new Error();
    const lease = await host.authority!.acquire();
    expect(lease?.held(reply.fence)).toBe(true);
    expect(lease?.held({ ...reply.fence, action: "else" })).toBe(false);
    lease?.release();
    return reply.fence;
  });
  await expect(grant.barrier(() => true)).rejects.toThrow();
  await grant.revoke();
  await host.close();
  await open();
  connect();
  await controller.enroll({ ...request(), principal: "next", generation: "g2" });
  const recover = () => controller.recover(user, grant.store, "op", 0, async s => {
    const receipt = decision?.state === "committed" && decision.receipt;
    if (!receipt) throw new Error();
    return withAuthority(host, s, { kind: "recover", op: "op", index: 0 }, async binding => {
      expect(binding.lease.confirmed(intent, receipt)).toBe(true);
      expect(binding.lease.confirmed(intent, { ...receipt, seq: "9" })).toBe(false);
      expect((await host.evidence!.validate(s, grant.basis)).status).toBe("forbidden");
      await expect(host.contracts!.prepare(s, intent, "save", { bindingRev: access.bindingRev })).rejects.toThrow();
      await expect(withAuthority(host, s, use, async () => true)).rejects.toThrow();
      return (await host.contracts!.finish(s, "op", 0, decision!)).state;
    });
  });
  await expect(recover()).rejects.toThrow();
  decision = { state: "committed", fence: fence.id, receipt: {
    op: "op", index: 0, state: "committed", attempt: "t", seq: "1", resultRefs: [target], changes: [], prior: [],
  } };
  await expect(controller.recover(user, grant.store, "op", 1, async () => true)).rejects.toThrow();
  const actual = decision;
  decision = { ...actual, receipt: { ...actual.receipt, resultRefs: [{ ...target, id: "other" }] } };
  await expect(recover()).rejects.toThrow();
  decision = actual;
  expect(await recover()).toBe("committed");
});

const effectDoc = defineDocFamily<{ writes: number; target: string }, null>({
  kind: "fixture.folder-effect", version: 1, scope: "session", family: true,
  initial: () => ({ writes: 0, target: "" }), checkpointWhen: () => true,
});

// Use the service's real coordinator and private decision callback. Only the
// transport is interrupted. No decision or participant reply is supplied here.
async function paired(stale = false) {
  const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
  const origin = { assignment: "day", attempt: "t" };
  const spec = { ...request("book"), chat: undefined, turn: undefined, origin, workflows: ["kit-night-watch"] };
  const entry = await loadGuidance(host.files, { user }).workflow(spec.workflows[0]);
  if (!entry) throw new Error();
  const written = { ...target, rev: "1" };
  let interrupted = false;
  let recovering = 0;
  let ordinaryKey = "";
  let seats: Seats;
  let service: ReturnType<typeof createArtifactService>;
  let port: ContractsPort;

  function authority(lease: AuthorityLease): Authority {
    const ordinary = () => lease.use.kind !== "recover" && lease.current();
    return {
      lookup: () => undefined, scope: () => false, predicate: () => undefined,
      definition: () => undefined, right: () => false, role: () => undefined, predicateValue: () => undefined,
      workflows: () => ordinary() ? [entry!] : [], workflow: name => ordinary() && name === entry!.name ? entry : undefined,
      principal: id => ordinary() && lease.scope.principal === id,
      workPath: work => ordinary() && same(work, origin) ? lease.scope.path : undefined,
      visible: ref => ordinary() && (same(ref, lease.basis.contracts[0]) || same(ref, target) ||
        (ref.kind === "binding" && ref.id === digest(origin) && ref.digest === digest([origin, ref.rev]))),
      work: work => ordinary() && same(work, origin), absent: work => ordinary() && same(work, origin) ? "verified" : "unknown",
      basis: basis => ordinary() && same(basis, lease.basis) ? "current" : "forbidden",
      review: (rows, selection) => ordinary() && !rows.length && selection.state === "empty" && same(selection.proof, target),
      appliesTo: () => false, held: fence => lease.held(fence),
      checkpoint: (intent, action) => lease.use.kind === "effect" && action === lease.use.action && same(intent, lease.use.intent)
        ? { bindingRev: lease.use.bindingRev, local: true } : undefined,
      async confirmed(intent, receipt, tx) {
        if (!tx) return lease.confirmed(intent, receipt);
        const doc = await tx.doc(effectDoc, intent.op, null);
        return ordinary() && doc.writes === 1 && doc.target === intent.target && same(receipt.changes, [written]);
      },
    };
  }

  function connect() {
    seats = new Seats(host.durable, host.log, settings);
    port = { ...host.contracts! };
    const hold = async (s: TrustedRunScope) => {
      const lease = await host.authority!.acquire();
      if (!lease) throw new Error("unscoped");
      try {
        if (!sameScope(s, lease.scope) || !lease.current()) throw new Error("stale");
        return await seats.hold({ user, session: lease.root }, settings);
      } finally { lease.release(); }
    };
    piReceipt = folderReceipt(hold);
    service = createArtifactService({
      port, limits: () => limits, now: () => now, cursorKey: key, releaseAction: "release",
      async withAuthority(s, mode, run) {
        const lease = await host.authority!.acquire();
        if (!lease) throw new Error("unscoped");
        try {
          if (!sameScope(s, lease.scope) || !lease.current()) throw new Error("stale");
          if (lease.use.kind === "recover") {
            if (mode !== "recover") throw new Error("revoked");
            expect(lease.use).toEqual({ kind: "recover", op: "save", index: 2 });
            expect(digest([...lease.cursorKey])).not.toBe(ordinaryKey);
            ++recovering;
            return await withAuthority(host, s, lease.use, binding => run(authority(binding.lease)));
          }
          if (interrupted) throw new Error("revoked");
          return await run(authority(lease));
        } finally { lease.release(); }
      },
      hold,
    });
  }
  async function close() {
    service.commits.close();
    controller.disconnect();
    await seats.close();
    await host.close();
  }
  connect();
  try {
    const book = await controller.enroll({ ...spec, access: { kind: "artifact", action: "rebind", target } });
    const workflow = book.basis.contracts[0];
    const bindingRev = await book.run(async s => {
      const result = await service.contracts.resolve(s, workflow);
      if (result.status !== "resolved") throw new Error(result.status);
      const selected = await service.contracts.rebind(s, "select", null, {
        work: origin, basis: book.basis, state: "empty", proof: target, comparison: target, workflow, contractDigest: result.digest,
      });
      if (!selected.ok) throw new Error(JSON.stringify(selected));
      return stale ? "previous" : selected.bindingRev;
    });
    const access = { kind: "effect", action: "save", op: "save", index: 2, argsDigest: "d", bindingRev, target: target.id } as const;
    const grant = await controller.enroll({ ...spec, grant: "writer", access });
    const intent: EffectIntent = { op: access.op, index: access.index, target: target.id, origin, basis: grant.basis,
      argsDigest: access.argsDigest, actor: grant.scope.principal, kind: access.action };
    const { op, index } = intent;
    // The folder cannot infer Pi confirmation from a locally persisted reply.
    // Hold the barrier closed while the actual work pin survives in SQLite.
    const { scope } = grant;
    const namespace = hash([scope.host, user, scope.chat, scope.path.space, scope.path.branch]);
    const pending = async () => {
      const held = await seats.hold({ user, session }, settings);
      try {
        const pin = await held.seat.harness.snapshot(pins, hash([namespace, origin]), held.seat.own);
        return !!pin?.data;
      } finally { await held.letGo(); }
    };
    piPending = pending;
    async function restart() {
      if (!interrupted) {
        await grant.revoke();
        await book.revoke();
        interrupted = true;
      }
      await close();
      await open();
      connect();
    }
    async function recover() {
      const before = recovering;
      return controller.recover(user, grant.store, op, index, async s => {
        expect(recovering).toBeGreaterThan(before);
        expect(s).toEqual(grant.scope);
        await expect(host.contracts!.registry(s)).rejects.toThrow();
        await expect(host.contracts!.prepare(s, intent, access.action, { bindingRev })).rejects.toThrow();
        await expect(service.contracts.resolve(s, workflow)).rejects.toThrow("revoked");
        return service.commits.recover(s, op, index);
      });
    }
    async function writes() {
      const held = await seats.hold({ user, session }, settings);
      try { return (await held.seat.harness.snapshot(effectDoc, op, held.seat.own))?.writes ?? 0; }
      finally { await held.letGo(); }
    }
    async function inventoryState() {
      const next = await controller.enroll({ ...request("writer"), chat: undefined, turn: undefined, generation: "g2", principal: "next" });
      return next.barrier(s => inventory(host, s));
    }
    return {
      grant, intent, bindingRev, restart, recover, writes, inventoryState, pending, close,
      get port() { return port; },
      async start(run: (s: TrustedRunScope, commits: typeof service.commits) => Promise<void>) {
        await grant.effect(intent, async s => {
          const lease = (await host.authority!.acquire())!;
          ordinaryKey = digest([...lease.cursorKey]);
          lease.release();
          await run(s, service.commits);
        });
      },
      async commit() {
        await grant.effect(intent, async s => {
          const prepared = await service.commits.prepare(s, intent, access.action);
          if (!prepared.prepared) throw new Error();
          const lease = (await host.authority!.acquire())!;
          ordinaryKey = digest([...lease.cursorKey]);
          const held = await seats.hold({ user, session }, settings);
          const { seat } = held;
          try {
            await seat.harness.commit(async tx => {
              const doc = await tx.doc(effectDoc, op, null);
              ++doc.writes;
              doc.target = intent.target;
              await service.commits.decide(s, prepared.fence, {
                fence: prepared.fence.id, state: "committed", receipt: { op, index, state: "committed",
                  attempt: origin.attempt, seq: "1", changes: [written], resultRefs: [], prior: [] },
              }, { seat, tx, auth: authority(lease), scope: s });
            }, seat.own);
          } finally { lease.release(); await held.letGo(); }
        });
      },
    };
  } catch (error) { await close(); throw error; }
}

async function pendingFor(store: string, scan = 1) {
  const items: { op: string; index: number }[] = [];
  for await (const batch of controller.pending(user, store, scan)) {
    expect(batch.length).toBeLessThanOrEqual(scan);
    items.push(...batch);
  }
  return items;
}

test("an ordinary private prepare requires the original binding and keeps its local pins private", async () => {
  const f = await paired();
  try {
    await f.start(async (s, commits) => {
      const { op, index } = f.intent;
      const prepare = f.port.prepare;
      const valid = { bindingRev: f.bindingRev };
      f.port.prepare = async (scope, intent, action, proof) => {
        expect(proof).toEqual(valid);
        for (const invalid of [undefined, null, {}, { bindingRev: " " }, { bindingRev: "other" },
          Object.defineProperty({}, "bindingRev", { value: f.bindingRev }),
          { ...valid, decision: undefined }, { ...valid, decision: null }, { ...valid, extra: undefined },
          { ...valid, decision: { state: "unresolved" } }, { ...valid, decision: { state: "aborted", cause: " " } }]) {
          await expect(prepare(scope, intent, action, invalid as typeof proof)).rejects.toThrow();
          expect(await host.contracts!.decision(s, op, index)).toBeUndefined();
        }
        return prepare(scope, intent, action, { bindingRev: "other" });
      };
      await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow();
      expect(await f.pending()).toBe(true);
      expect(await host.contracts!.decision(s, op, index)).toBeUndefined();
      f.port.prepare = async (...args) => {
        const result = await prepare(...args);
        if (!result.prepared) throw new Error();
        expect(result.fence.pinned).toEqual([]);
        expect(result.fence.id).toBe(digest([s, f.intent, "save", f.bindingRev]));
        return result;
      };
      const local = await commits.prepare(s, f.intent, "save");
      if (!local.prepared) throw new Error();
      expect(local.fence.pinned).toContainEqual(f.grant.basis.contracts[0]);
      const lease = (await host.authority!.acquire())!;
      expect(lease.held(local.fence)).toBe(true);
      expect(lease.held({ ...local.fence, pinned: [] })).toBe(false);
      await expect(prepare(s, f.intent, "save", { bindingRev: "other" })).rejects.toThrow();
      expect(lease.held(local.fence)).toBe(true);
      expect(await commits.abort(s, op, index, "cancel")).toMatchObject({ state: "aborted" });
      expect(lease.held(local.fence)).toBe(false);
      lease.release();
    });
    await f.restart();
    expect(await pendingFor(f.grant.store)).toEqual([]);
    expect(await f.inventoryState()).toBe("ready");
  } finally { await f.close(); }
});

test("a pre-prepare Pi refusal clears inventory only with its durable matching negative", async () => {
  const f = await paired(true);
  try {
    let contacted = false;
    f.port.prepare = async () => { contacted = true; throw new Error(); };
    await f.start(async (s, commits) => {
      const local = await commits.prepare(s, f.intent, "save");
      expect(local).toEqual({ prepared: false, checks: [expect.objectContaining({ status: "stale", bindingRev: f.bindingRev })] });
      expect(await commits.recover(s, f.intent.op, f.intent.index)).toBeUndefined();
      expect(await host.contracts!.decision(s, f.intent.op, f.intent.index)).toBeUndefined();
    });
    expect(contacted).toBe(false);
    await f.restart();
    expect(await f.pending()).toBe(false);
    const read = piReceipt!;
    piReceipt = undefined;
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await pendingFor(f.grant.store)).toEqual([{ op: "save", index: 2 }]);
    for (const field of ["identity", "denied"]) {
      piReceipt = async (...args) => {
        const result = await read(...args);
        if (!result || !("denied" in result)) throw new Error();
        expect(result.denied).toBe(digest([f.grant.scope, f.intent, "save", f.bindingRev]));
        return { ...result, [field]: "other" };
      };
      await expect(f.inventoryState()).rejects.toThrow();
    }
    piReceipt = read;
    expect(await pendingFor(f.grant.store)).toEqual([]);
    expect(await f.inventoryState()).toBe("ready");
    await expect(f.recover()).rejects.toThrow();
    expect(await f.writes()).toBe(0);
  } finally { await f.close(); }
});

test("startup scans bounded original pairs per store and cannot clear an unanswered checkpoint", async () => {
  const f = await paired();
  try {
    await f.start(async () => {});
    const { origin } = f.intent;
    const more = async (root: string, op: string) => {
      const access = { kind: "effect", action: "save", op, index: 3, target: target.id,
        argsDigest: "x", bindingRev: "r" } as const;
      const grant = await controller.enroll({ ...request(op), origin, root, chat: undefined, turn: undefined, access });
      await grant.effect({ ...f.intent, op, basis: grant.basis, index: 3, argsDigest: "x" }, async () => ({ prepared: false }));
      return grant.store;
    };
    expect(await more(session, "second")).toBe(f.grant.store);
    const other = await more("elsewhere", "third");
    await f.restart();
    await expect(pendingFor(f.grant.store, 0)).rejects.toThrow();
    for await (const batch of controller.pending(user, f.grant.store, 1)) {
      if (!batch.length) continue;
      await expect(controller.enroll(request("blocked"))).rejects.toThrow();
      break;
    }
    await controller.enroll(request("after"));
    expect((await pendingFor(f.grant.store)).sort((a, b) => a.index - b.index)).toEqual([
      { op: "save", index: 2 }, { op: "second", index: 3 },
    ]);
    expect(await pendingFor(other)).toEqual([{ op: "third", index: 3 }]);
    expect(await host.authority!.acquire()).toBeUndefined();
    expect(await f.pending()).toBe(false);
    await expect(f.recover()).rejects.toThrow();
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await f.writes()).toBe(0);
  } finally { await f.close(); }
});

test("a missing folder prepare is excluded only by the exact Pi abort after reopening", async () => {
  const f = await paired();
  try {
    const { op, index } = f.intent;
    await f.start(async (s, commits) => {
      f.port.prepare = async () => { throw new Error("lost"); };
      await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow("lost");
      await expect(commits.abort(s, op, index, "cancel")).rejects.toThrow("lost");
    });
    await f.restart();
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await pendingFor(f.grant.store)).toEqual([{ op, index }]);
    const prepare = f.port.prepare;
    f.port.prepare = async (s, intent, action, proof) => {
      if (!proof.decision) throw new Error("ordinary");
      await expect(prepare(s, intent, action, { ...proof, bindingRev: "other" })).rejects.toThrow();
      await expect(prepare(s, intent, action, { ...proof, decision: { ...proof.decision, fence: "other" } })).rejects.toThrow();
      await expect(prepare(s, intent, action, { ...proof, decision: { ...proof.decision, cause: "wrong" } })).rejects.toThrow();
      await expect(prepare({ ...s, generation: "other" }, intent, action, proof)).rejects.toThrow();
      await expect(prepare(s, { ...intent, target: "else" }, action, proof)).rejects.toThrow();
      await expect(prepare(s, intent, "else", proof)).rejects.toThrow();
      await expect(prepare(s, { ...intent, actor: "other" }, action, proof)).rejects.toThrow();
      await expect(prepare(s, { ...intent, index: index + 1 }, action, proof)).rejects.toThrow();
      await expect(prepare(s, { ...intent, argsDigest: "other" }, action, proof)).rejects.toThrow();
      await expect(prepare(s, intent, action, { ...proof, decision: { ...proof.decision, cause: " " } })).rejects.toThrow();
      await expect(prepare(s, intent, action, { ...proof, decision: { ...proof.decision, cause: "x".repeat(limits.documentBytes + 1) } })).rejects.toThrow();
      expect(await prepare(s, intent, action, proof)).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
      expect(await host.contracts!.decision(s, op, index)).toBeUndefined();
      throw new Error("lost refusal");
    };
    await expect(f.recover()).rejects.toThrow("lost refusal");
    await f.restart();
    expect(await f.pending()).toBe(true);
    expect(await pendingFor(f.grant.store)).toEqual([{ op, index }]);
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await f.recover()).toMatchObject({ state: "aborted", cause: "cancel" });
    expect(await pendingFor(f.grant.store)).toEqual([]);
    expect(await f.inventoryState()).toBe("ready");
    expect(await f.writes()).toBe(0);
  } finally { await f.close(); }
});

test("the first proof after restart cannot change the binding or substitute a denial id", async () => {
  const f = await paired();
  try {
    const { op, index } = f.intent;
    const slot = "authority/effects/" + digest([f.grant.store, op, index]);
    await f.start(async (s, commits) => {
      f.port.prepare = async () => { throw new Error("lost"); };
      await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow("lost");
      await expect(commits.abort(s, op, index, "cancel")).rejects.toThrow("lost");
    });
    const original = await host.store.get({ user }, slot);
    await f.restart();
    const first = f.port.prepare;
    f.port.prepare = async (s, intent, action, proof) => {
      if (!proof.decision) throw new Error();
      const bindingRev = "divergent";
      return first(s, intent, action, { bindingRev,
        decision: { ...proof.decision, fence: digest([s, intent, action, bindingRev]) } });
    };
    await expect(f.recover()).rejects.toThrow();
    expect(await host.store.get({ user }, slot)).toEqual(original);
    expect(await f.pending()).toBe(true);
    await f.restart();
    const retry = f.port.prepare;
    f.port.prepare = async (...args) => {
      const answer = await retry(...args);
      if (answer.prepared) throw new Error();
      expect(answer.denied).toBe(digest([f.grant.scope, f.intent, "save", f.bindingRev]));
      return { ...answer, denied: "other" };
    };
    await expect(f.recover()).rejects.toThrow("unresolved");
    const refusal = await host.store.get({ user }, slot);
    expect(refusal).not.toEqual(original);
    expect(await f.pending()).toBe(true);
    await f.restart();
    const corrected = f.port.prepare;
    f.port.prepare = async (scope, intent, action, proof) => {
      if (!proof.decision) throw new Error();
      const { cause, fence, state } = proof.decision;
      return corrected(scope, intent, action, { bindingRev: proof.bindingRev, decision: { cause, fence, state } });
    };
    for await (const batch of controller.pending(user, f.grant.store, 1)) {
      expect(batch).toEqual([{ op, index }]);
      expect(await f.recover()).toMatchObject({ state: "aborted", cause: "cancel" });
    }
    expect(await host.store.get({ user }, slot)).toEqual(refusal);
    expect(await f.pending()).toBe(false);
    expect(await f.inventoryState()).toBe("ready");
    expect(await f.writes()).toBe(0);
  } finally { await f.close(); }
});

test("inventory validates the signed operation and private pins even after settlement", async () => {
  const f = await paired();
  try {
    await f.commit();
    await f.restart();
    await f.recover();
    expect(await f.inventoryState()).toBe("ready");
    const records = journal(host.store, key);
    const [slot] = await host.store.list({ user }, "authority/effects/");
    type Record = { fence: { pinned: Ref[] }; use: { bindingRev: string } };
    const saved = (await records.read<Record>(user, slot))!;
    expect(saved.fence.pinned).toEqual(f.grant.basis.contracts);
    for (const invalid of [{ ...saved, use: { ...saved.use, bindingRev: "other" } },
      { ...saved, fence: { ...saved.fence, pinned: [] } }]) {
      await records.change(user, slot, () => invalid);
      await expect(f.inventoryState()).rejects.toThrow();
      await expect(pendingFor(f.grant.store)).rejects.toThrow();
    }
    await records.change(user, slot, () => saved);
    await records.change(user, "authority/effects/" + digest(["other", "save", 2]), () => saved);
    await expect(f.inventoryState()).rejects.toThrow();
  } finally { await f.close(); }
});

test("a real committed Pi receipt reconciles after revocation and a lost finish reply", async () => {
  const f = await paired();
  try {
    await f.commit();
    let replayed = false;
    await expect(f.start(async () => { replayed = true; })).rejects.toThrow();
    expect(replayed).toBe(false);
    await f.restart();
    await expect(f.inventoryState()).rejects.toThrow();
    const finish = f.port.finish;
    f.port.finish = async (...args) => { await finish(...args); throw new Error("lost finish"); };
    await expect(f.recover()).rejects.toThrow("lost finish");
    await f.restart();
    expect(await f.pending()).toBe(true);
    expect(await pendingFor(f.grant.store)).toEqual([{ op: "save", index: 2 }]);
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await f.recover()).toMatchObject({ state: "committed", receipt: { op: "save", index: 2 } });
    expect(await pendingFor(f.grant.store)).toEqual([]);
    expect(await f.inventoryState()).toBe("ready");
    expect(await f.writes()).toBe(1);
  } finally { await f.close(); }
});

for (const first of ["abort", "admission"] as const) {
  test(`delayed prepare and Pi cancellation serialize when ${first} wins`, async () => {
    const f = await paired();
    try {
      const { op, index } = f.intent;
      let delayed: (() => ReturnType<ContractsPort["prepare"]>) | undefined;
      await f.start(async (s, commits) => {
        const prepare = f.port.prepare;
        f.port.prepare = async (scope, intent, action, proof) => {
          if (!proof.decision) {
            expect(proof).toEqual({ bindingRev: f.bindingRev });
            delayed = () => prepare(scope, intent, action, proof);
            throw new Error("delay");
          }
          if (first === "admission") {
            const admitted = await delayed!();
            if (!admitted.prepared) throw new Error();
            expect(admitted.fence.pinned).toEqual([]);
            const result = await prepare(scope, intent, action, proof);
            expect(result).toEqual(admitted);
            const lease = (await host.authority!.acquire())!;
            expect(lease.held(admitted.fence)).toBe(false);
            expect(lease.held({ ...admitted.fence, pinned: f.grant.basis.contracts })).toBe(true);
            lease.release();
            expect(await host.contracts!.decision(s, op, index)).toMatchObject({ state: "unresolved" });
            return result;
          }
          const result = await prepare(scope, intent, action, proof);
          expect(result).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
          expect(await delayed!()).toEqual(result);
          expect(await host.contracts!.decision(s, op, index)).toBeUndefined();
          return result;
        };
        await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow("delay");
        // Even the correct digest cannot prove a still undecided coordinator aborted.
        const claim = { bindingRev: f.bindingRev, decision: { state: "aborted" as const, cause: "cancel",
          fence: digest([s, f.intent, "save", f.bindingRev]) } };
        await expect(prepare(s, f.intent, "save", claim)).rejects.toThrow();
        expect(await host.contracts!.decision(s, op, index)).toBeUndefined();
        expect(await commits.abort(s, op, index, "cancel")).toMatchObject({ state: "aborted", cause: "cancel" });
        const decision = await host.contracts!.decision(s, op, index);
        expect(decision?.state).toBe(first === "admission" ? "aborted" : undefined);
      });
      let replayed = false;
      await expect(f.start(async () => { replayed = true; })).rejects.toThrow();
      expect(replayed).toBe(false);
      await f.restart();
      expect(await f.recover()).toMatchObject({ state: "aborted" });
      expect(await f.inventoryState()).toBe("ready");
      expect(await f.writes()).toBe(0);
    } finally { await f.close(); }
  });
}

test("a received prepare survives a lost reply and its revoked abort settles through finish", async () => {
  const f = await paired();
  try {
    await f.start(async (s, commits) => {
      const prepare = f.port.prepare;
      f.port.prepare = async (...args) => { await prepare(...args); throw new Error("lost admission"); };
      await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow("lost admission");
      f.port.finish = async () => { throw new Error("offline"); };
      await expect(commits.abort(s, f.intent.op, f.intent.index, "cancel")).rejects.toThrow("offline");
    });
    await f.restart();
    await expect(f.inventoryState()).rejects.toThrow();
    f.port.prepare = async () => { throw new Error("unexpected admission"); };
    expect(await f.recover()).toMatchObject({ state: "aborted", cause: "cancel" });
    expect(await f.inventoryState()).toBe("ready");
    expect(await f.writes()).toBe(0);
  } finally { await f.close(); }
});

test("an undecided Pi operation stays unresolved without admitting the recovery callback", async () => {
  const f = await paired();
  try {
    await f.start(async (s, commits) => {
      f.port.prepare = async () => { throw new Error("offline"); };
      await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow("offline");
    });
    await f.restart();
    let applied = false;
    for (const store of ["other", f.grant.store]) {
      await expect(controller.recover(user, store, f.intent.op, f.intent.index, async () => { applied = true; })).rejects.toThrow();
    }
    expect(applied).toBe(false);
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await f.writes()).toBe(0);
  } finally { await f.close(); }
});
