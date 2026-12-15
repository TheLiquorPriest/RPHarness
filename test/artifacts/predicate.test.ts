// §5.contracts. Exercise the held folder scope and real Pi assembly in both directions.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definitionRef, hash } from "../../src/artifacts/declarations";
import { same } from "../../src/artifacts/store";
import type {
  ArtifactsApi, AuthorityUse, ContractFences, ContractsApi, Definition, EffectIntent, FenceDecision, Ref,
} from "../../src/contract";
import { Seats } from "../../src/durable/seats";
import { createHarness } from "../../src/harness";
import { artifactTarget } from "../../src/harness/authority-artifacts";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { stockArtifacts } from "../../src/harness/stock-artifacts";
import { createFolderHost, type FolderController, type FolderEnrollment, type FolderHost } from "../../src/hosts/folder";
import { KIT_SEED } from "../../src/testing/kit/seed";
import { layFolderSeed } from "../hosts/folder-kit";

const { user, session } = KIT_SEED.scope;
const origin = { assignment: "catalog", attempt: "first" };
const destination: Ref = { space: "pool", id: "result", rev: "1", kind: "item", digest: hash("result") };
const spec: FolderEnrollment = {
  user, chat: undefined, session, root: "root", space: destination.space, principal: "writer", generation: "g1",
  grant: "fixture", revision: "r1", expires: 500, checkpoint: "initial", origin,
  files: ["@global/TURN.md"], workflows: ["roster"], access: { kind: "summary", target: destination },
};
const definition: Definition = { version: 3, storage: "document", parts: [
  { key: "member", repeat: "mNN", type: "text", min: 1 }, { key: "tail", type: "text" },
] };
const header = { version: 1, definitions: { group: definition }, uses: [{
  id: "chosen", definition: "group@3", role: "editor", require: "locked", fresh: "pinned", scope: "work",
  when: { field: "memberCount", op: "gt", value: 1 }, before: ["save"],
}] };
const result = defineDocFamily<{ writes: number }, null>({ kind: "fixture.members", version: 1,
  scope: "session", family: true, initial: () => ({ writes: 0 }), checkpointWhen: () => true });

let dir: string;
let key: Uint8Array;
let controller: FolderController;
let host: FolderHost;
let held: boolean;

async function open() {
  host = await createFolderHost({
    dir, user, durable: true, clock: { now: () => 1, setTimeout: () => undefined, clearTimeout() {} },
    authority: {
      key, connect(c) { controller = c; },
      registry: () => ({ rev: "1", actions: ["save"], roles: ["editor"], predicates: ["memberCount"] }),
      limits: () => ({ rows: 10, bytes: 4096, scan: 32, preview: 128, chunk: 256, nodes: 1000, depth: 30,
        documentBytes: 8192, pieces: 8, observers: 4, graph: 20, inputBytes: 1024, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 }),
      async hold() { return { current: () => held, release() {} }; },
      async inventory() { return { current: () => held, release() {} }; },
    },
  });
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "members-"));
  key = randomBytes(32);
  held = true;
  await layFolderSeed(KIT_SEED, dir);
  await writeFile(join(dir, "files", ".workflows", "roster.md"), "---\ncontracts: " + JSON.stringify(header) + "\n---\n");
  await open();
});
afterEach(async () => {
  try { await host.close(); } finally { await rm(dir, { recursive: true, force: true }); }
});

function grant(action: keyof ArtifactsApi | keyof ContractsApi, args: unknown[], checkpoint = "initial", role?: string) {
  const target = artifactTarget(spec.space, spec.generation, action, args, role);
  return controller.enroll({ ...spec, grant: hash([target, checkpoint]), checkpoint, access: { kind: "artifact", target, action } });
}

