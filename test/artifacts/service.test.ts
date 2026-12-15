// §5.contracts. Invented data on the existing folder fixture and both Pi Durable stores.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { ContractFences, ContractHeader, Definition, EffectIntent, FenceDecision, JsonObject, Receipt, Ref, Selection, TrustedScope } from "../../src/contract";
import { bench } from "../files/support";
import { createArtifactService } from "../../src/artifacts/service";
import { access, artifactRef, type Authority, bindings, type Existing, type Options, revisions, same } from "../../src/artifacts/store";
import { definitionRef, hash } from "../../src/artifacts/declarations";
import { workflowRef } from "../../src/files/workflows";
import type { WorkflowEntry } from "../../src/files/api";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

const space = "isle";
const ref = (id: string): Ref => ({ id, kind: "source", space, rev: "1", digest: hash(id) });
const s: TrustedScope = { host: "host", user: "reader", chat: undefined, principal: "writer", path: { space, branch: "main", epoch: "1" },
  generation: "first", grant: ref("grant") };
const reader = { ...s, principal: "visitor" };
const basis = { scope: s.path, sources: [], reads: [], contracts: [] };
const work = { assignment: "day", attempt: "one", run: "run" };
const part = (value: string) => ({ key: "shade", value, sources: [] });
const reference = ref("catalog");
const schema = { version: 2, storage: "document" as const, fields: { shade: "text" as const, count: "number?" as const } };
const definition = definitionRef(reference, "record", schema);
const create = { artifact: "fold", definition, expectedRev: null, op: "one", basis, parts: [part("abc🌕xyz")] };
const use = { id: "start", definition: "record@2", role: "maker", scope: "day", before: ["release"], require: "locked", fresh: "current" } as const;
const data: ContractHeader = { version: 1, definitions: {}, uses: [{ ...use, before: ["release"] }] };
const windowDoc = defineDocFamily<{ rev: string; lock: string; body: JsonObject; parts?: string; pin?: string }, null>({
  kind: "fixture.window", version: 1, scope: "session", family: true, initial: () => ({ rev: "", lock: "", body: {} }), checkpointWhen: () => true,
});

function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  expect(result).toMatchObject({ ok: true });
  return result as Extract<T, { ok: true }>;
}

async function fixture(disk: boolean, header: ContractHeader | undefined = data) {
  const b = await bench();
  cleanup.push(b.close);
  const settings = DEFAULT_SETTINGS.durable;
  const open = () => new Seats(disk ? b.host.durable : undefined, b.host.log, settings);
  let seats = open();
  const owner = { user: s.user, session: "library" };
  const entry: WorkflowEntry = { name: "choice", source: { path: "choice.md", level: "global", hash: "one" },
    header: { contracts: structuredClone(header) as unknown as JsonObject }, phases: [], replaces: [] };
  const workflow = workflowRef(space, entry);
  const peer = new Map<string, FenceDecision>();
  const denied = new Set<string>();
  let internal: ContractFences;
  const state = { role: true, held: true, local: true, refuse: false, lose: false, lostFinish: false, recoveryOnly: false, bindingRev: "", keys: ["z03", "z15"], valid: true };
  const auth: Authority = {
    lookup: (name, version) => name === "record" && version === 2 ? { origin: reference, definition: schema } : undefined,
    scope: n => n === "day", predicate: n => n === "pieceCount" ? "number" : undefined,
    workflows: () => [entry], workflow: n => n === entry.name ? entry : undefined,
    definition: r => same(r, definition) ? schema : undefined,
    right: () => true, role: (_, who, role) => who === "writer" && state.role && ["maker", "judge"].includes(role) ? ref(role) : undefined,
    absent: () => "verified",
    principal: () => true, workPath: () => s.path,
    visible: r => r.space === space, work: w => same(w, work),
    review: (rows, sel) => same(sel.comparison, ref(rows[0]?.rev ?? "none")) && (sel.state !== "empty" || same(sel.proof, ref("empty"))),
    appliesTo: () => true, basis: () => state.valid ? "current" : "stale",
    predicateValue: (w, rule, artifact, proof) => proof.digest ===
      hash([s.path, w, state.bindingRev, "pieceCount", rule.id, artifact, state.keys]),
    async confirmed(intent, receipt, tx) {
      if (tx && (await tx.doc(windowDoc, intent.op, null)).rev !== receipt.seq) return false;
      return [receipt.destinationRef, ...receipt.changes, ...receipt.resultRefs].some(r => r?.id === intent.target && r.rev === "1");
    },
    checkpoint: () => ({ bindingRev: state.bindingRev, local: state.local }), held: () => state.held,
  };
  const options: Options = {
    releaseAction: "release",
    now: () => 10, cursorKey: new Uint8Array([1, 2, 3]), limits: () => ({ chunk: 4, rows: 10, bytes: 8192, nodes: 1000, depth: 30, documentBytes: 65536, scan: 20 }),
    hold: () => seats.hold(owner, settings), withAuthority: (_, mode, run) => {
      if (state.recoveryOnly && mode !== "recover") throw new Error("revoked");
      return run(auth);
    },
    port: {
      registry: async () => ({ rev: "1", actions: ["release"], roles: ["maker", "judge"], predicates: ["pieceCount"] }),
      connect(h) { internal = h; },
      async prepare(scope, intent, action, proof) {
        const { op, index, basis } = intent;
        const bindingRev = state.bindingRev;
        if (proof.bindingRev !== bindingRev) throw new Error("conflict");
        const id = createHash("sha256").update(JSON.stringify([scope, intent, action, bindingRev], (_, v) =>
          v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v)).digest("hex");
        const old = peer.get(op);
        if (old && (old.fence !== id || old.state !== "unresolved")) throw new Error("conflict");
        if (!old && (state.refuse || denied.has(id))) {
          denied.add(id);
          return { prepared: false, denied: id, checks: [] };
        }
        peer.set(op, { state: "unresolved", fence: id });
        if (state.lose) throw new Error("timeout");
        return { prepared: true, checks: [], fence: { id, op, index, action, basis, scope: scope.path, bindingRev,
          grant: scope.grant, pinned: [ref("private")] } };
      },
      async finish(_, op, __, decision) {
        if (peer.get(op)?.fence !== decision.fence) throw new Error("conflict");
        peer.set(op, decision);
        if (state.lostFinish) throw new Error("timeout");
        return decision;
      },
      async decision(_, op) { return peer.get(op); },
    },
  };
  let service = createArtifactService(options);
  cleanup.push(async () => { service.commits.close(); await seats.close(); });
  const r = await service.contracts.resolve(s, workflow);
  if (r.status !== "resolved") throw new Error(JSON.stringify(r));
  const selection = { work, workflow, contractDigest: r.digest, basis };
  const declared = (artifact?: Ref, rev = "none"): Selection => ({ ...selection, comparison: ref(rev), state: "declared",
    requirements: [artifact ? { state: "bound", use: "start", artifact } : { state: "pending", use: "start" }] });
  const choose = async (op: string, artifact?: Ref) => {
    const result = ok(await service.contracts.rebind(s, op, state.bindingRev || null, declared(artifact, state.bindingRev || "none")));
    state.bindingRev = result.bindingRev;
    return result.bindingRev;
  };
  return { state, auth, selection, declared, choose, entry, peer, options,
    async writer(op: string, run: (existing: Existing) => Promise<unknown>, rollBack = false) {
      const held = await options.hold(s);
      try {
        await held.seat.harness.commit(async tx => {
          (await tx.doc(windowDoc, op, null)).rev = "1";
          await run({ scope: s, seat: held.seat, tx, auth });
          if (rollBack) throw new Error("rollback");
        }, held.seat.own);
      } finally { held.release(); }
    },
    get internal() { return internal; },
    get service() { return service; },
    async reopen() {
      service.commits.close();
      expect(seats.live(owner)).toBe(false);
      await seats.close();
      seats = open();
      service = createArtifactService(options);
    },
    async check() { return (await service.contracts.check(s, work, "release", state.bindingRev)).status; },
  };
}

test("standalone content, bounded Unicode pages, CAS and immutable history on Pi SQLite after reopen", async () => {
  const f = await fixture(true);
  const a = f.service.artifacts;
  const first = ok(await a.create(s, create));
  expect(await a.create(s, create)).toEqual(first);
  expect(await a.create(s, { ...create, parts: [part("other")] })).toMatchObject({ status: "conflict" });
  const expectedRev = first.revision.rev;
  const base = { ...create, expectedRev };
  const share = ok(await a.share(s, { ...base, op: "share", aclRev: first.revision.aclRev, recipient: "visitor", rights: ["read"] }));
  const request = { from: 0, to: 8, scan: 1 };
  const p = await a.read(reader, "fold", expectedRev, "shade", request);
  expect(p).toMatchObject({ text: "abc", next: 3 });
  expect((await a.read(reader, "fold", expectedRev, "shade", { ...request, from: 3, cursor: p.cursor })).text).toBe("🌕xy");
  expect(await a.read(s, "fold", expectedRev, "shade", { ...request, from: 3, cursor: p.cursor })).toMatchObject({ unavailable: "stale" });
  expect(await a.revise(reader, { ...base, op: "blocked" })).toMatchObject({ status: "forbidden" });
  const race = await Promise.all(["blue", "green"].map(color => a.revise(s, { ...base, op: color, parts: [part(color)] })));
  expect(race.filter(reply => reply.ok)).toHaveLength(1);
  expect(race.find(reply => !reply.ok)).toMatchObject({ status: "conflict" });
  const second = ok(race.find(reply => reply.ok)!);
  expect(second.revision.parts).not.toEqual(first.revision.parts);
  await f.reopen();
  const reopened = f.service.artifacts;
  expect((await reopened.read(reader, "fold", expectedRev, "shade", { from: 0, to: 8 })).text).toBe("abc🌕xyz");
  expect((await reopened.diff(s, "fold", expectedRev, second.revision.rev, {})).items).toMatchObject([{ key: "shade" }]);
  const page = await reopened.history(s, "fold", { limit: 1 });
  expect(page.items[0]?.rev).toBe(expectedRev);
  expect((await reopened.history(s, "fold", { limit: 1, cursor: page.next })).items[0]?.rev).toBe(second.revision.rev);
  expect((await reopened.list(reader, {})).items).toHaveLength(1);
  ok(await reopened.share(s, { ...base, op: "remove", expectedRev: second.revision.rev, aclRev: share.revision.aclRev, recipient: "visitor", rights: [] }));
  expect((await reopened.read(reader, "fold", expectedRev, "shade", request)).unavailable).toBe("forbidden");
  expect((await reopened.list(reader, {})).items).toHaveLength(0);
});

