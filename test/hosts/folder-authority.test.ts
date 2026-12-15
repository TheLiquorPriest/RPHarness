import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AuthorityLimits, AuthorityUse, EffectIntent, FenceDecision, Ref, StockTraceRecord, TrustedRunScope, WorkEvent, WorkLimits,
} from "../../src/contract";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { digest, inventory, withAuthority } from "../../src/harness/authority";
import { createFolderHost, type FolderController, type FolderEnrollment, type FolderHost } from "../../src/hosts/folder";
import { KIT_SEED } from "../../src/testing/kit/seed";
import { layFolderSeed } from "./folder-kit";

const { user, chat, session, turn } = KIT_SEED.scope;
const target: Ref = { space: "space", id: "item", rev: "v1", kind: "item", digest: "d1" };
const use = { kind: "summary", target } as const satisfies AuthorityUse;
const key = randomBytes(32);
const limits: AuthorityLimits = {
  rows: 5, bytes: 4096, scan: 32, preview: 128, chunk: 256, nodes: 100, depth: 8, documentBytes: 8192,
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
      async inventory(_, found) {
        files = [...found];
        return { current: () => held, release() {} };
      },
    },
  });
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "authority-"));
  now = 1;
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

test("only the owning committed decision admits recovery after principal change", async () => {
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
    const reply = await host.contracts!.prepare(s, intent, "save");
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
      await expect(host.contracts!.prepare(s, intent, "save")).rejects.toThrow();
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