async function select(contracts: ContractsApi, artifacts: ArtifactsApi, keys = ["m09"]) {
  const { basis, scope } = await controller.enroll(spec);
  const workflow = basis.contracts[0];
  const r = await (await grant("resolve", [workflow])).run(s => contracts.resolve(s, workflow));
  if (r.status !== "resolved") throw new Error(r.status);
  const part = (key: string) => ({ key, value: key, sources: basis.sources });
  const add = { artifact: "group", definition: definitionRef(workflow, "group", definition), op: "add",
    expectedRev: null, basis, parts: ["tail", ...keys].map(part) };
  const made = await (await grant("create", [add])).run(s => artifacts.create(s, add));
  if (!made.ok) throw new Error(made.status);
  const ref = made.receipt.changes[0];
  const selection = { work: origin, workflow, basis, contractDigest: r.digest, comparison: basis.sources[0],
    state: "declared" as const, requirements: [{ state: "bound", use: "chosen", artifact: ref }] as
      [{ state: "bound"; use: string; artifact: Ref }] };
  const args = ["select", null, selection] as const;
  const pick = await grant("rebind", [...args], hash(["absent", scope.path, origin]));
  const selected = await pick.run(s => contracts.rebind(s, ...args));
  if (!selected.ok) throw new Error(selected.status);
  const { bindingRev } = selected;
  const membership = (ordered: string[]) => hash([scope.path, origin, bindingRev, "memberCount", "chosen", ref, ordered]);
  const exact = membership([...keys].sort());
  const edit = { ...add, expectedRev: ref.rev, op: "insert", parts: [part("m01")] };
  const revise = async (api: ArtifactsApi) => (await grant("revise", [edit])).run(s => api.revise(s, edit));
  const check = async (checkpoint: string) => (await grant("check", [origin, "save", bindingRev], checkpoint))
    .run(s => contracts.check(s, origin, "save", bindingRev));
  const intent = (op: string): EffectIntent => ({ op, index: 0, actor: scope.principal, origin, basis,
    kind: "save", target: destination.id, argsDigest: hash([destination]) });
  const writer = (i: EffectIntent, checkpoint = exact) => controller.enroll({ ...spec, checkpoint, grant: i.op,
    access: { kind: "effect", op: i.op, index: i.index, target: i.target, argsDigest: i.argsDigest, action: "save", bindingRev } });
  return { exact, membership, check, bindingRev, ref, revise, intent, writer, scope, add, parts: made.revision.parts };
}

for (const disk of [false, true]) {
  test("the Pi writer joins the actual current cut after authority acquisition " + (disk ? "on SQLite" : "in memory"), async () => {
    const settings = DEFAULT_SETTINGS.durable;
    const seats = new Seats(disk ? host.durable : undefined, host.log, settings);
    seats.settingsOf = async () => settings;
    const stock = stockArtifacts(host, seats, {
      async confirmed(binding, intent, receipt, tx) {
        return binding.current() && (await tx.doc(result, intent.op, null)).writes === 1 &&
          same(receipt.changes, [destination]);
      },
    });
    try {
      const f = await select(stock.contracts, stock.artifacts);
      expect((await f.check(f.exact)).status).toBe("satisfied");
      for (const bad of ["1", f.membership(["tail"]), f.membership(["m09", "m01"])])
        expect((await f.check(bad)).status).toBe("unresolved");
      const i = f.intent("apply");
      await (await f.writer(i)).effect(i, s => stock.effect(s, i, "save", async ({ seat, auth, commits, binding }) => {
        expect(binding.lease.root).toBe(spec.root);
        const p = await commits.prepare(s, i, "save");
        if (!p.prepared) throw new Error();
        expect(p.fence.pinned).toContainEqual(f.ref);
        expect(p.fence.pinned).toContainEqual({ space: spec.space, kind: "predicate", id: "memberCount",
          rev: f.bindingRev, digest: f.exact });
        expect(p.fence.pinned.some(r => r.kind === "acl" && r.id === f.ref.id)).toBe(true);
        expect(await f.revise(stock.artifacts)).toMatchObject({ status: "conflict" });
        await seat.harness.commit(async tx => {
          (await tx.doc(result, i.op, null)).writes++;
          await commits.decide(s, p.fence, { state: "committed", fence: p.fence.id,
            receipt: { state: "committed", op: i.op, index: 0, attempt: origin.attempt, seq: "1",
              prior: [], changes: [destination], resultRefs: [] } }, { scope: s, auth, seat, tx });
        }, seat.own);
        expect((await commits.recover(s, i.op, 0))?.state).toBe("committed");
        expect((await seat.harness.snapshot(result, i.op, seat.own))?.writes).toBe(1);
      }));
      const revoked = f.intent("revoked");
      let entered = false;
      try {
        await expect((await f.writer(revoked)).effect(revoked, s => stock.effect(s, revoked, "save", async ({ commits }) => {
          entered = true;
          held = false;
          return commits.prepare(s, revoked, "save");
        }))).rejects.toThrow();
        expect(entered).toBe(true);
      } finally { held = true; }
      const race = f.intent("race");
      await (await f.writer(race)).effect(race, s => stock.effect(s, race, "save", async ({ commits }) => {
        // Lease and view already obtained. A real edit precedes the writer.
        expect((await f.revise(stock.artifacts)).ok).toBe(true);
        await expect(commits.prepare(s, race, "save")).rejects.toThrow("unresolved");
        expect(await commits.recover(s, race.op, 0)).toBeUndefined();
      }));
      expect((await f.check(f.exact)).status).toBe("unresolved");
    } finally {
      await stock.close();
      await seats.close();
    }
  });
}