test("pending selection, binding, actual lock, stale role and amendment keep earlier evidence", async () => {
  const f = await fixture(false);
  const { artifacts: a, contracts: c } = f.service;
  expect(await f.check()).toBe("unresolved");
  const pending = await f.choose("pick");
  expect(await f.check()).toBe("missing");
  const { revision } = ok(await a.create(s, create));
  const base = { ...create, expectedRev: revision.rev };
  const artifact = artifactRef(revision);
  const attached = ok(await a.bind(s, { ...base, op: "attach", bindingRev: pending,
    selection: { ...f.selection, state: "bound", use: "start", artifact } }));
  f.state.bindingRev = attached.affected[0]!.rev;
  expect(await f.check()).toBe("unlocked");
  expect((await c.bindings(s, work, { at: pending })).items[0]?.state).toBe("pending");
  expect(await a.lock(s, { ...base, op: "wrong", parts: [], role: "maker" })).toMatchObject({ status: "stale" });
  const locked = ok(await a.lock(s, { ...base, op: "lock", parts: revision.parts, role: "maker" }));
  expect(await f.check()).toBe("satisfied");
  f.state.role = false;
  expect(await f.check()).toBe("forbidden");
  f.state.role = true;
  expect(await a.revise(s, { ...base, op: "revise", parts: [part("grey")] })).toMatchObject({ status: "conflict" });
  const amend = { ...base, op: "amend", lock: locked.attestation.ref, parts: [part("red")] as [ReturnType<typeof part>], reasonRef: ref("reason") };
  expect(await a.amend(s, { ...amend, lock: ref("missing") })).toMatchObject({ status: "stale" });
  const changed = ok(await a.amend(s, amend));
  expect(await f.check()).toBe("stale");
  expect((await a.attestations(s, artifact, {})).items).toEqual([locked.attestation]);
  expect(await c.rebind(s, "bad", f.state.bindingRev, f.declared(artifactRef(changed.revision)))).toMatchObject({ status: "stale" });
  await f.choose("next", artifactRef(changed.revision));
  expect(await f.check()).toBe("unlocked");
  f.entry.source.hash = "changed";
  expect(await f.check()).toBe("changed_definition");
});

test("decline, approval and newer pinned revision are independent", async () => {
  const f = await fixture(false, { ...data, uses: [{ ...data.uses[0]!, require: "approved", signer: "judge", fresh: "pinned" }] });
  const a = f.service.artifacts;
  const { revision } = ok(await a.create(s, create));
  const base = { ...create, expectedRev: revision.rev, role: "judge" };
  await f.choose("pick", artifactRef(revision));
  expect(await f.check()).toBe("approval_needed");
  expect(ok(await a.sign(s, { ...base, op: "decline", decision: "decline" })).attestation.kind).toBe("decline");
  expect(await f.check()).toBe("approval_needed");
  expect(ok(await a.sign(s, { ...base, op: "approve", decision: "approve" })).attestation.kind).toBe("approval");
  ok(await a.revise(s, { ...base, op: "next", parts: [part("two")] }));
  expect(await f.check()).toBe("satisfied");
  expect((await a.attestations(s, artifactRef(revision), {})).items.map(a => a.kind)).toEqual(["decline", "approval"]);
});

test("explicit empty requires proof and cannot be inferred from absence", async () => {
  const f = await fixture(false, { ...data, uses: [] });
  const c = f.service.contracts;
  expect((await c.bindings(s, work, {})).bindingRev).toBeNull();
  const empty = { ...f.selection, comparison: ref("none"), state: "empty" as const };
  expect(await c.rebind(s, "bad", null, { ...empty, proof: ref("no") })).toMatchObject({ ok: false });
  f.state.bindingRev = ok(await c.rebind(s, "ok", null, { ...empty, proof: ref("empty") })).bindingRev;
  expect(await f.check()).toBe("satisfied");
});

function attachWindow(f: Awaited<ReturnType<typeof fixture>>) {
  async function snapshot(id: string) {
    const held = await f.options.hold(s);
    try { return (await held.seat.harness.snapshot(windowDoc, id, held.seat.own))!; }
    finally { held.release(); }
  }
  const bridge: NonNullable<Authority["windows"]> = {
    async write(tx, id, previous, changes, _, orderedKeys) {
      const head = await tx.doc(windowDoc, id, null);
      expect(head.rev || undefined).toBe(previous?.rev);
      const refs: Ref[] = JSON.parse(head.parts ?? "[]");
      const merged = new Map(refs.map(p => [p.part!, p]));
      const window = { ...ref(id), kind: "window", rev: crypto.randomUUID() };
      const doc = await tx.doc(windowDoc, window.rev, null);
      for (const change of changes) {
        doc.body[change.key] = change.value;
        merged.set(change.key, { ...window, kind: "window-part", part: change.key, digest: hash(change.value) });
      }
      const parts = (orderedKeys ?? [...merged.keys()]).map(k => merged.get(k)!);
      head.rev = doc.rev = window.rev;
      head.parts = doc.parts = JSON.stringify(parts);
      head.lock = "";
      return { window, parts };
    },
    async lock(tx, window, parts, proof) {
      const head = await tx.doc(windowDoc, window.id, null);
      if (head.rev !== window.rev || !same(JSON.parse(head.parts!), parts)) return false;
      head.lock = (await tx.doc(windowDoc, window.rev, null)).lock = proof.digest;
      return true;
    },
    async valid(window, parts, lock, tx) {
      const doc = tx ? await tx.doc(windowDoc, window.rev, null) : await snapshot(window.rev);
      return doc.rev === window.rev && doc.lock === (lock?.digest ?? "") && same(JSON.parse(doc.parts!), parts);
    },
    identified: (w, n) => w.id === n,
    async current(window, tx) {
      return (tx ? await tx.doc(windowDoc, window.id, null) : await snapshot(window.id)).rev === window.rev;
    },
    async pin(tx, window, id, held) {
      const head = await tx.doc(windowDoc, window.id, null);
      if (head.rev !== window.rev || head.pin !== (held ? undefined : id)) return false;
      if (held) head.pin = id;
      else delete head.pin;
      return true;
    },
    async value(p, tx) { return (tx ? await tx.doc(windowDoc, p.rev, null) : await snapshot(p.rev)).body[p.part!]!; },
    async slice(p, from, to) { return String((await snapshot(p.rev)).body[p.part!]).slice(from, to); },
  };
  f.auth.windows = bridge;
  return { bridge, snapshot };
}

test("the same Pi transaction writes and locks the real window, refusing cycles and wrong revisions", async () => {
  const d = { storage: "window" as const, version: 1, parts: [
    { key: "segment", repeat: "sNN", min: 1, type: "record" as const, fields: { label: "text" as const, parent: "part?" as const } },
  ] };
  const f = await fixture(false, { version: 1, definitions: { board: d },
    uses: [{ ...data.uses[0]!, window: "board", definition: "board@1" }] });
  const def = definitionRef(f.selection.workflow, "board", d);
  f.auth.definition = r => same(r, def) ? d : undefined;
  attachWindow(f);
  const a = f.service.artifacts;
  const one = { key: "s01", value: { label: "x" }, sources: [] };
  const base = { ...create, artifact: "board", definition: def, parts: [one] };
  expect(await a.create(s, { ...base, parts: [{ ...one, value: { ...one.value, parent: "s01" } }] })).toMatchObject({ ok: false });
  const { revision } = ok(await a.create(s, base));
  await f.choose("pick", artifactRef(revision));
  expect(await f.check()).toBe("unlocked");
  const lock = ok(await a.lock(s, { ...base, op: "lock", expectedRev: revision.rev, role: "maker", parts: revision.parts }));
  expect(await f.check()).toBe("satisfied");
  const held = await f.options.hold(s);
  try {
    expect((await held.seat.harness.snapshot(windowDoc, "board", held.seat.own))?.lock).toBe(lock.attestation.digest);
    await held.seat.harness.commit(async tx => { (await tx.doc(windowDoc, revision.parts[0]!.rev, null)).rev = "changed"; }, held.seat.own);
  } finally { held.release(); }
  expect(await f.check()).toBe("stale");
});

const middle = { key: "z15", value: { label: "high" }, sources: [ref("leaf")] };
const earlier = { key: "z03", value: { label: "low", parent: "z15" }, sources: [] };
const end = { key: "anchor", value: "last", sources: [] };
const order = ["z03", "z15", "anchor"];

