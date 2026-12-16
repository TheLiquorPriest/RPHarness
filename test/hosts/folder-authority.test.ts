// §5.contracts, §5.recovery. Invented operations over the folder host and Pi Durable.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { createArtifactService } from "../../src/artifacts/service";
import { type Authority, pins } from "../../src/artifacts/store";
import { definitionRef, hash } from "../../src/artifacts/declarations";
import { loadGuidance } from "../../src/files";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AuthorityLease, AuthorityLimits, AuthorityUse, ContractsPort, Definition, EffectIntent, FenceDecision, Ref, StockTraceRecord, TrustedRunScope, WorkEvent, WorkLimits,
} from "../../src/contract";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { digest, inventory, same, sameScope, withAuthority } from "../../src/harness/authority";
import { artifactTarget } from "../../src/harness/authority-artifacts";
import { createHarness, localScope } from "../../src";
import { observeWriter } from "../../src/index";
import { stockArtifacts } from "../../src/harness/stock-artifacts";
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
      registry: () => ({ rev: "registry1", actions: ["save"], roles: ["writer"], predicates: ["rowCount"] }),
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
    const requested = structuredClone(use);
    const caller = structuredClone(s);
    await withAuthority(host, caller, requested, async binding => {
      expect(binding.current()).toBe(true);
      requested.target.rev = "v2";
      expect(binding.current()).toBe(false);
      requested.target.rev = target.rev;
      caller.grant.rev = "other";
      expect(binding.current()).toBe(false);
      caller.grant.rev = s.grant.rev;
      expect(binding.current()).toBe(true);
      const { lease } = binding;
      if (lease.use.kind !== "summary") throw Error("summary");
      lease.use.target.rev = "v2";
      expect(binding.current()).toBe(false);
      lease.use.target.rev = target.rev;
      lease.scope.grant.rev = "other";
      expect(binding.current()).toBe(false);
    });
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
    async function restart(factory = false) {
      if (!interrupted) {
        await grant.revoke();
        await book.revoke();
        interrupted = true;
      }
      await close();
      await open();
      if (factory) {
        piPending = undefined;
        piReceipt = undefined;
        return createHarness(host);
      }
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
    const inventory = async (original: TrustedRunScope) => {
      const { scope, store } = f.grant;
      const next = await controller.enroll({ ...request("new"), chat: undefined, turn: undefined, generation: "g2", principal: "next" });
      const port = host.durable!;
      const { dev, ino } = await stat(await port.file({ user, session }), { bigint: true });
      const signal = new AbortController().signal;
      const held = await observeWriter(port, {
        current: () => ({ scope: next.scope, chat: undefined, session,
          store, writer: "primary", file: { dev, ino }, history: [scope.generation], barred: true }),
        original: (op, index) => op === f.intent.op && index === f.intent.index ? original : undefined,
      }, signal);
      try {
        expect(await held.pending("g2", undefined, 1, 65536, signal)).toEqual({ done: true, items: [] });
        const page = await held.pending(scope.generation, undefined, 1, 65536, signal);
        if (!page.done) {
          const last = page.items.at(-1)!;
          await expect(held.pending(scope.generation, { ...last, index: last.index + 1 }, 1, 65536, signal)).rejects.toThrow();
          expect(await held.pending(scope.generation, last, 1, 65536, signal)).toEqual({ done: true, items: [] });
        }
        return page;
      } finally { held.close(); }
    };
    await expect(inventory({ ...f.grant.scope, generation: "g2" })).rejects.toThrow("unavailable");
    expect(await inventory(f.grant.scope)).toEqual({ done: false, items: [{ op: "save", index: 2 }] });
    await expect(f.inventoryState()).rejects.toThrow();
    const finish = f.port.finish;
    f.port.finish = async (...args) => { await finish(...args); throw new Error("lost finish"); };
    await expect(f.recover()).rejects.toThrow("lost finish");
    await f.restart();
    expect(await inventory(f.grant.scope)).toEqual({ done: false, items: [{ op: "save", index: 2 }] });
    expect(await f.pending()).toBe(true);
    expect(await pendingFor(f.grant.store)).toEqual([{ op: "save", index: 2 }]);
    await expect(f.inventoryState()).rejects.toThrow();
    expect(await f.recover()).toMatchObject({ state: "committed", receipt: { op: "save", index: 2 } });
    expect(await pendingFor(f.grant.store)).toEqual([]);
    await f.restart();
    expect(await inventory(f.grant.scope)).toEqual({ done: true, items: [] });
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

function enrollment(input: FolderEnrollment, action: Extract<AuthorityUse, { kind: "artifact" }>["action"], args: unknown[],
  checkpoint = input.checkpoint, role?: string) {
  const target = artifactTarget(input.space, input.generation, action, args, role);
  return controller.enroll({ ...input, checkpoint, grant: hash([input.principal, input.revision, target, checkpoint]), access: { kind: "artifact", action, target } });
}

test("construction rejects partial participation and a standalone host resolves local workflows", async () => {
  const contracts = host.contracts;
  host.contracts = undefined;
  expect(() => createHarness(host)).toThrow("forbidden");
  host.contracts = contracts;
  await host.close();
  host = await createFolderHost({ dir, user });
  const plain = createHarness(host);
  try {
    const scope = localScope(host.id, { user, chat, session });
    const entries = await plain.definitions.effectiveWorkflows!({ ...scope, chat });
    const source = entries.find(item => item.name === "kit-night-watch")!.resolution;
    if (source.status !== "resolved") throw Error(source.status);
    expect(await plain.contracts!.resolve(scope, source.source)).toEqual(source);
    expect((await plain.artifacts!.list(scope, {})).items).toEqual([]);
    expect(await plain.work!.list(scope, {})).toMatchObject({ items: [], more: false });
    expect(await plain.evidence!.refresh(scope, [])).toMatchObject({ items: [], more: false });
    expect(await plain.evidence!.coverage(scope, { recipient: scope.user,
      work: { assignment: session, session, attempt: scope.generation } })).toMatchObject({ unavailable: "unknown" });
    await expect(plain.contracts!.resolve({ ...scope, user: "other" }, source.source)).rejects.toThrow("forbidden");
  } finally { await plain.close(); }
});

test("the factory attaches one scoped workflow view and revokes its private peer at close", async () => {
  const connect = host.contracts!.connect;
  const peers: Parameters<typeof connect>[0][] = [];
  host.contracts!.connect = peer => { peers.push(peer); connect(peer); };
  const h = createHarness(host);
  let closed = false;
  try {
    const spec = { ...request(), workflows: ["kit-night-watch"] };
    const grant = await enrollment(spec, "resolve", []);
    expect(peers.length).toBe(1);
    expect("commits" in h).toBe(false);
    expect("pending" in h).toBe(false);
    const source = grant.basis.contracts[0];
    await expect(h.contracts!.resolve(grant.scope, source)).rejects.toThrow();
    await grant.run(async s => {
      if (!s.chat) throw new Error();
      const entries = await h.definitions.effectiveWorkflows!(s);
      expect(entries.map(e => e.resolution)).toMatchObject([{ status: "resolved", source }]);
      await expect(h.contracts!.resolve(s, source)).rejects.toThrow();
      await expect(h.artifacts!.list(s, {})).rejects.toThrow();
      await expect(peers[0].decision(s, "else", 0)).rejects.toThrow();
    });
    const read = await enrollment(spec, "resolve", [source]);
    await read.run(async s => {
      expect(await h.contracts!.resolve(s, source)).toMatchObject({ status: "resolved", source });
      await expect(h.contracts!.resolve(s, { ...source, rev: "else" })).rejects.toThrow();
      await expect(h.contracts!.resolve({ ...s, generation: "else" }, source)).rejects.toThrow();
      held = false;
      await expect(h.contracts!.resolve(s, source)).rejects.toThrow();
    });
    held = true;
    await read.revoke();
    await expect(read.run(s => h.contracts!.resolve(s, source))).rejects.toThrow();
    await h.close();
    closed = true;
    await expect(peers[0].decision(grant.scope, "else", 0)).rejects.toThrow();
    await expect(grant.run(async () => true)).rejects.toThrow();
  } finally { if (!closed) await h.close(); }
});

for (const state of ["committed", "aborted", "refusal", "undecided"] as const) {
  test("factory startup reconciles chatless Pi and folder records after revocation: " + state, async () => {
    const f = await paired(state === "refusal");
    let harness: ReturnType<typeof createHarness> | undefined;
    try {
      if (state === "committed") await f.commit();
      else await f.start(async (s, commits) => {
        if (state === "refusal") {
          expect((await commits.prepare(s, f.intent, "save")).prepared).toBe(false);
          return;
        }
        if (state === "undecided") return;
        f.port.prepare = async () => { throw new Error("lost"); };
        await expect(commits.prepare(s, f.intent, "save")).rejects.toThrow("lost");
        await expect(commits.abort(s, f.intent.op, f.intent.index, "cancel")).rejects.toThrow("lost");
      });
      harness = await f.restart(true);
      if (state === "undecided") await expect(f.inventoryState()).rejects.toThrow();
      else expect(await f.inventoryState()).toBe("ready");
      expect(await pendingFor(f.grant.store)).toEqual(state === "undecided" ? [{ op: "save", index: 2 }] : []);
      await expect(harness!.artifacts!.list(f.grant.scope, {})).rejects.toThrow();
    } finally {
      if (harness) await harness.close();
      else await f.close();
    }
  });
}

test("factory binds ordered membership to the selected work, scope and live document across reopen", async () => {
  const origin = { assignment: "rows", attempt: "first" };
  const spec = { ...request(), origin, workflows: ["rows"], files: ["@global/TURN.md"] };
  const definition: Definition = { version: 1, storage: "document", parts: [{ key: "row", repeat: "rNN", type: "text", min: 1 }] };
  const header = { version: 1, definitions: { sheet: definition }, uses: [{
    id: "table", definition: "sheet@1", role: "writer", require: "locked", fresh: "current", scope: "work",
    when: { field: "rowCount", op: "gt", value: 1 }, before: ["save"],
  }] };
  await writeFile(join(dir, "files", ".workflows", "rows.md"), "---\ncontracts: " + JSON.stringify(header) + "\n---\n");
  let h = createHarness(host);
  try {
    const { basis, scope } = await controller.enroll(spec);
    const source = basis.contracts[0];
    const view = await enrollment(spec, "resolve", [source]);
    const r = await view.run(s => h.contracts!.resolve(s, source));
    if (r.status !== "resolved") throw new Error(JSON.stringify(r));
    const schema = definitionRef(source, "sheet", r.effective.definitions.sheet);
    const first = { op: "add", expectedRev: null, artifact: "sheet1", definition: schema, basis,
      parts: ["r10", "r02"].map(key => ({ key, value: key, sources: basis.sources })) };
    const create = await enrollment(spec, "create", [first]);
    await expect(create.run(s => h.artifacts!.create(s, { ...first, artifact: "other" }))).rejects.toThrow();
    const forged = { ...first, parts: [{ key: "r10", value: "x",
      sources: [{ ...target, kind: "artifact", id: first.artifact }] }] };
    const improper = await enrollment(spec, "create", [forged]);
    await expect(improper.run(s => h.artifacts!.create(s, forged))).rejects.toThrow();
    const registry = host.contracts!.registry;
    host.contracts!.registry = async s => {
      const result = await registry(s);
      held = false;
      return result;
    };
    try { await expect(create.run(s => h.artifacts!.create(s, first))).rejects.toThrow(); }
    finally { held = true; host.contracts!.registry = registry; }
    const added = await create.run(s => h.artifacts!.create(s, first));
    if (!added.ok) throw new Error(added.status);
    const { rev, parts } = added.revision;
    const ref = added.receipt.changes[0];
    expect(parts.map(p => p.part)).toEqual(["r02", "r10"]);
    const selection = { work: origin, workflow: source, contractDigest: r.digest, basis,
      comparison: basis.sources[0], state: "declared" as const,
      requirements: [{ state: "bound" as const, use: "table", artifact: ref }] as [{ state: "bound"; use: string; artifact: Ref }] };
    const select = ["select", null, selection] as const;
    const unproved = await enrollment(spec, "rebind", [...select]);
    expect(await unproved.run(s => h.contracts!.rebind(s, ...select))).toMatchObject({ ok: false, status: "unresolved" });
    const reviewed = await enrollment(spec, "rebind", [...select], hash(["absent", scope.path, origin]));
    const selected = await reviewed.run(s => h.contracts!.rebind(s, ...select));
    if (!selected.ok) throw new Error(selected.status);
    const { bindingRev } = selected;
    const check = async (checkpoint: string, role?: string) => {
      const grant = await enrollment(spec, "check", [origin, "save", bindingRev], checkpoint, role);
      return grant.run(s => h.contracts!.check(s, origin, "save", bindingRev));
    };
    const ordered = (keys: string[], path = scope.path) => hash([path, origin, bindingRev, "rowCount", "table", ref, keys]);
    const exact = ordered(["r02", "r10"]);
    for (const invalid of ["1", hash(1), ordered(["r10", "r02"]), ordered(["r02"]),
      ordered(["r02", "r10"], { ...scope.path, branch: "other" })]) expect((await check(invalid)).status).toBe("unresolved");
    expect((await check(exact, "writer")).status).toBe("unlocked");
    const lock = { op: "seal", artifact: "sheet1", expectedRev: rev, parts, definition: schema, basis, role: "writer" };
    const unprivileged = await enrollment(spec, "lock", [lock]);
    expect(await unprivileged.run(s => h.artifacts!.lock(s, lock))).toMatchObject({ ok: false, status: "forbidden" });
    const writer = await enrollment(spec, "lock", [lock], "check", "writer");
    const locked = await writer.run(s => h.artifacts!.lock(s, lock));
    if (!locked.ok) throw new Error(locked.status);
    expect((await check(exact)).status).toBe("forbidden");
    expect((await check(exact, "writer")).status).toBe("satisfied");
    const changedRole = await enrollment({ ...spec, revision: "r2", principal: "reader" }, "check",
      [origin, "save", bindingRev], exact, "writer");
    expect((await changedRole.run(s => h.contracts!.check(s, origin, "save", bindingRev))).status).toBe("forbidden");
    await h.close();
    await host.close();
    await open();
    h = createHarness(host);
    expect((await check(exact, "writer")).status).toBe("satisfied");
    const interpret = await enrollment(spec, "definitionAt", ["sheet1", rev]);
    expect(await interpret.run(s => h.artifacts!.definitionAt(s, "sheet1", rev))).toEqual(definition);
    const amend = { op: "insert", expectedRev: rev, artifact: "sheet1", definition: schema, basis,
      lock: locked.attestation.ref, reasonRef: basis.sources[0], parts: [{ key: "r01", value: "x", sources: basis.sources }] as [typeof first.parts[number]] };
    const amendGrant = await enrollment(spec, "amend", [amend], "check", "writer");
    const next = await amendGrant.run(s => h.artifacts!.amend(s, amend));
    if (!next.ok) throw new Error(next.status);
    expect((await check(exact, "writer")).status).toBe("unresolved");
    const range = { from: 0, to: 3 };
    const read = await enrollment(spec, "read", ["sheet1", rev, "r02", range]);
    expect(await read.run(s => h.artifacts!.read(s, "sheet1", rev, "r02", range))).toMatchObject({ text: "r02" });
    const page = await enrollment(spec, "history", ["sheet1", { limit: 1 }]);
    const one = await page.run(s => h.artifacts!.history(s, "sheet1", { limit: 1 }));
    expect(one.more).toBe(true);
    await h.close();
    await host.close();
    await open();
    h = createHarness(host);
    const again = await enrollment(spec, "history", ["sheet1", { limit: 1 }]);
    const two = await again.run(s => h.artifacts!.history(s, "sheet1", { limit: 1, cursor: one.next }));
    expect(two.items.map(item => item.rev)).toEqual([next.revision.rev]);
    const other = await enrollment({ ...spec, principal: "other" }, "history", ["sheet1", { limit: 1 }]);
    expect(await other.run(s => h.artifacts!.history(s, "sheet1", { limit: 1, cursor: one.next })))
      .toMatchObject({ items: [], unavailable: "forbidden" });
    const single = { ...first, artifact: "sheet2", op: "single", parts: first.parts.slice(0, 1) };
    const singleGrant = await enrollment(spec, "create", [single]);
    const made = await singleGrant.run(s => h.artifacts!.create(s, single));
    if (!made.ok) throw new Error(made.status);
    const singleRef = made.receipt.changes[0];
    const readBook = await enrollment(spec, "bindings", [origin, { at: bindingRev }]);
    const previous = await readBook.run(s => h.contracts!.bindings(s, origin, { at: bindingRev }));
    expect(previous.items.length).toBe(1);
    const smaller = structuredClone(selection);
    smaller.requirements[0].artifact = singleRef;
    const replace = ["replace", bindingRev, smaller] as const;
    const wrong = await enrollment(spec, "rebind", [...replace], hash([scope.path, [], smaller]));
    expect(await wrong.run(s => h.contracts!.rebind(s, ...replace))).toMatchObject({ ok: false, status: "stale" });
    const approved = await enrollment(spec, "rebind", [...replace], hash([scope.path, previous.items, smaller]));
    const reselected = await approved.run(s => h.contracts!.rebind(s, ...replace));
    if (!reselected.ok) throw new Error(reselected.status);
    const inspect = [origin, "save", reselected.bindingRev] as const;
    const membership = hash([scope.path, origin, reselected.bindingRev, "rowCount", "table", singleRef, ["r10"]]);
    const onlyOne = await enrollment(spec, "check", [...inspect], membership);
    expect((await onlyOne.run(s => h.contracts!.check(s, ...inspect))).status).toBe("satisfied");
    const more = { ...single, expectedRev: singleRef.rev, op: "more", parts: first.parts.slice(1) };
    const extend = await enrollment(spec, "revise", [more]);
    expect((await extend.run(s => h.artifacts!.revise(s, more))).ok).toBe(true);
    expect((await onlyOne.run(s => h.contracts!.check(s, ...inspect))).status).toBe("unresolved");
  } finally { await h.close(); }
});

for (const disk of [false, true]) {
  test("private assembly validates the real staged destination in the owning Pi writer " + (disk ? "on disk" : "in memory"), async () => {
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
    const seats = new Seats(disk ? host.durable : undefined, host.log, settings);
    seats.settingsOf = async () => settings;
    const changed = { ...target, rev: "new" };
    const stock = stockArtifacts(host, seats, {
      async confirmed(binding, intent, receipt, tx) {
        const doc = await tx.doc(effectDoc, intent.op, null);
        return binding.current() && doc.writes === 1 && doc.target === intent.target && same(receipt.changes, [changed]);
      },
    });
    try {
      const origin = { assignment: "empty", attempt: "attempt" };
      const input = { ...request(), chat: undefined, turn: undefined, root: "root", workflows: ["kit-night-watch"], files: ["@global/TURN.md"], origin };
      const { basis, scope } = await controller.enroll(input);
      const workflow = basis.contracts[0];
      const grant = await enrollment(input, "resolve", [workflow]);
      const r = await grant.run(s => stock.contracts.resolve(s, workflow));
      if (r.status !== "resolved") throw new Error(r.status);
      const selection = { work: origin, basis, workflow, state: "empty" as const, contractDigest: r.digest,
        proof: basis.sources[0], comparison: basis.sources[0] };
      const review = await enrollment(input, "rebind", ["select", null, selection], hash(["absent", scope.path, origin]));
      const selected = await review.run(s => stock.contracts.rebind(s, "select", null, selection));
      if (!selected.ok) throw new Error(selected.status);
      const access = { kind: "effect", op: "op", index: 0, action: "save", bindingRev: selected.bindingRev,
        target: target.id, argsDigest: hash([changed]) } as const;
      const writer = await controller.enroll({ ...input, grant: "writer", access });
      const intent = { op: access.op, index: 0, kind: access.action, argsDigest: access.argsDigest,
        actor: scope.principal, basis, origin, target: target.id };
      await writer.effect(intent, async s => {
        await expect(stock.effect(s, { ...intent, argsDigest: "other" }, "save", async () => true)).rejects.toThrow();
        await stock.effect(s, intent, "save", async ({ binding, commits, auth, seat }) => {
          expect(binding.lease.root).toBe("root");
          const prepared = await commits.prepare(s, intent, "save");
          if (!prepared.prepared) throw new Error();
          const { fence } = prepared;
          expect(auth.held(fence)).toBe(true);
          const attempt = (destination: string) => seat.harness.commit(async tx => {
            const doc = await tx.doc(effectDoc, intent.op, null);
            doc.writes++;
            doc.target = destination;
            await commits.decide(s, fence, {
              state: "committed", fence: fence.id, receipt: { op: intent.op, index: 0, seq: "1", attempt: origin.attempt,
                state: "committed", prior: [], changes: [changed], resultRefs: [] },
            }, { tx, seat, auth, scope: s });
          }, seat.own);
          await expect(attempt("else")).rejects.toThrow();
          expect((await seat.harness.snapshot(effectDoc, intent.op, seat.own))?.writes ?? 0).toBe(0);
          await attempt(intent.target);
          expect((await commits.recover(s, intent.op, intent.index))?.state).toBe("committed");
          expect((await seat.harness.snapshot(effectDoc, intent.op, seat.own))?.writes).toBe(1);
        });
      });
      expect(await writer.barrier(s => inventory(host, s))).toBe("ready");
    } finally {
      await stock.close();
      await seats.close();
    }
  });
}