// The folder coordinator owns local effects. Model a separate producer by
// enrolling its exact use under the signed grant before a private dispatch.
// Ordinary operations still use the real folder authority and file checks.
function participant() {
  let peer!: ContractFences;
  const operations = new Map<string, AuthorityUse>();
  const decisions = new Map<string, FenceDecision>();
  const authority = host.authority!;
  const harness = createHarness({ ...host,
    authority: { ...authority, async acquire() {
      const lease = await authority.acquire();
      if (!lease) return;
      const use = operations.get(lease.scope.grant.digest);
      return use ? { ...lease, use } : lease;
    } },
    contracts: { ...host.contracts!, connect(handle) { peer = handle; },
      async decision(_, op) { return decisions.get(op); } },
  });
  const enroll = async (i: EffectIntent, checkpoint: string, bindingRev: string) => {
    const g = await controller.enroll({ ...spec, grant: i.op, checkpoint });
    operations.set(g.scope.grant.digest, { kind: "effect", intent: i, action: "save", local: false, bindingRev });
    return {
      prepare: () => g.run(s => peer.prepare(s, i, "save", { bindingRev })),
      recover() {
        operations.set(g.scope.grant.digest, { kind: "recover", op: i.op, index: i.index });
        return g.run(s => peer.decision(s, i.op, i.index));
      },
      finish(d: FenceDecision) {
        decisions.set(i.op, d);
        return g.run(s => peer.finish(s, i.op, i.index, d));
      },
    };
  };
  return { harness, enroll };
}

test("private createHarness prepare keeps the exempt target pinned through reopen and recovery", async () => {
  let p = participant();
  try {
    const f = await select(p.harness.contracts!, p.harness.artifacts!);
    const i = f.intent("peer");
    const bad = await p.enroll(f.intent("wrong"), f.membership(["m01"]), f.bindingRev);
    await expect(bad.prepare()).rejects.toThrow("unresolved");
    expect(await bad.recover()).toBeUndefined();
    const operation = await p.enroll(i, f.exact, f.bindingRev);
    const prepared = await operation.prepare();
    if (!prepared.prepared) throw new Error();
    expect(prepared.fence.pinned).toEqual([]);
    held = false;
    try { await expect(operation.prepare()).rejects.toThrow(); }
    finally { held = true; }
    expect(await f.revise(p.harness.artifacts!)).toMatchObject({ status: "conflict" });
    await p.harness.close();
    await host.close();
    await open();
    p = participant();
    const original = await p.enroll(i, f.exact, f.bindingRev);
    expect(await original.prepare()).toEqual({ ...prepared, checks: expect.any(Array) });
    expect(await f.revise(p.harness.artifacts!)).toMatchObject({ status: "conflict" });
    const fence = prepared.fence.id;
    expect(await original.recover()).toEqual({ state: "unresolved", fence });
    await expect(original.prepare()).rejects.toThrow();
    const abort = { state: "aborted" as const, cause: "cancel", fence };
    expect(await original.finish(abort)).toEqual(abort);
    expect((await f.revise(p.harness.artifacts!)).ok).toBe(true);
    const late = await p.enroll(f.intent("late"), f.exact, f.bindingRev);
    await expect(late.prepare()).rejects.toThrow("unresolved");
  } finally { await p.harness.close(); }
});

test("a real multi-member cut needs both the lock and its exact role witness", async () => {
  const p = participant();
  try {
    const f = await select(p.harness.contracts!, p.harness.artifacts!, ["m09", "m03"]);
    expect((await f.check(f.membership(["m09", "m03"]))).status).toBe("unresolved");
    const witness = hash([f.scope.path, f.ref.id, f.scope.principal, "editor", f.scope.grant.rev]);
    const checkpoint = hash([f.exact, witness]);
    const unlocked = await p.enroll(f.intent("draft"), checkpoint, f.bindingRev);
    expect(await unlocked.prepare()).toMatchObject({ prepared: false, checks: [{ status: "unlocked" }] });
    const lock = { ...f.add, op: "lock", expectedRev: f.ref.rev, parts: f.parts, role: "editor" };
    const writer = await grant("lock", [lock], "initial", "editor");
    expect((await writer.run(s => p.harness.artifacts!.lock(s, lock))).ok).toBe(true);
    expect(await unlocked.prepare()).toMatchObject({ prepared: false, checks: [] });
    const missing = await p.enroll(f.intent("missing"), f.exact, f.bindingRev);
    await expect(missing.prepare()).rejects.toThrow("unresolved");
    const operation = await p.enroll(f.intent("authorized"), checkpoint, f.bindingRev);
    const prepared = await operation.prepare();
    if (!prepared.prepared) throw new Error();
    const abort = { state: "aborted" as const, cause: "cancel", fence: prepared.fence.id };
    expect(await operation.finish(abort)).toEqual(abort);
  } finally { await p.harness.close(); }
});