async function ordered(storage: "document" | "window", fresh: "current" | "pinned" = "current") {
  const d: Definition = { storage, version: 4, parts: [
    { key: "piece", repeat: "zNN", min: 1, type: "record", fields: { label: "text", parent: "part?" } },
    { key: "anchor", type: "text" },
  ] };
  const f = await fixture(true, { version: 1, definitions: { layout: d },
    uses: [{ ...data.uses[0]!, definition: "layout@4", fresh,
      ...(fresh === "current" && { when: { field: "pieceCount", op: "gte" as const, value: 2 } }),
      ...(storage === "window" && { window: "board" }) }] });
  const def = definitionRef(f.selection.workflow, "layout", d);
  f.auth.definition = r => same(r, def) ? d : undefined;
  const base = { ...create, artifact: "board", definition: def, parts: [middle, end, earlier] };
  return { f, base };
}

test("part declarations order repeats independently of edits and edges, while fields retain entry order", async () => {
  const { f, base } = await ordered("document");
  const a = f.service.artifacts;
  const { revision } = ok(await a.create(s, base));
  expect(revision.parts.map(p => p.part)).toEqual(order);
  await f.choose("pick", artifactRef(revision));
  f.state.keys = ["z15"];
  expect(await f.check()).toBe("unresolved");
  f.state.keys = ["z03", "z15"];
  expect(await f.check()).toBe("unlocked");
  const input = { ...base, op: "lock", expectedRev: revision.rev, parts: revision.parts, role: "maker" };
  expect(await a.lock(s, { ...input, parts: [...revision.parts].reverse() })).toMatchObject({ status: "stale" });
  const locked = ok(await a.lock(s, input));
  expect(await f.check()).toBe("satisfied");
  const amended = ok(await a.amend(s, { ...input, op: "edit", reasonRef: ref("why"), lock: locked.attestation.ref,
    parts: [{ ...end, value: "next" }, { ...middle, key: "z01" }], relock: true }));
  expect(amended.revision.parts.map(p => p.part)).toEqual(["z01", ...order]);
  expect(await f.check()).toBe("unresolved");
  f.state.keys = ["z01", "z03", "z15"];
  await f.choose("renew", artifactRef(amended.revision));
  expect(await f.check()).toBe("satisfied");
  f.auth.predicateValue = () => undefined;
  expect(await f.check()).toBe("unresolved");

  const fields = await fixture(false);
  const entries = [part("draft"), { key: "count", value: 2, sources: [] }];
  for (const parts of [entries, [...entries].reverse()]) {
    const artifact = parts[0]!.key;
    const custom = ok(await fields.service.artifacts.create(s, { ...create, artifact, op: artifact, parts }));
    expect(custom.revision.parts.map(p => p.part)).toEqual(parts.map(p => p.key));
  }
});

test("a pending or altered use cannot suppress a declared condition", async () => {
  const { f, base } = await ordered("document");
  await f.choose("pending");
  expect(await f.check()).toBe("unresolved");
  const { revision } = ok(await f.service.artifacts.create(s, { ...base, parts: [end, middle] }));
  const rev = await f.choose("select", artifactRef(revision));
  f.state.keys = ["z15"];
  expect(await f.check()).toBe("satisfied");
  const schema = f.auth.definition;
  f.auth.definition = () => undefined;
  expect(await f.check()).toBe("unresolved");
  f.auth.definition = schema;
  await access(f.options, s, "write", async ctx => {
    const book = (await ctx.get(bindings, work, rev))!;
    book.rows[0].use!.before = ["other"];
    await ctx.put(bindings, book, work, rev);
  });
  await f.reopen();
  expect(await f.check()).toBe("changed_definition");
});

test("an exempt window pins the exact live cut, ACL and selection through refusal, withdrawal and recovery", async () => {
  const { f, base } = await ordered("window");
  const { bridge, snapshot } = attachWindow(f);
  const { revision } = ok(await f.service.artifacts.create(s, { ...base, parts: [end, middle] }));
  const target = artifactRef(revision);
  const bindingRev = await f.choose("pick", target);
  f.state.keys = ["z15"];
  f.state.role = false;
  expect(await f.check()).toBe("satisfied");
  const current = bridge.current!;
  delete bridge.current;
  expect(await f.check()).toBe("unresolved");
  bridge.current = async () => false;
  expect(await f.check()).toBe("unresolved");
  let inspected: Parameters<typeof bridge.pin>[0] | undefined;
  bridge.current = (w, tx) => {
    inspected = tx;
    return current(w, tx);
  };
  const reserve = bridge.pin;
  bridge.pin = (tx, w, id, held) => {
    if (held) expect(inspected).toBe(tx);
    return reserve(tx, w, id, held);
  };
  const visible = f.auth.visible;
  f.auth.visible = r => r.id !== "leaf" && visible(r);
  expect(await f.check()).toBe("forbidden");
  f.auth.visible = visible;
  const right = f.auth.right;
  f.auth.right = (_, __, r) => r !== "interpret";
  expect(await f.check()).toBe("forbidden");
  f.auth.right = right;
  const intent = { op: "refuse", index: 0, actor: s.principal, origin: work, basis, target: "out", kind: "save", argsDigest: "a" };
  f.state.refuse = true;
  expect((await f.service.commits.prepare(s, intent, "release")).prepared).toBe(false);
  expect((await snapshot("board")).pin).toBeUndefined();
  f.state.refuse = false;
  const pin = bridge.pin;
  const checkpoint = f.auth.checkpoint;
  bridge.pin = async (...args) => {
    const pinned = await pin(...args);
    f.auth.checkpoint = () => undefined;
    return pinned;
  };
  const withdrawn = { ...intent, op: "withdraw" };
  await expect(f.service.commits.prepare(s, withdrawn, "release")).rejects.toThrow("unresolved");
  f.auth.checkpoint = checkpoint;
  bridge.pin = pin;
  expect((await snapshot("board")).pin).toBeUndefined();
  expect(await f.internal.decision(s, withdrawn.op, 0)).toBeUndefined();
  const revise = { ...base, expectedRev: target.rev, op: "edit", parts: [earlier] };
  const share = { ...revise, op: "share", aclRev: revision.aclRev, recipient: "visitor", rights: [] };
  for (const local of [true, false]) {
    f.state.local = local;
    const op = local ? "own" : "other";
    const request = { ...intent, op };
    const p = local ? await f.service.commits.prepare(s, request, "release") :
      await f.internal.prepare(s, request, "release", { bindingRev });
    if (!p.prepared) throw new Error();
    if (local) expect(p.fence.pinned.some(r => r.kind === "window" && r.rev === revision.parts[0].rev)).toBe(true);
    await f.reopen();
    expect((await snapshot("board")).pin).toBe(p.fence.id);
    expect(await f.service.artifacts.revise(s, revise)).toMatchObject({ status: "conflict" });
    expect(await f.service.artifacts.share(s, share)).toMatchObject({ status: "conflict" });
    expect(await f.service.contracts.rebind(s, "other-selection", bindingRev, f.declared(target, bindingRev)))
      .toMatchObject({ status: "conflict" });
    const abort = { state: "aborted" as const, fence: p.fence.id, cause: "cancel" };
    f.state.recoveryOnly = true;
    if (local) expect(await f.service.commits.abort(s, op, 0, abort.cause)).toEqual(abort);
    else {
      f.peer.set(op, abort);
      expect(await f.internal.finish(s, op, 0, abort)).toEqual(abort);
    }
    f.state.recoveryOnly = false;
    expect((await snapshot("board")).pin).toBeUndefined();
  }
  ok(await f.service.artifacts.share(s, share));
  ok(await f.service.artifacts.revise(s, revise));
  expect(await f.check()).toBe("unresolved");
});

test("an earlier window part can arrive last without changing old refs, sources or diff positions", async () => {
  const { f, base } = await ordered("window", "pinned");
  const { bridge, snapshot } = attachWindow(f);
  const draft = ok(await f.service.artifacts.create(s, { ...base, parts: [end] })).revision;
  const edit = { ...base, expectedRev: draft.rev, op: "insert", parts: [middle, earlier] };
  const write = bridge.write;
  bridge.write = (tx, id, previous, changes, reason) => write(tx, id, previous, changes, reason);
  expect(await f.service.artifacts.revise(s, edit)).toMatchObject({ status: "stale" });
  await f.reopen();
  expect((await snapshot("board")).rev).toBe(draft.parts[0]!.rev);
  expect((await f.service.artifacts.history(s, "board", {})).items).toEqual([draft]);
  bridge.write = async (...args) => {
    expect(args[5]).toEqual(order);
    expect(args[3].map(p => p.key)).toEqual(order.slice(0, 2));
    return write(...args);
  };
  const { revision } = ok(await f.service.artifacts.revise(s, edit));
  bridge.write = write;
  expect(revision.parts.map(p => p.part)).toEqual(order);
  expect(revision.parts[2]).toEqual(draft.parts[0]);
  expect(JSON.parse((await snapshot("board")).parts!)).toEqual(revision.parts);
  const diff = await f.service.artifacts.diff(s, "board", draft.rev, revision.rev, {});
  expect(diff.items.map(i => i.key)).toEqual(order.slice(0, 2));
  const seal = { ...base, op: "seal", expectedRev: revision.rev, parts: revision.parts, role: "maker" };
  await f.choose("pick", artifactRef(revision));
  const locked = ok(await f.service.artifacts.lock(s, seal));
  const amend = { ...seal, op: "change", reasonRef: ref("reason"), lock: locked.attestation.ref,
    parts: [{ ...end, value: "next" }] as [typeof end] };
  bridge.write = async (...args) => {
    const result = await write(...args);
    result.parts.reverse();
    return result;
  };
  expect(await f.service.artifacts.amend(s, amend)).toMatchObject({ status: "stale" });
  bridge.write = async (...args) => {
    const result = await write(...args);
    // The writer returned the right bytes through a different immutable ref.
    const redirected = result.parts[0]!;
    const doc = await args[0].doc(windowDoc, result.window.rev, null);
    doc.body[redirected.part!] = earlier.value;
    redirected.rev = result.window.rev;
    doc.parts = JSON.stringify(result.parts);
    return result;
  };
  expect(await f.service.artifacts.amend(s, amend)).toMatchObject({ status: "stale" });
  bridge.write = write;
  await expect(f.writer("outer", e => f.service.inTransaction(e).amend(s, amend), true)).rejects.toThrow("rollback");
  await f.reopen();
  expect((await snapshot("board")).lock).toBe(locked.attestation.digest);
  const next = ok(await f.service.artifacts.amend(s, amend)).revision;
  expect(next.parts.slice(0, 2)).toEqual(revision.parts.slice(0, 2));
  await f.reopen();
  expect(await f.check()).toBe("satisfied");
  expect((await f.service.artifacts.read(s, "board", revision.rev, "anchor", { from: 0, to: 4 })).text).toBe("last");
  const visible = f.auth.visible;
  f.auth.visible = r => r.id !== "leaf" && visible(r);
  expect(await f.check()).toBe("forbidden");
  expect((await f.service.artifacts.history(s, "board", {})).unavailable).toBe("forbidden");
  f.auth.visible = visible;
  const value = bridge.value;
  bridge.value = (p, tx) => value(p.part === "anchor" ? next.parts[2]! : p, tx);
  expect(await f.check()).toBe("stale");
  expect(await f.service.artifacts.lock(s, seal)).toMatchObject({ status: "stale" });
  bridge.value = value;
  expect(await f.check()).toBe("satisfied");
});

test("an older self-consistent revision in submission order cannot be sealed, signed or consumed", async () => {
  const { f, base } = await ordered("document");
  const a = f.service.artifacts;
  const { revision } = ok(await a.create(s, base));
  const old = await access(f.options, s, "write", async ctx => {
    const stored = (await ctx.get(revisions, "board", revision.rev))!;
    stored.parts.reverse();
    stored.revision.parts = stored.parts.map(p => p.ref);
    stored.revision.contentDigest = hash([base.definition, stored.parts.map(p => [p.ref, p.sources]), undefined]);
    await ctx.put(revisions, stored, "board", revision.rev);
    return stored.revision;
  });
  await f.reopen();
  await f.choose("pick", artifactRef(old));
  expect(await f.check()).toBe("stale");
  const input = { ...base, expectedRev: revision.rev, role: "maker" };
  expect(await f.service.artifacts.lock(s, { ...input, op: "seal", parts: old.parts })).toMatchObject({ status: "stale" });
  expect(await f.service.artifacts.sign(s, { ...input, op: "approve", decision: "approve" })).toMatchObject({ status: "stale" });
  expect((await f.service.artifacts.attestations(s, artifactRef(old), {})).items).toEqual([]);
});

test("automatic release rechecks exempt membership inside acceptance and rolls back a changed witness", async () => {
  const { f, base } = await ordered("document");
  f.state.keys = ["z15"];
  f.state.role = false;
  const { revision } = ok(await f.service.artifacts.create(s, { ...base, parts: [middle, end] }));
  await f.choose("select", artifactRef(revision));
  const text = "🌕";
  const part = { ...ref("span"), digest: createHash("sha256").update(text).digest("hex") };
  const intent = { op: "emit", index: 0, kind: "automatic", actor: s.principal, origin: work, basis,
    target: part.id, argsDigest: hash([part, 0]) };
  const receipt = { op: intent.op, index: 0, state: "committed" as const, changes: [], prior: [],
    resultRefs: [part], seq: "1" as const, attempt: work.attempt };
  const p = await f.service.commits.preEmission(s, intent, part, 0);
  if (!p.prepared) throw new Error();
  await f.reopen();
  const { commits } = f.service;
  const accept = () => f.writer(intent.op, e => commits.accept(s, p.fence, receipt, part, 0, e));
  f.state.keys = ["z03", "z15"];
  await expect(accept()).rejects.toThrow("stale");
  expect((await commits.recover(s, intent.op, 0))?.state).toBe("unresolved");
  const emitted: string[] = [];
  const send = () => commits.emit(s, intent.op, 0, part, 0, text, {
    async accepted(_, __, delta) { emitted.push(delta); return "placed"; },
  });
  expect(await send()).toBe("uncertain");
  expect(emitted).toEqual([]);
  const edit = { ...base, expectedRev: revision.rev, op: "insert", parts: [earlier] };
  expect(await f.service.artifacts.revise(s, edit)).toMatchObject({ status: "conflict" });
  f.state.keys = ["z15"];
  await accept();
  expect(await f.service.artifacts.revise(s, edit)).toMatchObject({ status: "conflict" });
  expect(await send()).toBe("placed");
  expect(emitted).toEqual([text]);
  ok(await f.service.artifacts.revise(s, edit));
});

test("no release before selection or a required lock, and invalidation after prepare holds publication", async () => {
  const f = await fixture(true);
  const { artifacts: a, commits } = f.service;
  const text = " 🌕";
  const partRef = { ...ref("reply"), digest: createHash("sha256").update(text).digest("hex") };
  const intent: EffectIntent = { op: "release", index: 1, kind: "automatic", actor: s.principal, origin: work, basis, target: partRef.id, argsDigest: hash([partRef, 1]) };
  const receipt: Receipt & { state: "committed" } = { op: intent.op, index: 1, state: "committed", changes: [], prior: [],
    resultRefs: [partRef], seq: "1", attempt: work.attempt };
  const prepare = () => commits.preEmission(s, intent, partRef, 1);
  await expect(commits.preEmission(s, { ...intent, op: "unselected" }, partRef, 1)).rejects.toThrow();
  const { revision } = ok(await a.create(s, create));
  const base = { ...create, expectedRev: revision.rev };
  await f.choose("pick", artifactRef(revision));
  const unlocked = { ...intent, op: "unlocked" };
  expect((await commits.preEmission(s, unlocked, partRef, 1)).prepared).toBe(false);
  const locked = ok(await a.lock(s, { ...base, op: "lock", parts: revision.parts, role: "maker" }));
  expect((await commits.preEmission(s, unlocked, partRef, 1)).prepared).toBe(false);
  const p = await prepare();
  if (!p.prepared) throw new Error(JSON.stringify(p));
  f.state.held = false;
  const accept = (existing: Existing) => f.service.commits.accept(s, p.fence, receipt, partRef, 1, existing);
  await expect(f.writer(intent.op, accept)).rejects.toThrow();
  await expect(accept(undefined as unknown as Existing)).rejects.toThrow();
  await f.reopen();
  expect((await f.service.commits.recover(s, intent.op, 1))?.state).toBe("unresolved");
  const amend = { ...base, op: "amend", lock: locked.attestation.ref, parts: [part("red")] as [ReturnType<typeof part>], reasonRef: ref("reason") };
  expect(await f.service.artifacts.amend(s, amend)).toMatchObject({ status: "conflict" });
  expect(await f.service.commits.emit(s, intent.op, 1, partRef, 1, text, {})).toBe("refused");
  expect(await f.service.commits.emit(s, intent.op, 1, partRef, 1, text, {
    async accepted() { throw new Error("unexpected"); },
  })).toBe("uncertain");
  f.state.held = true;
  await expect(f.writer(intent.op, e => f.service.commits.accept(s, p.fence, receipt, partRef, 2, e))).rejects.toThrow();
  await f.writer(intent.op, accept);
  f.state.lostFinish = true;
  await expect(f.service.commits.recover(s, intent.op, 1)).rejects.toThrow("timeout");
  await f.reopen();
  const placed: string[] = [];
  const sink = { accepted: async (_: unknown, __: unknown, delta: string) => { placed.push(delta); return "placed" as const; } };
  await expect(f.service.commits.emit(s, intent.op, 1, partRef, 1, "other", sink)).rejects.toThrow();
  expect(placed).toEqual([]);
  expect(await f.service.commits.emit(s, intent.op, 1, partRef, 1, text, sink)).toBe("placed");
  expect(placed).toEqual([text]);
  ok(await f.service.artifacts.amend(s, amend));
  expect(await f.check()).toBe("stale");
});

test("a deferred host effect stays fenced through timeout until the peer records an exact decision", async () => {
  const f = await fixture(false);
  const { artifacts: a } = f.service;
  const { revision } = ok(await a.create(s, create));
  const base = { ...create, expectedRev: revision.rev };
  await f.choose("pick", artifactRef(revision));
  ok(await a.lock(s, { ...base, op: "lock", parts: revision.parts, role: "maker" }));
  f.state.local = false;
  const intent = { op: "later", index: 2, kind: "deferred", actor: s.principal, origin: work, basis, target: "note", argsDigest: "digest" };
  const p = await f.internal.prepare(s, intent, "release", { bindingRev: f.state.bindingRev });
  if (!p.prepared) throw new Error(JSON.stringify(p));
  const abort = { state: "aborted" as const, cause: "cancelled", fence: p.fence.id };
  await expect(f.internal.finish(s, "later", 2, abort)).rejects.toThrow();
  expect(await f.internal.decision(s, "later", 2)).toMatchObject({ state: "unresolved" });
  const share = { ...base, op: "share", aclRev: revision.aclRev, recipient: "visitor", rights: [] };
  expect(await a.share(s, share)).toMatchObject({ status: "conflict" });
  f.peer.set("later", abort);
  expect(await f.service.commits.recover(s, "later", 2)).toEqual(abort);
  ok(await a.share(s, share));
});

test("an unproved legacy gap is unknown and an existing Pi writer rolls back the receipt with its own effect", async () => {
  const f = await fixture(false);
  f.auth.absent = () => "unknown";
  expect((await f.service.contracts.bindings(s, work, {})).unavailable).toBe("unknown");
  expect(await f.service.contracts.rebind(s, "pick", null, f.declared())).toMatchObject({ status: "unresolved" });
  const held = await f.options.hold(s);
  try {
    await expect(held.seat.harness.commit(async tx => {
      const api = f.service.inTransaction({ scope: s, seat: held.seat, tx, auth: f.auth });
      ok(await api.create(s, create));
      throw new Error("interrupt");
    }, held.seat.own)).rejects.toThrow("interrupt");
  } finally { held.release(); }
  expect((await f.service.artifacts.list(s, {})).items).toEqual([]);
  const { revision } = ok(await f.service.artifacts.create(s, create));
  f.auth.definition = () => undefined;
  expect(await f.service.artifacts.definitionAt(s, create.artifact, revision.rev)).toEqual(schema);
});

test("a standalone document needs no workflow, and pagination never changes the reader or crosses an ACL epoch", async () => {
  const f = await fixture(false);
  f.auth.workflow = () => undefined;
  const a = f.service.artifacts;
  const revision = ok(await a.create(s, create)).revision;
  const shared = ok(await a.share(s, { ...create, expectedRev: revision.rev, op: "share", aclRev: revision.aclRev, recipient: "visitor", rights: ["read"] }));
  ok(await a.create(s, { ...create, artifact: "other", op: "second" }));
  const only = await a.list(reader, { scan: 1 });
  expect(only).toMatchObject({ more: false, high: null, oldest: null });
  expect(only.through).not.toBe("1");
  expect(only.asOf).not.toMatch(/^\d+$/);
  const extra = ok(await a.create(s, { ...create, artifact: "extra", op: "extra" })).revision;
  expect((await a.list(reader, {})).asOf).toBe(only.asOf);
  ok(await a.share(s, { ...create, artifact: "extra", op: "extra-share", expectedRev: extra.rev,
    aclRev: extra.aclRev, recipient: "visitor", rights: ["read"] }));
  const first = await a.list(reader, { scan: 1 });
  expect(first).toMatchObject({ more: true, high: null, oldest: null });
  expect(first.next).not.toMatch(/^\d+\./);
  expect((await a.list(reader, { scan: 1, cursor: first.next })).items[0]?.artifact).toBe("extra");
  expect((await a.list(reader, { after: first.through! })).items[0]?.artifact).toBe("extra");
  expect((await a.list(reader, { after: "1" })).unavailable).toBe("stale");
  expect((await a.list(reader, { scan: 1, cursor: first.next + "x" })).unavailable).toBe("stale");
  expect((await a.list(s, { scan: 1, cursor: first.next })).unavailable).toBe("stale");
  expect((await a.list(s, { bytes: 1 })).unavailable).toBe("overloaded");
  expect((await a.read(s, "fold", revision.rev, "shade", { from: 0, to: 8, signal: AbortSignal.abort() })).unavailable).toBe("cancelled");
  ok(await a.share(s, { ...create, expectedRev: revision.rev, op: "remove", aclRev: shared.revision.aclRev, recipient: "visitor", rights: [] }));
  expect((await a.list(reader, { scan: 1, cursor: first.next })).unavailable).toBe("stale");
  f.service.commits.close();
  expect(await a.create(s, { ...create, artifact: "third", op: "third" })).toMatchObject({ ok: false });
});

const deferred: EffectIntent = { op: "paired", index: 3, actor: s.principal, kind: "deferred", origin: work, basis,
  target: "note", argsDigest: hash(["blue"]) };
const destination = { state: "committed" as const, op: deferred.op, index: deferred.index, attempt: work.attempt,
  changes: [], resultRefs: [], prior: [], seq: "1" as const, destinationRef: ref("note") };

async function paired(local: boolean) {
  const f = await fixture(true, { ...data, uses: [] });
  f.state.local = local;
  f.state.bindingRev = ok(await f.service.contracts.rebind(s, "empty", null, { ...f.selection, comparison: ref("none"),
    state: "empty", proof: ref("empty") })).bindingRev;
  f.options.port.registry = async () => ({ rev: "1", actions: ["release", "note"], predicates: [], roles: [] });
  return f;
}

test("an independent refusal unwinds the first pin and a delayed retry cannot acquire it", async () => {
  const f = await paired(true);
  const prepare = () => f.service.commits.prepare(s, deferred, "note");
  f.state.refuse = true;
  expect((await prepare()).prepared).toBe(false);
  f.state.refuse = false;
  await f.reopen();
  expect(await f.internal.decision(s, deferred.op, 3)).toMatchObject({ state: "aborted" });
  await expect(prepare()).rejects.toThrow();
  expect((await f.service.commits.prepare(s, { ...deferred, op: "other" }, "note")).prepared).toBe(true);
});

test("only the coordinator can abort after a lost prepare and a rolled back effect", async () => {
  const f = await paired(true);
  const prepare = () => f.service.commits.prepare(s, deferred, "note");
  f.state.lose = true;
  await expect(prepare()).rejects.toThrow("timeout");
  await f.reopen();
  f.state.lose = false;
  const result = await prepare();
  if (!result.prepared) throw new Error("refused");
  const { fence } = result;
  expect(fence.pinned).not.toContainEqual(ref("private"));
  expect(await prepare()).toEqual(result);
  const decision = { fence: fence.id, state: "committed" as const, receipt: destination };
  await expect(f.writer(deferred.op, e => f.service.commits.decide(s, fence, decision, e), true)).rejects.toThrow("rollback");
  expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("unresolved");
  f.peer.set(deferred.op, { state: "aborted", fence: fence.id, cause: "wrong" });
  await expect(f.service.commits.recover(s, deferred.op, 3)).rejects.toThrow();
  f.peer.set(deferred.op, { state: "unresolved", fence: fence.id });
  f.state.recoveryOnly = true;
  const abort = await f.service.commits.abort(s, deferred.op, 3, "rollback");
  expect(abort).toEqual({ state: "aborted", fence: fence.id, cause: "rollback" });
  expect(f.peer.get(deferred.op)).toEqual(abort);
});

test("existing peer pins survive stale proof, mismatched requests and invalid receipts under the same key", async () => {
  const f = await paired(false);
  const prepare = () => f.internal.prepare(s, deferred, "note", { bindingRev: f.state.bindingRev });
  const result = await prepare();
  if (!result.prepared) throw new Error("refused");
  expect(await prepare()).toEqual(result);
  await expect(f.internal.prepare(s, { ...deferred, target: "other" }, "note", { bindingRev: f.state.bindingRev })).rejects.toThrow();
  await expect(f.internal.prepare({ ...s, generation: "other" }, deferred, "note", { bindingRev: f.state.bindingRev })).rejects.toThrow();
  f.state.valid = false;
  await expect(prepare()).rejects.toThrow("unresolved");
  await f.reopen();
  f.state.recoveryOnly = true;
  const decision = { fence: result.fence.id, state: "committed" as const, receipt: destination };
  for (const bad of [{ seq: "" }, { seq: "01" }, { seq: 2 }, { attempt: "different" }, { index: 1 },
    { destinationRef: ref("wrong") }, { destinationRef: { ...ref("note"), rev: "2" } },
    { destinationRef: { ...ref("note"), space: "other" } }]) {
    f.peer.set(deferred.op, { ...decision, receipt: { ...destination, ...bad } } as FenceDecision);
    await expect(f.service.commits.recover(s, deferred.op, 3)).rejects.toThrow();
    expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("unresolved");
  }
  f.peer.set(deferred.op, decision);
  expect(await f.internal.finish(s, deferred.op, 3, decision)).toEqual(decision);
  expect(await f.service.commits.recover(s, deferred.op, 3)).toEqual(decision);
  f.state.recoveryOnly = false;
  f.state.valid = true;
  await expect(prepare()).rejects.toThrow();
});

test("a peer refusal is durable and cannot turn positive when the missing lock arrives", async () => {
  const f = await fixture(true);
  const { revision } = ok(await f.service.artifacts.create(s, create));
  await f.choose("pick", artifactRef(revision));
  f.state.local = false;
  const prepare = () => f.internal.prepare(s, deferred, "release", { bindingRev: f.state.bindingRev });
  expect((await prepare()).prepared).toBe(false);
  await f.reopen();
  ok(await f.service.artifacts.lock(s, { ...create, op: "lock", expectedRev: revision.rev, parts: revision.parts, role: "maker" }));
  f.state.recoveryOnly = true;
  expect((await prepare()).prepared).toBe(false);
  const wrong = cancellation("other", deferred, "release");
  f.peer.set(deferred.op, wrong.decision);
  await expect(f.internal.prepare(s, deferred, "release", wrong)).rejects.toThrow("conflict");
  const proof = cancellation(f.state.bindingRev, deferred, "release");
  f.peer.set(deferred.op, proof.decision);
  expect(await f.internal.prepare(s, deferred, "release", proof)).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
  await f.reopen();
  expect(await f.internal.prepare(s, deferred, "release", proof)).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
  f.state.recoveryOnly = false;
  await expect(f.internal.prepare(s, { ...deferred, kind: "other" }, "release", { bindingRev: f.state.bindingRev })).rejects.toThrow();
  expect((await f.internal.prepare(s, { ...deferred, index: 4 }, "release", { bindingRev: f.state.bindingRev })).prepared).toBe(true);
});

test("a hidden basis, source, principal or definition prevents reads, returned revisions and receipt replay", async () => {
  const f = await fixture(false);
  const { artifacts: a, contracts: c } = f.service;
  const readBasis = { ...basis, sources: [ref("origin")], contracts: [ref("policy")],
    reads: [{ scope: s.path, query: ref("query"), collection: ref("set"), visibility: ref("access") }] };
  const input = { ...create, basis: readBasis, parts: [{ ...part("x"), sources: [ref("source")] }] };
  const first = ok(await a.create(s, input)).revision;
  const base = { ...create, expectedRev: first.rev };
  const shared = ok(await a.share(s, { ...base, op: "share", aclRev: first.aclRev, recipient: "visitor", rights: ["read", "interpret"] }));
  const next = ok(await a.revise(s, { ...base, op: "revise", parts: [part("two")] })).revision;
  await f.choose("pick", artifactRef(next));
  const lock = { ...create, op: "lock", expectedRev: next.rev, role: "maker", parts: next.parts };
  ok(await a.lock(s, lock));
  for (const id of ["origin", "policy", "query", "set", "access", "source", definition.id]) {
    f.auth.visible = r => r.id !== id;
    expect((await a.read(reader, first.artifact, first.rev, "shade", { from: 0, to: 1 })).unavailable).toBe("forbidden");
    expect((await a.history(reader, first.artifact, {})).items).toEqual([]);
    expect((await a.diff(reader, first.artifact, first.rev, next.rev, {})).unavailable).toBe("forbidden");
    await expect(a.definitionAt(reader, first.artifact, first.rev)).rejects.toThrow();
    expect(await a.create(s, input)).toMatchObject({ ok: false, status: "forbidden" });
  }
  f.auth.visible = () => true;
  f.auth.principal = id => id !== reader.principal;
  expect((await a.list(s, {})).items).toEqual([]);
  expect((await a.attestations(s, artifactRef(next), {})).items).toEqual([]);
  expect(await a.lock(s, lock)).toMatchObject({ ok: false, status: "forbidden" });
  expect(await a.share(s, { ...base, op: "late", expectedRev: next.rev, aclRev: shared.revision.aclRev,
    recipient: "another", rights: ["read"] })).toMatchObject({ ok: false, status: "forbidden" });
  f.auth.principal = id => id !== s.principal;
  expect((await c.bindings(reader, work, {})).items).toEqual([]);
  f.auth.principal = () => true;
  f.state.role = false;
  expect(await a.lock(s, lock)).toMatchObject({ ok: false, status: "forbidden" });
  f.auth.definition = () => ({ ...schema, version: 3 });
  expect(await a.definitionAt(reader, first.artifact, first.rev)).toEqual(schema);
  f.auth.right = (_, __, right) => right !== "interpret";
  await expect(a.definitionAt(reader, first.artifact, first.rev)).rejects.toThrow();
});

test("binding history and replay require every selected reference and the original work path", async () => {
  const f = await fixture(false);
  const { artifacts: a, contracts: c } = f.service;
  const r = ok(await a.create(s, create)).revision;
  const selection = { ...f.declared(artifactRef(r)), basis: { ...basis, sources: [ref("selection")] } };
  const rev = ok(await c.rebind(s, "select", null, selection)).bindingRev;
  f.auth.visible = v => v.id !== definition.id;
  expect(await c.resolve(s, f.selection.workflow)).toEqual({ status: "forbidden" });
  f.state.bindingRev = rev;
  for (const id of ["selection", "none", r.artifact, f.selection.workflow.id, reference.id]) {
    f.auth.visible = v => v.id !== id;
    expect(await c.bindings(s, work, { at: rev })).toMatchObject({ unavailable: "forbidden", items: [], asOf: "" });
    expect(await c.rebind(s, "select", null, selection)).toMatchObject({ ok: false, status: "forbidden" });
    expect(await c.rebind(s, "change", rev, f.declared(undefined, rev))).toMatchObject({ ok: false, status: "forbidden" });
    expect((await c.check(s, work, "release", rev)).owner).toBeNull();
  }
  f.auth.visible = () => true;
  for (const path of [{ ...s.path, epoch: "2" }, { ...s.path, reality: "elsewhere" }, { ...s.path, branch: "east" }]) {
    f.auth.workPath = () => path;
    expect((await c.bindings(s, work, {})).unavailable).toBe("forbidden");
    expect(await f.check()).toBe("forbidden");
    expect((await a.history({ ...s, path }, r.artifact, {})).items).toEqual([]);
    await expect(a.definitionAt({ ...s, path }, r.artifact, r.rev)).rejects.toThrow();
  }
  f.auth.workPath = () => s.path;
  for (const altered of [{ ...s, user: "other" }, { ...s, host: "different" }, { ...s, chat: "room" }]) {
    expect((await a.list(altered, {})).items).toEqual([]);
    expect((await a.read(altered, r.artifact, r.rev, "shade", { from: 0, to: 1 })).unavailable).toBe("forbidden");
  }
});

test("equivalent structured fields have canonical Unicode chunks and retain nested reference authorization", async () => {
  const f = await fixture(true);
  const stored = { version: 1, storage: "document" as const, fields: {
    shade: { type: "record" as const, fields: { z: "text" as const, a: "ref[]" as const } },
  } };
  const def = definitionRef(reference, "sample", stored);
  f.auth.definition = r => same(r, def) ? stored : undefined;
  const nested = ref("nested");
  const reversed = { rev: nested.rev, kind: nested.kind, space, id: nested.id, digest: nested.digest };
  const z = "a🌕z";
  const inputs = [{ z, a: [nested] }, { a: [reversed], z }];
  const results = [];
  for (const [i, value] of inputs.entries()) {
    const key = String(i);
    results.push(ok(await f.service.artifacts.create(s, { ...create, op: key, artifact: key, definition: def,
      parts: [{ key: "shade", value, sources: [] }] })).revision);
  }
  expect(results[0]!.parts[0]?.digest).toBe(results[1]!.parts[0]?.digest);
  await f.reopen();
  const a = f.service.artifacts;
  const pages = [];
  for (const r of results) {
    const parts = [];
    let from = 0;
    let cursor: string | undefined;
    do {
      const p = await a.read(s, r.artifact, r.rev, "shade", { from, to: 1024, scan: 1, cursor });
      expect(p.unavailable).toBeUndefined();
      parts.push([p.from, p.to, p.total, p.text]);
      from = p.to;
      cursor = p.cursor;
    } while (cursor);
    expect(JSON.parse(parts.map(x => x[3]).join(""))).toEqual(inputs[0]);
    pages.push(parts);
  }
  expect(pages[0]).toEqual(pages[1]);
  f.auth.visible = r => r.id !== nested.id;
  const r = results[0]!;
  expect((await a.read(s, r.artifact, r.rev, "shade", { from: 0, to: 12 })).unavailable).toBe("forbidden");
  expect((await a.list(s, {})).items).toEqual([]);
  await expect(a.definitionAt(s, r.artifact, r.rev)).rejects.toThrow();
});

test("a revoked coauthor cannot recover a receipt or an old range even after a new grant", async () => {
  const f = await fixture(false);
  const a = f.service.artifacts;
  const r = ok(await a.create(s, create)).revision;
  const grant = ok(await a.share(s, { ...create, op: "grant", expectedRev: r.rev, aclRev: r.aclRev,
    recipient: reader.principal, rights: ["read", "write", "interpret"] })).revision;
  const update = { ...create, expectedRev: grant.rev, op: "update", parts: [part("0123456789")] };
  const written = ok(await a.revise(reader, update)).revision;
  const range = { from: 0, to: 10, scan: 1 };
  const first = await a.read(reader, written.artifact, written.rev, "shade", range);
  expect(first.next).toBe(4);
  const revoke = ok(await a.share(s, { ...create, op: "revoke", expectedRev: written.rev, aclRev: grant.aclRev,
    recipient: reader.principal, rights: [] })).revision;
  expect(await a.revise(reader, update)).toMatchObject({ ok: false, status: "forbidden" });
  await expect(a.definitionAt(reader, written.artifact, written.rev)).rejects.toThrow();
  ok(await a.share(s, { ...create, op: "renew", expectedRev: written.rev, aclRev: revoke.aclRev,
    recipient: reader.principal, rights: ["read", "write", "interpret"] }));
  expect(await a.revise(reader, update)).toMatchObject({ ok: false, status: "forbidden" });
  expect((await a.read(reader, written.artifact, written.rev, "shade",
    { ...range, cursor: first.cursor, from: first.next! })).unavailable).toBe("stale");
  expect(await a.definitionAt(reader, written.artifact, written.rev)).toEqual(schema);
});

test("a different shared fence field leaves the coordinator pinned until explicit abort", async () => {
  const f = await paired(true);
  const prepare = f.options.port.prepare;
  f.options.port.prepare = async (...args) => {
    const answer = await prepare(...args);
    if (answer.prepared) answer.fence.bindingRev = "other";
    return answer;
  };
  await expect(f.service.commits.prepare(s, deferred, "note")).rejects.toThrow("conflict");
  const held = await f.internal.decision(s, deferred.op, 3);
  expect(held?.state).toBe("unresolved");
  await expect(f.service.commits.prepare(s, { ...deferred, op: "next" }, "note")).rejects.toThrow("conflict");
  expect(await f.service.commits.abort(s, deferred.op, 3, "mismatch")).toEqual({
    state: "aborted", cause: "mismatch", fence: held!.fence,
  });
});

test("a missing prepare acknowledgement never proves acceptance or refusal", async () => {
  const f = await paired(true);
  const prepare = f.options.port.prepare;
  f.options.port.prepare = async () => { throw new Error("offline"); };
  await expect(f.service.commits.prepare(s, deferred, "note")).rejects.toThrow("offline");
  await f.reopen();
  await expect(f.service.commits.recover(s, deferred.op, 3)).rejects.toThrow("offline");
  expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("unresolved");
  f.options.port.prepare = prepare;
  f.state.refuse = true;
  expect(await f.service.commits.recover(s, deferred.op, 3)).toMatchObject({ state: "aborted", cause: "contract" });
});

function cancellation(bindingRev: string, intent = deferred, action = "note", scope = s) {
  const fence = hash([scope, intent, action, bindingRev]);
  return { bindingRev, decision: { state: "aborted" as const, fence, cause: "cancelled" } };
}

test("opposite owners abort after contention without acquiring one another's pins, even after restart", async () => {
  const f = await fixture(true);
  const rev = ok(await f.service.artifacts.create(s, create)).revision;
  await f.choose("pick", artifactRef(rev));
  const base = { ...create, expectedRev: rev.rev };
  const locked = ok(await f.service.artifacts.lock(s, { ...base, op: "lock", role: "maker", parts: rev.parts }));
  const amend = { ...base, op: "amend", lock: locked.attestation.ref, parts: [part("red")] as [ReturnType<typeof part>], reasonRef: ref("reason") };
  const incoming = { ...deferred, op: "incoming", index: 1 };
  const outgoing = { ...deferred, op: "outgoing", index: 2 };
  f.auth.checkpoint = intent => ({ bindingRev: f.state.bindingRev, local: intent.op === outgoing.op });
  const remote = cancellation(f.state.bindingRev, incoming, "release");
  const local = cancellation(f.state.bindingRev, outgoing, "release");
  let refused = false;
  let loseAnswer = true;
  f.peer.set(incoming.op, { state: "unresolved", fence: remote.decision.fence });
  f.options.port.prepare = async (scope, intent, action, abort) => {
    if (!abort.decision) throw new Error("contended");
    expect([scope, intent, action, abort]).toEqual([s, outgoing, "release", local]);
    expect(await f.internal.decision(scope, intent.op, intent.index)).toEqual(abort.decision);
    refused = true;
    if (loseAnswer) throw new Error("lost");
    return { prepared: false, denied: local.decision.fence, checks: [] };
  };
  await expect(f.service.commits.prepare(s, outgoing, "release")).rejects.toThrow("contended");
  await expect(f.internal.prepare(s, incoming, "release", { bindingRev: f.state.bindingRev })).rejects.toThrow("conflict");
  await f.reopen();
  await expect(f.service.commits.recover(s, outgoing.op, 2)).rejects.toThrow("contended");
  expect(refused).toBe(false);
  f.state.recoveryOnly = true;
  await expect(f.service.commits.recover(s, outgoing.op, 2)).rejects.toThrow("revoked");
  await expect(f.service.commits.abort(s, outgoing.op, 2, "cancelled")).rejects.toThrow("lost");
  expect(refused).toBe(true);
  f.peer.set(incoming.op, remote.decision);
  const registry = f.options.port.registry;
  f.options.port.registry = async () => { throw new Error("revoked"); };
  const exclude = () => f.internal.prepare(s, incoming, "release", remote);
  expect(await exclude()).toEqual({ prepared: false, denied: remote.decision.fence, checks: [] });
  expect(await f.internal.decision(s, incoming.op, 1)).toBeUndefined();
  await f.reopen();
  expect(await exclude()).toEqual({ prepared: false, denied: remote.decision.fence, checks: [] });
  f.state.recoveryOnly = false;
  f.options.port.registry = registry;
  expect(await f.service.artifacts.amend(s, amend)).toMatchObject({ status: "conflict" });
  loseAnswer = false;
  f.state.recoveryOnly = true;
  expect(await f.service.commits.recover(s, outgoing.op, 2)).toEqual(local.decision);
  await f.reopen();
  f.state.recoveryOnly = false;
  expect(await f.internal.prepare(s, incoming, "release", { bindingRev: f.state.bindingRev })).toEqual({ prepared: false, denied: remote.decision.fence, checks: [] });
  expect(await f.service.commits.recover(s, outgoing.op, 2)).toEqual(local.decision);
  ok(await f.service.artifacts.amend(s, amend));
});

test("only a matching bounded coordinator decision can exclude the original prepare", async () => {
  const f = await paired(false);
  const proof = cancellation(f.state.bindingRev);
  const exclude = () => f.internal.prepare(s, deferred, "note", proof);
  const original = f.options.port.decision;
  f.state.recoveryOnly = true;
  await expect(exclude()).rejects.toThrow("unresolved");
  f.options.port.decision = async () => { throw new Error("offline"); };
  await expect(exclude()).rejects.toThrow("offline");
  f.options.port.decision = original;
  for (const d of [{ ...proof.decision, cause: "other" }, { ...proof.decision, fence: "other" },
    { state: "unresolved" as const, fence: proof.decision.fence },
    { state: "committed" as const, fence: proof.decision.fence, receipt: destination }]) {
    f.peer.set(deferred.op, d);
    await expect(exclude()).rejects.toThrow("unresolved");
  }
  f.peer.set(deferred.op, proof.decision);
  for (const scope of [{ ...s, generation: "new" }, { ...s, grant: ref("other") }, { ...s, chat: "other" },
    { ...s, path: { ...s.path, epoch: "next" } }, { ...s, host: "other" }]) {
    await expect(f.internal.prepare(scope, deferred, "note", proof)).rejects.toThrow();
  }
  for (const input of [{ ...deferred, target: "elsewhere" }, { ...deferred, actor: "visitor" }, { ...deferred, index: -1 },
    { ...deferred, argsDigest: "0".repeat(65537) }, { ...deferred, origin: { ...work, attempt: "other" } }]) {
    await expect(f.internal.prepare(s, input, "note", proof)).rejects.toThrow("conflict");
  }
  await expect(f.internal.prepare(s, deferred, "other", proof)).rejects.toThrow("conflict");
  await expect(f.internal.prepare(s, deferred, "note", { ...proof, bindingRev: "other" })).rejects.toThrow("conflict");
  await expect(f.internal.prepare(s, deferred, "note", { ...proof, decision: { ...proof.decision, cause: " " } })).rejects.toThrow("conflict");
  f.state.recoveryOnly = false;
  expect((await f.internal.prepare(s, deferred, "note", { bindingRev: f.state.bindingRev })).prepared).toBe(true);
  f.state.recoveryOnly = true;
  expect(await f.internal.finish(s, deferred.op, 3, proof.decision)).toEqual(proof.decision);
  await expect(exclude()).rejects.toThrow("conflict");
});

test("a racing prepare returns only its prior reservation and finishes on the ordinary recovery path", async () => {
  const f = await paired(false);
  const proof = cancellation(f.state.bindingRev);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  f.options.port.decision = async () => { entered.resolve(); await resume.promise; return proof.decision; };
  const recovering = f.internal.prepare(s, deferred, "note", proof);
  await entered.promise;
  const prepared = await f.internal.prepare(s, deferred, "note", { bindingRev: f.state.bindingRev });
  if (!prepared.prepared) throw new Error("refused");
  f.state.recoveryOnly = true;
  resume.resolve();
  expect(prepared.fence.pinned).toEqual([]);
  expect(await recovering).toEqual({ prepared: true, fence: { ...prepared.fence, pinned: [] }, checks: [] });
  expect(await f.internal.decision(s, deferred.op, 3)).toEqual({ state: "unresolved", fence: proof.decision.fence });
  await f.reopen();
  expect(await f.internal.finish(s, deferred.op, 3, proof.decision)).toEqual(proof.decision);
  await expect(f.internal.prepare(s, deferred, "note", proof)).rejects.toThrow("conflict");
});

test("recovery rechecks the connection and authority after the owner lookup, before recording a negative", async () => {
  const f = await paired(false);
  const proof = cancellation(f.state.bindingRev);
  const authority = f.options.withAuthority;
  let allowed = true;
  f.options.withAuthority = (...args) => {
    if (!allowed) throw new Error("revoked");
    return authority(...args);
  };
  f.options.port.decision = async () => { allowed = false; return proof.decision; };
  await expect(f.internal.prepare(s, deferred, "note", proof)).rejects.toThrow("revoked");
  allowed = true;
  f.options.port.decision = async () => { f.service.commits.close(); return proof.decision; };
  await expect(f.internal.prepare(s, deferred, "note", proof)).rejects.toThrow("unresolved");
  await f.reopen();
  expect((await f.internal.prepare(s, deferred, "note", { bindingRev: f.state.bindingRev })).prepared).toBe(true);
});

test("a durable peer exclusion survives a lost reply and refuses a different binding or owner", async () => {
  const f = await paired(false);
  const proof = cancellation(f.state.bindingRev);
  f.peer.set(deferred.op, proof.decision);
  f.state.recoveryOnly = true;
  await f.internal.prepare(s, deferred, "note", proof);
  await f.reopen();
  expect(await f.internal.prepare(s, deferred, "note", proof)).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
  const altered = cancellation("other");
  f.peer.set(deferred.op, altered.decision);
  await expect(f.internal.prepare(s, deferred, "note", altered)).rejects.toThrow("conflict");
  f.state.bindingRev = "other";
  f.state.recoveryOnly = false;
  await expect(f.internal.prepare(s, deferred, "note", { bindingRev: f.state.bindingRev })).rejects.toThrow("conflict");
  expect(await f.internal.prepare(s, deferred, "note", { bindingRev: proof.bindingRev })).toEqual({
    prepared: false, denied: proof.decision.fence, checks: [],
  });
  await expect(f.service.commits.prepare(s, deferred, "note")).rejects.toThrow("conflict");
});

test("a delayed ordinary admission observes the refusal even if its earlier snapshot was empty", async () => {
  const f = await paired(false);
  const proof = cancellation(f.state.bindingRev);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const authority = f.options.withAuthority;
  f.options.withAuthority = async (scope, mode, run) => {
    if (mode === "write") {
      entered.resolve();
      await resume.promise;
    }
    return authority(scope, mode, run);
  };
  const delayed = f.internal.prepare(s, deferred, "note", { bindingRev: f.state.bindingRev });
  await entered.promise;
  f.peer.set(deferred.op, proof.decision);
  expect((await f.internal.prepare(s, deferred, "note", proof)).prepared).toBe(false);
  resume.resolve();
  expect(await delayed).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
  expect(await f.internal.decision(s, deferred.op, 3)).toBeUndefined();
});

test("a late negative cannot release an existing reservation and a late affirmative cannot revive a cancelled one", async () => {
  const f = await paired(true);
  const original = f.options.port.prepare;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  f.options.port.prepare = async (...args) => {
    const answer = await original(...args);
    entered.resolve();
    await resume.promise;
    return answer;
  };
  const late = f.service.commits.prepare(s, deferred, "note");
  await entered.promise;
  f.options.port.prepare = async () => ({ prepared: false, denied: cancellation(f.state.bindingRev).decision.fence, checks: [] });
  await expect(f.service.commits.prepare(s, deferred, "note")).rejects.toThrow("unresolved");
  expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("unresolved");
  await expect(f.service.commits.prepare(s, { ...deferred, op: "later" }, "note")).rejects.toThrow("conflict");
  const answer = await f.service.commits.abort(s, deferred.op, 3, "cancelled");
  expect(answer).toEqual(cancellation(f.state.bindingRev).decision);
  resume.resolve();
  await expect(late).rejects.toThrow("conflict");
  await f.reopen();
  expect(await f.service.commits.recover(s, deferred.op, 3)).toEqual(answer);
});

test("a raced peer reservation finishes after the coordinator loses the acknowledgement under revoked rights", async () => {
  const f = await paired(true);
  const original = f.options.port.prepare;
  f.options.port.prepare = async () => { throw new Error("offline"); };
  await expect(f.service.commits.prepare(s, deferred, "note")).rejects.toThrow("offline");
  await f.reopen();
  f.state.recoveryOnly = true;
  const proof = cancellation(f.state.bindingRev);
  f.options.port.prepare = async (scope, intent, action, abort) => {
    expect(abort).toEqual(proof);
    expect(await f.internal.decision(scope, intent.op, intent.index)).toEqual(proof.decision);
    // An earlier ordinary prepare won just before the peer's exclusion writer.
    const raced = await original(scope, intent, action, { bindingRev: abort.bindingRev });
    if (!raced.prepared) throw new Error("refused");
    return { ...raced, fence: { ...raced.fence, pinned: [] } };
  };
  f.state.lostFinish = true;
  await expect(f.service.commits.abort(s, deferred.op, 3, "cancelled")).rejects.toThrow("timeout");
  expect(f.peer.get(deferred.op)).toEqual(proof.decision);
  await f.reopen();
  expect(await f.service.commits.recover(s, deferred.op, 3)).toEqual(proof.decision);
  f.state.recoveryOnly = false;
  f.options.port.prepare = original;
  expect((await f.service.commits.prepare(s, { ...deferred, op: "new" }, "note")).prepared).toBe(true);
});

test("only a definitive scoped refusal clears the first pin with mixed peer checks", async () => {
  const f = await paired(true);
  const check = await f.service.contracts.check(s, work, "note", f.state.bindingRev);
  expect(check.status).toBe("satisfied");
  const denied = cancellation(f.state.bindingRev).decision.fence;
  const prepare = () => f.service.commits.prepare(s, deferred, "note");
  f.options.port.prepare = async () => ({ prepared: false, denied, checks: [check, { ...check, status: "unresolved" }] });
  await expect(prepare()).rejects.toThrow("unresolved");
  f.options.port.prepare = async () => ({ prepared: false, denied, checks: [{ ...check, status: "missing", bindingRev: "other" }] });
  await expect(prepare()).rejects.toThrow("conflict");
  expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("unresolved");
  f.options.port.prepare = async () => ({ prepared: false, denied, checks: [check, { ...check, status: "missing" }] });
  expect((await prepare()).prepared).toBe(false);
  await f.reopen();
  expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("aborted");
});

test("a local reservation cannot masquerade as the missing peer of an abort", async () => {
  const f = await paired(true);
  const proof = cancellation(f.state.bindingRev);
  f.options.port.prepare = async () => { throw new Error("offline"); };
  await expect(f.service.commits.prepare(s, deferred, "note")).rejects.toThrow("offline");
  f.peer.set(deferred.op, proof.decision);
  await expect(f.internal.prepare(s, deferred, "note", proof)).rejects.toThrow("conflict");
  expect((await f.internal.decision(s, deferred.op, 3))?.state).toBe("unresolved");
  await expect(f.service.commits.abort(s, deferred.op, 3, " ")).rejects.toThrow("conflict");
});

test("the peer must agree on the original binding before either pinning or refusing", async () => {
  const f = await paired(false);
  const { bindingRev } = f.state;
  const ordinary = () => f.internal.prepare(s, deferred, "note", { bindingRev });
  for (const bad of [undefined, null, {}, { bindingRev: "" }, { bindingRev: " " }, { bindingRev: 9 },
    { bindingRev, decision: undefined }, { bindingRev, decision: null }, { bindingRev, extra: "other" },
    { bindingRev, decision: { state: "unresolved", fence: "other" } }]) {
    await expect(f.internal.prepare(s, deferred, "note", bad as Parameters<ContractFences["prepare"]>[3])).rejects.toThrow();
  }
  f.state.bindingRev = "other";
  await expect(ordinary()).rejects.toThrow("unresolved");
  expect(await f.internal.decision(s, deferred.op, 3)).toBeUndefined();
  await f.reopen();
  f.state.bindingRev = bindingRev;
  await expect(f.internal.prepare(s, deferred, "note", { bindingRev: "other" })).rejects.toThrow("unresolved");
  const positive = await ordinary();
  expect(positive).toMatchObject({ prepared: true, fence: { bindingRev, pinned: [] } });
  f.state.bindingRev = "other";
  await expect(ordinary()).rejects.toThrow("unresolved");
  await expect(f.internal.prepare(s, deferred, "note", { bindingRev: "other" })).rejects.toThrow("conflict");
  const proof = cancellation(bindingRev);
  f.peer.set(deferred.op, proof.decision);
  f.state.recoveryOnly = true;
  expect(await f.internal.finish(s, deferred.op, 3, proof.decision)).toEqual(proof.decision);
});

test("the coordinator retries the same binding after divergence and loss of an exact refusal", async () => {
  const f = await paired(true);
  const { bindingRev } = f.state;
  const denied = cancellation(bindingRev).decision.fence;
  const prepare = () => f.service.commits.prepare(s, deferred, "note");
  const original = f.options.port.prepare;
  let approval = "other", lost = true;
  f.options.port.prepare = async (scope, intent, action, proof) => {
    expect(proof).toEqual({ bindingRev });
    if (proof.bindingRev !== approval) throw new Error("conflict");
    const answer = await original(scope, intent, action, proof);
    expect(answer).toEqual({ prepared: false, denied, checks: [] });
    if (lost) throw new Error("timeout");
    return answer;
  };
  await expect(prepare()).rejects.toThrow("conflict");
  expect(await f.internal.decision(s, deferred.op, 3)).toEqual({ state: "unresolved", fence: denied });
  await f.reopen();
  approval = bindingRev;
  f.state.refuse = true;
  await expect(f.service.commits.recover(s, deferred.op, 3)).rejects.toThrow("timeout");
  await f.reopen();
  lost = f.state.refuse = false;
  expect(await prepare()).toEqual({ prepared: false, checks: [] });
  expect(await f.service.commits.recover(s, deferred.op, 3)).toEqual({ state: "aborted", cause: "contract", fence: denied });
});

test("unscoped, contradictory or malformed replies and lookups never unwind the coordinator pin", async () => {
  const f = await paired(true);
  const { bindingRev } = f.state;
  const denied = cancellation(bindingRev).decision.fence;
  const prepare = () => f.service.commits.prepare(s, deferred, "note");
  const check = await f.service.contracts.check(s, work, "note", bindingRev);
  const denial = { prepared: false, denied, checks: [] };
  const fence = { id: denied, op: deferred.op, index: 3, scope: s.path, action: "note", bindingRev, basis, grant: s.grant, pinned: [] };
  const yes = { prepared: true, fence, checks: [] };
  const stale = { ...check, status: "stale" };
  for (const bad of [{ prepared: false, checks: [] }, { ...denial, denied: "" }, { ...denial, denied: "other" },
    { ...denial, prepared: 0 }, { ...denial, fence }, { ...yes, denied }, { ...yes, prepared: 1 }, { ...yes, checks: [stale] },
    { ...yes, fence: { ...fence, index: 4 } }, { ...yes, fence: { ...fence, pinned: null } },
    ...[null, check, { ...stale, action: "other" }, { ...stale, status: "unknown" }, { ...stale, expected: null },
      { ...stale, work: { ...work, attempt: "other" } }, { ...stale, fence: "" }, { ...stale, fence: "other" }]
      .map(c => ({ ...denial, checks: [c] }))]) {
    f.options.port.prepare = async () => bad as Awaited<ReturnType<ContractFences["prepare"]>>;
    await expect(prepare()).rejects.toThrow();
    expect(await f.internal.decision(s, deferred.op, 3)).toEqual({ state: "unresolved", fence: denied });
  }
  const lookup = f.options.port.decision;
  f.options.port.prepare = async () => ({ prepared: false, denied, checks: [] });
  for (const bad of [null, false, 0, "", {}, { state: "aborted", cause: " ", fence: denied }]) {
    f.options.port.decision = async () => bad as FenceDecision;
    await expect(prepare()).rejects.toThrow("unresolved");
    await expect(f.service.commits.recover(s, deferred.op, 3)).rejects.toThrow("unresolved");
  }
  await f.reopen();
  await expect(f.service.commits.prepare(s, { ...deferred, op: "next" }, "note")).rejects.toThrow("conflict");
  f.options.port.decision = lookup;
  expect(await prepare()).toEqual({ prepared: false, checks: [] });
});
