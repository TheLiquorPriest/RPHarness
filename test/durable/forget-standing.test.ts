// §5.1. Invented keys and scopes on the same Pi seats as standing.test.ts,
// including the original key's fork, passive inbox and a reopened SQLite seat.
import { afterEach, expect, spyOn, test } from "bun:test";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarness, observeWriter, type OwnerPort } from "../../src";
import { createLiveHub, stockControls } from "../../src/harness/stock-controls";
import { putWait } from "../../src/harness/controls/waits";
import { candidateOf } from "../../src/harness/controls/identity";
import type { AuthorityLease, AuthorityUse, Control, DurablePort, Environment, OwnerCandidate, OwnerScope } from "../../src/contract";
import { StandingAdmissions } from "../../src/durable/forget-admission";
import { pendingStanding, standingCutoff, useStanding } from "../../src/durable/forget-intent";
import { Seats } from "../../src/durable/seats";
import { LEFT_SAID } from "../../src/durable/said";
import { KEYS, type Seat, TOOLS } from "../../src/durable/seat";
import { INDEX, StandingRecords, STRETCH, TEXT, WINDOW } from "../../src/durable/standing";
import { PiSessionStore } from "../../src/durable/session-record";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { createFolderHost } from "../../src/hosts/folder";
import { sessionsApi } from "../../src/sessions/api";
import { SessionListing } from "../../src/sessions/listing";
import { canInheritStanding, lastCut, listedStanding, standingDeletion, type StandingForgetDeps } from "../../src/sessions/forget";

const key = "guide:a";
const other = "guide-a"; // Same normalized root.
const alias = "guide:old";
const address = { user: "reader", chat: "bay", session: "scene" };
const grant = { kind: "grant", space: "world", id: "permit", rev: "r1", digest: "g" };
const scope = {
  ...address, host: "folder", principal: "reader", generation: "generation", grant,
  path: { space: grant.space, branch: "coast", epoch: "e" },
  intent: { ...grant, kind: "press", id: "press", digest: "intent" },
};
const settings = DEFAULT_SETTINGS.durable;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(memory = false) {
  const dir = await mkdtemp(join(tmpdir(), "rph-forget-standing-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const host = await createFolderHost({ dir, user: address.user });
  cleanup.push(() => host.close());
  const port: DurablePort = {
    file: async (o) => join(dir, "chat" in o ? o.chat : o.session, "rph.sqlite"),
    earlierSessions: async () => [], earlier: async (o) => join(dir, "old", o.session, "rph.sqlite"),
  };
  let seats = new Seats(memory ? undefined : port, host.log, settings);
  const open = (where = address) => seats.hold(where, settings);
  let held = await open();
  cleanup.push(async () => {
    held.release();
    await seats.close();
  });
  const { seat } = held;
  const { store, log, files } = host;
  const listing = "standing/bay/keys";
  await store.set(address, listing, { [key]: { definition: "guide" }, [other]: { definition: other } });
  const target = { key, rev: "rev", aliases: [alias] };
  const busy = { active: 0, pins: 0, unresolved: new Set<string>() };
  const invalidated: string[] = [];
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const deps: StandingForgetDeps = {
    store, readOnly: false, scan: () => 1000, now: Date.now, digest,
    current: (s) => s.user === scope.user && s.host === scope.host && s.chat === scope.chat
      && s.principal === scope.principal && s.generation === scope.generation && s.grant.rev === grant.rev && s.path.epoch === scope.path.epoch,
    hold: () => seats.hold(address, settings),
    reader: (s) => s.standingReader,
    writer: () => ({ store: "book", root: "scene", physical: "original" }), verifyWriter: async () => {},
    activity: () => { busy.active++; return () => { busy.active--; }; },
    pending: (_, op, active) => { if (active) busy.unresolved.add(op); else busy.unresolved.delete(op); },
    resolve: async (_, name) => name === key ? target : undefined,
    pin: async () => {
      busy.pins++;
      return { target, release: () => { busy.pins--; }, check: async () => "ready" };
    },
    owner: {
      authorize: async ({ scope: s, control, variant, argsDigest }) =>
        s.intent.id === "press" && variant.kind === "forgetStanding" && variant.key === key
        && argsDigest === digest({ scope: s, control, variant }),
    },
    invalidate: async (_, __, name) => { invalidated.push(name); },
  };
  const service = standingDeletion(deps);
  const api = sessionsApi(new PiSessionStore({ seats, store, log, files, ids: () => crypto.randomUUID(), now: Date.now, settings: () => settings }), {
    files, log, now: Date.now, keepTurns: async () => 1, pageSize: async () => 1, carriedPart: async () => undefined,
    carriedResults: async () => ({ charsPerToken: 4 }), listing: new SessionListing(store, log),
    closed: () => {}, told: () => {}, standingDeletion: service,
  });

  async function seed(seat: Seat, name: string) {
    const id = await seat.conversation(`standing:${name}`, seat.own);
    await seat.harness.commit(async (tx) => {
      const index = await tx.doc(INDEX, name, null);
      index.conversations = [id];
    }, seat.own);
    return id;
  }
  const conv = await seed(seat, key);
  const sibling = await seed(seat, other);
  const incarnation = (await api.incarnation!(scope, key))!;
  expect(incarnation).toBeString();
  const control = { op: "press-1", expectedRev: target.rev, epoch: "e", sessionIncarnation: incarnation };
  const press = (change?: Partial<Control>, owner: OwnerScope = scope) =>
    api.forgetStanding!(address.user, address.chat, key, incarnation, { ...control, ...change }, owner);

  async function restart() {
    held.release();
    await seats.close();
    seats = new Seats(port, host.log, settings);
    held = await open();
    return held.seat;
  }
  async function detach() {
    held.release();
    await seats.close();
  }
  return { seat, seats, open, api, seed, detach, restart, press, service, deps, busy, port, dir, host, listing, conv, sibling, incarnation, invalidated, control };
}

test("an authenticated press retires one incarnation, preserves fork data and a colliding key, and replays after reply loss", async () => {
  const f = await fixture();
  const { seat, conv, host } = f;
  const records = new StandingRecords(f.seats, f.port, () => settings, host.log, host.clock);
  const record = await records.open(address, key);
  try {
    for (const wake of [true, false]) {
      await record.give({ to: key, from: { owner: true }, text: "Fixture: chart.", attached: [], turn: "t", wake, urgent: false }, { passive: true });
    }
  } finally {
    await record.letGo();
  }
  const entry = await seat.harness.commit((tx) => tx.appendEntry(conv, { kind: "rph.fixture", data: { n: 1 } }), seat.own);
  const fork = await seat.harness.commit(async (tx) => {
    const fork = await tx.forkConversation(conv, entry.id, { ownership: { kind: "ownerless" } });
    await tx.doc(KEYS, "session:scene", fork.id);
    return fork.id;
  }, seat.own);
  const job = await seat.conversation("job:independent", seat.own);
  const file = join(f.dir, "bay", "unrelated");
  await writeFile(file, "fixture");
  const result = await f.press();
  expect(result).toMatchObject({ forgot: true, letGo: { words: 1, payloads: 1 }, receipt: { state: "effective" } });
  expect(await seat.find(`standing:${key}`, seat.own)).toBeUndefined();
  expect(await seat.find(`standing:${other}`, seat.own)).toBe(f.sibling);
  expect(await seat.find("job:independent", seat.own)).toBe(job);
  expect(await readFile(file, "utf8")).toBe("fixture");
  expect(await listedStanding(seat, key)).toBeFalse();
  expect(await canInheritStanding(seat, host.store, address, key)).toBeFalse();
  expect(await host.store.get(address, f.listing)).toEqual({ [other]: { definition: other } });
  expect(f.invalidated).toEqual([key]);
  const again = await f.restart();
  expect((await (await again.harness.conversation(fork, again.own))!.entries({}, 1, undefined, again.own)).items[0]?.data).toEqual({ n: 1 });
  expect(await f.service.receipt(scope, f.control.op)).toEqual(result.receipt);
  await useStanding(again, [key], async () => {
    await f.seed(again, key);
    await host.store.update(address, f.listing, (current) => ({ ...current as object, [key]: { definition: "guide" } }));
  });
  expect(await listedStanding(again, key)).toBeTrue();
  expect(await f.api.incarnation!(scope, key)).not.toBe(f.incarnation);
  expect(await f.press()).toEqual(result);
  expect(await f.press({ op: "press-2" })).toMatchObject({ forgot: false, why: "stale" });
  expect(await f.press({ run: "different" })).toMatchObject({ forgot: false, why: "stale" });
  expect(await host.store.get(address, f.listing)).toHaveProperty(key);
  expect(f.busy).toEqual({ active: 0, pins: 0, unresolved: new Set() });
});

test("read-only, text, stale, active, dependent and cancelled requests cannot accept a removal", async () => {
  const f = await fixture(true);
  const { deps, seat, press, api } = f;
  expect(await api.forgetStanding!(address.user, address.chat, key, f.incarnation)).toMatchObject({ why: "forbidden" });
  expect(await press({}, { ...scope, intent: { ...scope.intent, id: "text" } })).toMatchObject({ why: "forbidden" });
  expect(await press({}, { ...scope, generation: "old" })).toMatchObject({ why: "forbidden" });
  expect(await press({}, { ...scope, grant: { ...grant, rev: "old" } })).toMatchObject({ why: "forbidden" });
  expect(await press({ epoch: "old" })).toMatchObject({ why: "stale" });
  expect(await press({ expectedRev: "old" })).toMatchObject({ why: "stale" });
  deps.readOnly = true;
  expect(await press()).toMatchObject({ why: "read-only" });
  deps.readOnly = false;
  await useStanding(seat, [alias], async () => expect(await press()).toMatchObject({ why: "at-work" }));
  const pin = deps.pin;
  deps.pin = async () => "dependent";
  expect(await press()).toMatchObject({ why: "dependent" });
  deps.pin = async (...args) => {
    const locked = await pin(...args);
    if (typeof locked === "string") return locked;
    return { ...locked, check: async () => "dependent" };
  };
  expect(await press()).toMatchObject({ why: "dependent" });
  expect(await pendingStanding(seat)).toBeUndefined();
  expect(await standingCutoff(seat, key)).toBeUndefined();
  deps.pin = pin;
  const scan = deps.scan;
  deps.scan = () => 1;
  expect(await press()).toMatchObject({ why: "unresolved" });
  deps.scan = scan;
  const authorize = deps.owner.authorize;
  deps.owner.authorize = async (candidate, phase) => {
    if (phase === "admission") return authorize(candidate, phase);
    await expect(useStanding(seat, [alias], async () => {})).rejects.toThrow("at-work");
    await expect(useStanding(seat, [], async () => {})).rejects.toThrow("at-work");
    expect(await press({ op: "concurrent" })).toMatchObject({ why: "at-work" });
    await useStanding(seat, [other], async () => {});
    return false;
  };
  expect(await press()).toMatchObject({ why: "forbidden" });
  expect(await pendingStanding(seat)).toBeUndefined();
  expect(await standingCutoff(seat, key)).toBeUndefined();
  deps.owner.authorize = authorize;
  expect(await press()).toMatchObject({ forgot: true });
  expect(f.busy.active).toBe(0);
  expect(f.busy.pins).toBe(0);
});

for (const step of ["withdraw", "removed", "listing"]) {
  test(`SQLite restart recovers after ${step} and blocks both the key and its aliases until settled`, async () => {
    const f = await fixture();
    const { seat, deps, service } = f;
    for (const wake of [false, true]) {
      await seat.admitSaid(f.conv, { id: String(wake), to: key, from: { owner: true }, text: "Fixture: bell.", attached: [], turn: "t", wake, urgent: false, at: 1 }, { passive: true });
    }
    if (step === "withdraw") {
      const abort = seat.harness.abortSubmission.bind(seat.harness);
      seat.harness.abortSubmission = async (...args) => { await abort(...args); throw new Error("interrupted"); };
    } else if (step === "removed") {
      const forget = seat.harness.forget.bind(seat.harness);
      seat.harness.forget = async (...args) => {
        const result = await forget(...args);
        if (result.status === "forgotten") throw new Error("interrupted");
        return result;
      };
    } else {
      deps.invalidate = async () => { throw new Error("interrupted"); };
    }
    expect(await f.press()).toMatchObject({ forgot: false, why: "unresolved", receipt: { state: "uncertain" } });
    expect(f.busy.unresolved.has(f.control.op)).toBeTrue();
    const again = await f.restart();
    expect(await listedStanding(again, key)).toBeFalse();
    await expect(useStanding(again, [alias], async () => {})).rejects.toThrow("unresolved");
    expect(await f.press()).toMatchObject({ forgot: false, receipt: { state: "pending" } });
    expect(await f.press({ op: "another" })).toMatchObject({ why: "at-work" });
    expect(await f.press({ run: "changed" })).toMatchObject({ why: "stale" });
    deps.readOnly = true;
    await expect(service.recover(again, address, () => true)).rejects.toThrow("unresolved");
    deps.readOnly = false;
    deps.invalidate = async () => {};
    await service.recover(again, address, () => true);
    await service.recover(again, address, () => true);
    expect(await f.press()).toMatchObject({ forgot: true, letGo: { words: 1, payloads: 1 } });
    expect(await again.find(`standing:${other}`, again.own)).toBe(f.sibling);
    expect(f.busy.unresolved.size).toBe(0);
  });
}

test("a branch inherits the cutoff and its sibling without recreating an empty standing record", async () => {
  const f = await fixture();
  expect(await f.press()).toMatchObject({ forgot: true });
  f.seats.ancestors = async ({ chat }) => chat === "branch" ? [address.chat] : [];
  const branch = await f.open({ ...address, chat: "branch" });
  try {
    expect(await listedStanding(branch.seat, key)).toBeFalse();
    expect(await canInheritStanding(branch.seat, f.host.store, { ...address, chat: "branch" }, key)).toBeFalse();
    expect(await branch.seat.harness.snapshot(INDEX, key, branch.seat.own)).toBeUndefined();
    expect(await branch.seat.find(`standing:${other}`, branch.seat.own)).toBe(f.sibling);
    await expect(branch.seat.harness.commit(tx => branch.seat.keyIn(tx, `standing:${key}`), branch.seat.own)).rejects.toThrow("stale");
    await useStanding(branch.seat, [key], () => f.seed(branch.seat, key));
    expect(await listedStanding(branch.seat, key)).toBeTrue();
    expect(await listedStanding(f.seat, key)).toBeFalse();
  } finally {
    branch.release();
  }
});

test("active or unproven ownership blocks removal, including passive words withdrawn for another path", async () => {
  const f = await fixture(true);
  const { seat, conv, sibling } = f;
  const sole = "1".repeat(64);
  const shared = "2".repeat(64);
  await seat.harness.commit(async (tx) => {
    (await tx.doc(INDEX, key, null)).stretches = ["mine"];
    await tx.doc(STRETCH, "mine", { id: "mine", took: [], conversation: conv, status: "working" });
    (await tx.doc(WINDOW, "mine", null)).kept = { things: [{ textHash: sole }, { textHash: shared }] };
    (await tx.doc(WINDOW, "another", null)).kept = { things: [{ textHash: shared }] };
    for (const hash of [sole, shared]) (await tx.doc(TEXT, hash, null)).text = "fixture";
    for (const id of [conv, sibling]) (await tx.doc(TOOLS, String(id), null)).tools = { fixture: {} };
  }, seat.own);
  expect(await f.press()).toMatchObject({ why: "at-work" });
  await seat.harness.commit(async (tx) => {
    (await tx.doc(STRETCH, "mine", {})).status = "done";
    (await tx.doc(INDEX, other, null)).conversations = [sibling, conv];
  }, seat.own);
  expect(await f.press()).toMatchObject({ why: "dependent" });
  await seat.harness.commit(async (tx) => {
    (await tx.doc(INDEX, other, null)).conversations = [sibling];
  }, seat.own);
  for (const [id, to] of [[conv, key], [sibling, other]] as const) {
    await seat.admitSaid(id, { id: to, to, from: { owner: true }, text: "Fixture.", attached: [], turn: "left", wake: false, urgent: false, at: 1 }, { passive: true });
  }
  await seat.leaveTurnSaid("left", seat.own);
  expect(await f.press()).toMatchObject({ forgot: true, letGo: { words: 0, payloads: 1 } });
  expect(await seat.harness.snapshot(LEFT_SAID, `${conv}:left`, seat.own)).toBeUndefined();
  expect(await seat.harness.snapshot(STRETCH, "mine", seat.own)).toBeUndefined();
  expect(await seat.harness.snapshot(WINDOW, "mine", seat.own)).toBeUndefined();
  expect(await seat.harness.snapshot(TEXT, sole, seat.own)).toBeUndefined();
  expect(await seat.harness.snapshot(TOOLS, String(conv), seat.own)).toBeUndefined();
  expect(await seat.harness.snapshot(TOOLS, String(sibling), seat.own)).toBeDefined();
  expect(await seat.harness.snapshot(WINDOW, "another", seat.own)).toBeDefined();
  expect(await seat.harness.snapshot(TEXT, shared, seat.own)).toBeDefined();
  await seat.showTurnSaid("left", seat.own);
  expect(await seat.queuedSaid(sibling, seat.own)).toHaveLength(1);
});

test("a revoked grant in the decision transaction rolls back both intent and cutoff", async () => {
  const f = await fixture();
  const { deps, seat } = f;
  const pin = deps.pin;
  deps.pin = async (...args) => {
    const result = await pin(...args);
    if (typeof result === "string") return result;
    return { ...result, check: async () => {
      deps.current = () => false;
      return "ready";
    } };
  };
  expect(await f.press()).toMatchObject({ why: "forbidden", receipt: { state: "refused" } });
  expect(await pendingStanding(seat)).toBeUndefined();
  expect(await standingCutoff(seat, key)).toBeUndefined();
  expect(await seat.find(`standing:${key}`, seat.own)).toBe(f.conv);
  expect(await f.api.incarnation!(scope, key)).toBeUndefined();
  expect(f.busy).toEqual({ active: 0, pins: 0, unresolved: new Set() });
});

for (const lost of ["decision", "outcome"]) {
  test(`a lost ${lost} reply reconciles the same operation across a SQLite reopen`, async () => {
    const f = await fixture();
    const { seat, deps, service } = f;
    const authorize = deps.owner.authorize;
    let armed = false;
    deps.owner.authorize = async (candidate, phase) => {
      if (phase === "effect") armed = true;
      return authorize(candidate, phase);
    };
    const commit = seat.harness.commit.bind(seat.harness);
    seat.harness.commit = async (change, context, options) => {
      const value = await commit(change, context, options);
      if (armed && (lost === "decision" || f.invalidated.length)) {
        armed = false;
        throw new Error("interrupted");
      }
      return value;
    };
    expect(await f.press()).toMatchObject({ why: "unresolved", receipt: { state: "uncertain" } });
    const again = await f.restart();
    expect(await service.receipt(scope, f.control.op)).toMatchObject({ state: lost === "decision" ? "pending" : "effective" });
    await service.recover(again, address, () => true);
    const saved = await f.press();
    expect(saved).toMatchObject({ forgot: true, receipt: { state: "effective" } });
    expect(await service.receipt(scope, f.control.op)).toEqual(saved.receipt);
    expect(f.invalidated).toEqual([key]);
    expect(f.busy).toEqual({ active: 0, pins: 0, unresolved: new Set() });
  });
}

test("a changed passive queue at effect invalidates the plan without withdrawing its contents", async () => {
  const f = await fixture(true);
  const { deps, seat } = f;
  const admit = (id: string) => seat.admitSaid(f.conv, {
    id, to: key, from: { owner: true }, text: id, attached: [], turn: "t", wake: false, urgent: false, at: 1,
  }, { passive: true });
  await admit("before");
  const authorize = deps.owner.authorize;
  deps.owner.authorize = async (candidate, phase) => {
    if (phase === "effect") await admit("during");
    return authorize(candidate, phase);
  };
  expect(await f.press()).toMatchObject({ why: "stale" });
  expect(await pendingStanding(seat)).toBeUndefined();
  expect(await standingCutoff(seat, key)).toBeUndefined();
  expect(await seat.queuedSaid(f.conv, seat.own)).toHaveLength(2);
  deps.owner.authorize = authorize;
  expect(await f.press({ op: "renew" })).toMatchObject({ forgot: true, letGo: { words: 0, payloads: 2 } });
});

/** The public factory over the same SQLite chat. Authority comes from a separate
 * fixture ledger. The saved decision stays provable after ordinary revocation. */
async function mounted() {
  const f = await fixture();
  const { host, control, incarnation } = f;
  await f.seat.admitSaid(f.conv, { id: "passive", to: key, from: { owner: true }, text: "7",
    attached: [], turn: "t", wake: false, urgent: false, at: 1 }, { passive: true });
  await f.detach();
  const target = { ...grant, kind: "session", id: key, rev: control.expectedRev };
  const candidate = candidateOf(scope, control, { kind: "forgetStanding", key, incarnation });
  const flag = {
    allowed: true, inventory: true, owner: true, released: 0, active: false, dependent: false, host: scope.host,
    pinned: () => true, generation: scope.generation, proof: candidate, root: address.session, store: "book", recoveries: 0,
    before: undefined as (() => Promise<void>) | undefined,
    admission: async () => {}, onRelease: () => {},
    use: { kind: "command", action: "forgetStanding", op: control.op, target } as AuthorityUse,
    authorized: candidate,
  };
  const stop = new AbortController();
  const retirement: NonNullable<OwnerPort["retirement"]> = {
    async pin() {
      return { key, aliases: [alias], rev: target.rev,
        current: () => flag.dependent ? "dependent" : flag.owner && flag.pinned() ? "ready" : "forbidden", release() { flag.released++; } };
    },
    async recover(user, chat, op) {
      flag.recoveries++;
      if (!flag.owner || user !== scope.user || chat !== scope.chat || op !== control.op) return;
      return { candidate: flag.proof, root: flag.root, store: flag.store, current: () => flag.owner, release() { flag.released++; } };
    },
  };
  const invalid = async (): Promise<never> => { throw new Error("unexpected"); };
  const owner = {
    retirement,
    async authorize(c: OwnerCandidate, phase: "admission" | "effect") {
      if (phase === "effect") await flag.before?.();
      else await flag.admission();
      return flag.allowed && c.argsDigest === flag.authorized.argsDigest;
    },
    live: {
      activation: () => ({ lifetime: "one", signal: stop.signal }), actor: () => undefined,
      head: () => ({ ...control, target: key, generation: flag.generation, rev: control.expectedRev, members: [],
        ...(flag.active ? { exhausted: { checkpoint: "held" } } : {}) }),
    },
  };
  const env: Environment = {
    ...host, id: flag.host, durable: f.port, owner,
    chat: { ...host.chat, line: async (_, turns) => turns.map(() => 0) },
    authority: {
      inventory: () => flag.inventory ? "ready" : "unavailable",
      async acquire(): Promise<AuthorityLease | undefined> {
        if (!flag.allowed) return;
        const generation = flag.generation;
        return { scope, use: flag.use, root: address.session, store: "book", actor: "reader", checkpoint: "current",
          origin: { root: grant }, basis: { scope: scope.path, sources: [], reads: [], contracts: [] },
          cursorKey: new Uint8Array(32).fill(5), limits: { rows: 10, bytes: 8192, scan: 1000, preview: 8, chunk: 8,
            nodes: 64, depth: 5, documentBytes: 8192, pieces: 10, observers: 10, graph: 5, inputBytes: 8192,
            minCheckMs: 1, maxCheckMs: 10, retryMs: 5 },
          current: () => flag.allowed && flag.generation === generation && generation === scope.generation,
          release() { flag.onRelease(); }, held: () => false, confirmed: () => false };
      },
    },
    trace: { ...host.trace, record() {}, stream() {} },
    approvals: { permission: async () => "auto", asked: invalid, settled: invalid },
    evidence: { validate: async () => ({ status: "current" }), publish: invalid, resolve: invalid },
    work: { authorize: invalid, resolveRecipient: invalid, checkBasis: invalid, record: invalid },
    contracts: { connect() {}, registry: invalid, prepare: invalid, decision: invalid, finish: invalid },
  };
  function start(file?: string) {
    const h = createHarness({ ...env, id: flag.host, durable: file ? { ...f.port, file: async () => file } : f.port });
    cleanup.push(() => h.close());
    return h;
  }
  const h = start();
  const press = (api = h) => api.sessions.forgetStanding!(scope.user, scope.chat, key, incarnation, control, scope);
  const read = async (api = h) => {
    const prior = flag.use;
    flag.use = { kind: "summary", target, field: "incarnation" };
    try { return await api.sessions.incarnation!(scope, key); } finally { flag.use = prior; }
  };
  const interrupt = async () => {
    const set = host.store.set;
    host.store.set = (...args) => args[1].endsWith("/cutoff") ? Promise.reject(new Error("interrupted")) : set.apply(host.store, args);
    try { expect(await press()).toMatchObject({ forgot: false, receipt: { state: "uncertain" } }); }
    finally { host.store.set = set; }
    expect(h.activity!(scope)).toMatchObject({ state: "busy", unresolved: 1 });
    await h.close();
  };
  return { ...f, env, h, flag, read, start, press, target, candidate, interrupt };
}

test("mounted standing retirement checks the live owner, activity, generation and other command ids", async () => {
  const f = await mounted();
  const { flag, h, control, incarnation } = f;
  expect(await f.read()).toBe(incarnation);
  flag.active = true;
  expect(await f.press()).toMatchObject({ why: "at-work" });
  flag.active = false;
  flag.before = async () => { flag.dependent = true; };
  expect(await f.press()).toMatchObject({ why: "dependent" });
  flag.dependent = false;
  flag.before = async () => { flag.generation = "changed"; };
  expect(await f.press()).toMatchObject({ why: "forbidden" });
  flag.generation = scope.generation;
  expect(await f.read()).toBe(incarnation);
  flag.before = async () => {
    expect(h.activity!(scope)).toMatchObject({ state: "busy" });
    await expect(h.sessions.standing(scope.user, scope.chat)).rejects.toThrow("at-work");
    await expect(h.sessions.copyStore({ user: scope.user, chat: scope.chat }, join(f.dir, "blocked.sqlite"))).rejects.toThrow("at-work");
  };
  const result = await f.press();
  expect(result).toMatchObject({ forgot: true, letGo: { words: 0, payloads: 1 } });
  expect(await f.read()).toBeUndefined();
  expect(await h.live.receipt!(scope, control.op)).toEqual(result.receipt);
  expect(await f.press()).toEqual(result);
  const variant = { kind: "pauseSession" as const, key, incarnation };
  flag.authorized = candidateOf(scope, control, variant);
  flag.use = { kind: "command", action: variant.kind, op: control.op, target: f.target };
  expect((await h.live.command!(scope, control, variant)).receipt.reason).toBe("conflict");
  flag.authorized = f.candidate;
  flag.use = { kind: "command", action: "forgetStanding", op: control.op, target: f.target };
  expect(await f.press()).toEqual(result);
  expect(await hostKeys(f)).toEqual([other]);
  expect(h.activity!(scope)).toMatchObject({ state: "idle" });
});

async function hostKeys(f: Awaited<ReturnType<typeof mounted>>) {
  return Object.keys(await f.host.store.get(address, f.listing) as object);
}

const chatOwner = { user: address.user, chat: address.chat };

async function archiveStamp(file: string) {
  return Promise.all([file, file + "-wal"].map(async path => {
    if (!await Bun.file(path).exists()) return;
    const { dev, ino, size, ctimeNs, mtimeNs } = await stat(path, { bigint: true });
    return { dev, ino, size, ctimeNs, mtimeNs };
  }));
}

test("a guarded archive keeps the cold and warm writer, activity and SQLite cut unchanged", async () => {
  const f = await mounted();
  await f.h.close();
  const file = await f.port.file(chatOwner);
  const { dev, ino } = await stat(file, { bigint: true });
  const signal = new AbortController().signal;
  const observed = await observeWriter(f.port, {
    current: () => ({ scope, chat: address.chat, session: address.session, file: { dev, ino },
      writer: "primary", store: "book", history: [], barred: true }),
    original: () => undefined,
  }, signal);
  cleanup.push(async () => observed.close());
  let opens = 0;
  f.env.authority!.seat = () => {
    opens++;
    return observed.writer.current() && observed.writer;
  };
  f.env.authority!.inventory = () => observed.writer.current() ? "ready" : "unavailable";
  const h = f.start();
  for (const mode of ["cold", "warm"]) {
    if (mode === "warm") expect(await f.read(h)).toBe(f.incarnation);
    const before = await archiveStamp(file);
    const count = opens;
    const writer = observed.writer.current();
    expect(writer).toBeDefined();
    expect(h.activity!(scope)).toMatchObject({ state: "idle" });
    const copy = join(f.dir, mode + ".sqlite");
    const get = f.host.store.get;
    let checked = false;
    f.host.store.get = async (...args) => {
      if (args[1] === lastCut(address.chat)) {
        checked = true;
        expect(observed.writer.current()).toEqual(writer);
        expect(observed.writer.check({ task: 1, conversation: 1, kind: "generation" })).toBe("unknown");
        expect(observed.writer.interrupted("run")).toBe(false);
        if (mode === "cold") await expect(observed.pending(scope.generation, undefined, 1, 65536, signal)).rejects.toThrow();
      }
      return get.apply(f.host.store, args);
    };
    try {
      expect(await h.sessions.copyStore(chatOwner, copy)).toMatchObject({ copied: true });
    } finally { f.host.store.get = get; }
    expect(checked).toBe(true);
    expect(await archiveStamp(file)).toEqual(before);
    expect(opens).toBe(count);
    expect(observed.writer.current()).toEqual(writer);
    expect(h.activity!(scope)).toMatchObject({ state: "idle" });
    expect(await observed.pending(scope.generation, undefined, 1, 65536, signal)).toEqual({ items: [], done: true });
  }
});

test("a cold archive cannot recover a pending retirement as a side effect", async () => {
  const f = await mounted();
  const original = await f.port.file(address);
  const prior = join(f.dir, "prior.sqlite");
  await copyFile(original, prior);
  await f.interrupt();
  const h = f.start();
  const copy = join(f.dir, "pending.sqlite");
  await expect(h.sessions.copyStore(chatOwner, copy)).rejects.toThrow("unresolved");
  expect(await Bun.file(copy).exists()).toBe(false);
  expect(f.flag.recoveries).toBe(0);
  expect(await hostKeys(f)).toContain(key);
  expect(h.activity!(scope)).toMatchObject({ state: "busy", unresolved: 1 });
  const saved = join(f.dir, "saved.sqlite");
  await rename(original, saved);
  try {
    await expect(h.sessions.copyStore(chatOwner, copy)).rejects.toThrow("unresolved");
    await copyFile(prior, original);
    await expect(h.sessions.copyStore(chatOwner, copy)).rejects.toThrow("unresolved");
    expect(await Bun.file(copy).exists()).toBe(false);
  } finally { await rename(saved, original); }
  expect((await h.sessions.standing(scope.user, scope.chat)).map(s => s.key)).toEqual([other]);
  expect(f.flag.recoveries).toBe(1);
  expect(h.activity!(scope)).toMatchObject({ state: "idle" });
  expect(await h.sessions.copyStore(chatOwner, join(f.dir, "warm.sqlite"))).toMatchObject({ copied: true });
  await h.close();
  const cold = f.start();
  expect(await cold.sessions.copyStore(chatOwner, copy)).toMatchObject({ copied: true });
  const restored = f.start(copy);
  expect((await restored.sessions.standing(scope.user, scope.chat)).map(s => s.key)).toEqual([other]);
  expect(f.flag.recoveries).toBe(1);
  await f.host.store.set({ user: scope.user }, lastCut(scope.chat), { id: "changed" });
  await expect(restored.sessions.copyStore(chatOwner, join(f.dir, "bad.sqlite"))).rejects.toThrow("unresolved");
});

test("an archive retains admission across a closing writer without activating a replacement", async () => {
  const f = await fixture();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  f.seats.beforeClose = async () => { entered.resolve(); await resume.promise; };
  const closing = f.detach();
  await entered.promise;
  const target = new Seats(f.port, f.host.log, settings);
  cleanup.push(() => target.close(true));
  const admissions = target.standingAdmissions = new StandingAdmissions();
  let activated = false;
  target.beforeStandingResume = async () => { activated = true; };
  const copying = target.copy(chatOwner, join(f.dir, "closed.sqlite"));
  try {
    expect(() => admissions.enter(address.user, address.chat, [key], true)).toThrow("at-work");
  } finally { resume.resolve(); }
  await closing;
  expect(await copying).toMatchObject({ copied: true });
  expect(activated).toBe(false);
  expect(target.size).toBe(0);
  admissions.enter(address.user, address.chat, [key], true)();
});

test("a writer already waiting for settings cannot enter during a cold archive", async () => {
  const f = await fixture();
  await f.detach();
  const seats = new Seats(f.port, f.host.log, settings);
  cleanup.push(() => seats.close(true));
  seats.standingAdmissions = new StandingAdmissions();
  const waiting = Promise.withResolvers<void>();
  const tokens = Promise.withResolvers<{ charsPerToken: number; pictureTokens: number }>();
  seats.tokensOf = () => { waiting.resolve(); return tokens.promise; };
  const opening = seats.hold(address, settings);
  await waiting.promise;
  seats.checkStandingCopy = async reader => {
    expect(reader.readOnly).toBe(true);
    tokens.resolve({ charsPerToken: 4, pictureTokens: 1 });
    await Promise.resolve();
    expect(seats.size).toBe(0);
  };
  const [copy, held] = await Promise.all([seats.copy(chatOwner, join(f.dir, "waiting.sqlite")), opening]);
  try {
    expect(copy).toMatchObject({ copied: true });
    expect(held.seat.readOnly).toBe(false);
    expect(seats.size).toBe(1);
  } finally { held.release(); }
});

test("the physical writer stays pinned through interrupted retirement and retry on one harness", async () => {
  const f = await mounted();
  await f.interrupt();
  const { dev, ino } = await stat(await f.port.file(address), { bigint: true });
  const signal = new AbortController().signal;
  const enroll = () => observeWriter(f.port, {
    current: () => ({ scope, chat: address.chat, session: address.session, file: { dev, ino },
      writer: "primary", store: "book", history: [], barred: true }),
    original: () => undefined,
  }, signal);
  let held = await enroll();
  cleanup.push(async () => held.close());
  const pending = () => held.pending(scope.generation, undefined, 1, 65536, signal);
  // Standing retirement has its own receipt and is never a pending effect key.
  expect(await pending()).toEqual({ items: [], done: true });
  f.flag.allowed = false;
  const authority = f.env.authority!;
  authority.seat = owner => owner.user === scope.user && owner.chat === scope.chat && held.writer.current() ? held.writer : undefined;
  authority.inventory = () => held.writer.current() ? "ready" : "unavailable";
  const port = f.env.owner!.retirement!;
  const recover = port.recover.bind(port);
  let withdraw = false, opens = 0;
  port.recover = async (...args) => {
    expect(held.writer.current()).toEqual({ ...address, store: "book", generation: scope.generation, writer: "primary" });
    await expect(pending()).rejects.toThrow("unavailable");
    opens++;
    const proof = await recover(...args);
    if (withdraw) held.close();
    return proof;
  };
  const restarted = f.start();
  const list = () => restarted.sessions.standing(scope.user, scope.chat);
  f.flag.owner = false;
  await expect(list()).rejects.toThrow();
  expect(await hostKeys(f)).toContain(key);
  f.flag.owner = true;
  f.flag.store = "other";
  await expect(list()).rejects.toThrow();
  expect(await hostKeys(f)).toContain(key);
  f.flag.store = "book";
  withdraw = true;
  await expect(list()).rejects.toThrow();
  expect(await hostKeys(f)).toContain(key);
  expect(held.writer.current()).toBeUndefined();
  await expect(pending()).rejects.toThrow();
  withdraw = false;
  held = await enroll();
  expect((await list()).map(v => v.key)).toEqual([other]);
  expect(await hostKeys(f)).toEqual([other]);
  expect(await pending()).toEqual({ items: [], done: true });
  f.flag.allowed = true;
  expect(await f.press(restarted)).toMatchObject({ forgot: true });
  expect((await list()).map(v => v.key)).toEqual([other]);
  expect(opens).toBe(4);
  expect(f.flag.recoveries).toBe(4);
});

test("startup requires the original authenticated inventory and physical writer even for the same user and chat", async () => {
  const f = await mounted();
  const { flag, start } = f;
  await f.interrupt();
  flag.allowed = false;
  const file = join(f.dir, "copy.sqlite");
  await copyFile(await f.port.file(address), file);
  async function deny(copy?: string) {
    const h = start(copy);
    await expect(h.sessions.standing(scope.user, scope.chat)).rejects.toThrow();
    await h.close();
    expect(await hostKeys(f)).toContain(key);
  }
  await deny(file);
  const legacy = createHarness({ ...f.host, durable: f.port });
  try {
    expect((await legacy.sessions.standing(scope.user, scope.chat)).every(view => !!view.unkept)).toBeTrue();
    expect(await hostKeys(f)).toContain(key);
  } finally { await legacy.close(); }
  flag.host = "different";
  await deny();
  flag.host = scope.host;
  flag.owner = false;
  await deny();
  flag.owner = true;
  flag.inventory = false;
  await deny();
  flag.inventory = true;
  flag.root = "different";
  await deny();
  flag.root = scope.session;
  flag.store = "different";
  await deny();
  flag.store = "book";
  flag.proof = { ...f.candidate, scope: { ...scope, path: { ...scope.path, branch: "other" } } };
  await deny();
  flag.proof = f.candidate;
  const h = start();
  expect((await h.sessions.standing(scope.user, scope.chat)).map(x => x.key)).toEqual([other]);
  expect(await hostKeys(f)).toEqual([other]);
  flag.allowed = true;
  expect(await f.press(h)).toMatchObject({ forgot: true });
  expect(h.activity!(scope)).toMatchObject({ state: "idle" });
});

for (const contest of ["alias", "index", "text", "wait"]) {
  test(`the decision writer rechecks a competing ${contest} after owner authorization`, async () => {
    const f = await fixture();
    const { seat, deps, conv } = f;
    const hash = "3".repeat(64);
    if (contest === "text") await seat.harness.commit(async tx => {
      (await tx.doc(INDEX, key, null)).stretches = ["one"];
      await tx.doc(STRETCH, "one", { id: "one", took: [], status: "done", conversation: conv });
      (await tx.doc(WINDOW, "one", null)).kept = { things: [{ textHash: hash }] };
      (await tx.doc(TEXT, hash, null)).text = "5";
    }, seat.own);
    const authorize = deps.owner.authorize;
    deps.owner.authorize = async (candidate, phase) => {
      if (phase === "effect") await seat.harness.commit(async tx => {
        if (contest === "alias") await tx.doc(KEYS, `standing:${alias}`, conv);
        if (contest === "index") (await tx.doc(INDEX, other, null)).conversations = [conv];
        if (contest === "text") (await tx.doc(WINDOW, "sibling", null)).kept = { things: [{ textHash: hash }] };
        if (contest === "wait") await putWait(tx, scope, { record: {
          id: "waiting", scope: address, run: "run", what: "turn", agent: { id: "other", definition: "lake" },
          since: 1, rev: "first", reason: { on: "answer", call: "one", tool: "say", from: [alias] },
        } }, null);
      }, seat.own);
      return authorize(candidate, phase);
    };
    expect(await f.press()).toMatchObject({ why: "dependent" });
    expect(await pendingStanding(seat)).toBeUndefined();
    expect(await standingCutoff(seat, key)).toBeUndefined();
    expect(await seat.find(`standing:${key}`, seat.own)).toBe(conv);
    if (contest === "text") expect(await seat.harness.snapshot(TEXT, hash, seat.own)).toBeDefined();
  });
}

test("a mounted control owns its id before a competing retirement", async () => {
  const f = await mounted();
  const { flag, h, control, incarnation } = f;
  const variant = { kind: "stopSession" as const, key, incarnation };
  const use = flag.use;
  flag.authorized = candidateOf(scope, control, variant);
  flag.use = { kind: "command", action: variant.kind, op: control.op, target: f.target };
  const prior = await h.live.command!(scope, control, variant);
  expect(prior.receipt.requested).toBe("stopSession");
  const approved = flag.use;
  flag.authorized = f.candidate;
  flag.use = use;
  expect(await f.press()).toMatchObject({ why: "stale" });
  expect(await f.read()).toBe(incarnation);
  expect(await h.live.receipt!(scope, control.op)).toBeUndefined();
  flag.authorized = candidateOf(scope, control, variant);
  flag.use = approved;
  expect(await h.live.command!(scope, control, variant)).toEqual(prior);
  expect(await h.live.receipt!(scope, control.op)).toEqual(prior.receipt);
});

test("revocation after acceptance conceals the reply but keeps the original decision recoverable", async () => {
  const f = await mounted();
  const set = f.host.store.set;
  f.host.store.set = async (...args) => {
    await set.apply(f.host.store, args);
    if (args[1].endsWith("/cutoff")) f.flag.allowed = false;
  };
  try {
    const result = await f.press();
    expect(result).toMatchObject({ forgot: false, why: "forbidden", receipt: { state: "uncertain" } });
    expect(result).not.toHaveProperty("cutoff");
    expect(await f.h.live.receipt!(scope, f.control.op)).toBeUndefined();
    expect(f.h.activity!(scope)).toMatchObject({ state: "busy", unresolved: 1 });
  } finally { f.host.store.set = set; }
  await f.h.close();
  const reopened = f.start();
  expect((await reopened.sessions.standing(scope.user, scope.chat)).map(x => x.key)).toEqual([other]);
  f.flag.allowed = true;
  expect(await f.press(reopened)).toMatchObject({ forgot: true });
});

test("work holds and deferred alias writes exclude retirement and stale records cannot write a replacement", async () => {
  const f = await fixture();
  const admissions = f.seats.standingAdmissions = new StandingAdmissions();
  const records = new StandingRecords(f.seats, f.port, () => settings, f.host.log, f.host.clock);
  const prior = await records.open(address, key);
  const hold = await records.holdWork(address.user, address.chat, alias);
  try {
    expect(() => admissions.enter(address.user, address.chat, [key, alias], true)).toThrow("at-work");
  } finally { hold.release(); }
  const end = admissions.enter(address.user, address.chat, [key, alias], true);
  try {
    await expect(records.open(address, alias)).rejects.toThrow("at-work");
    await expect(records.stopParked(address.user, address.chat, alias)).rejects.toThrow("at-work");
    expect(await f.press()).toMatchObject({ forgot: true });
  } finally { end(); }
  const newer = await records.open(address, key);
  try {
    await expect(prior.give({ from: { owner: true }, to: key, text: "8", wake: false, urgent: false, turn: "t", attached: [] },
      { passive: true })).rejects.toThrow("stale");
    expect(await listedStanding(f.seat, key)).toBeTrue();
    expect(await f.api.incarnation!(scope, key)).not.toEqual(f.incarnation);
  } finally { await newer.letGo(); await prior.letGo(); }
});

test("a mounted cut hides stale listing data and replay leaves a deliberate replacement intact", async () => {
  const f = await mounted();
  const summary = (h = f.h) => h.sessions.standingSummary(scope.user, scope.chat, key);
  expect((await summary())?.incarnation).toBe(f.incarnation);
  const result = await f.press();
  expect(result.forgot).toBeTrue();
  await f.host.store.set(address, f.listing, { [key]: { definition: "guide" }, [other]: { definition: other } });
  expect((await f.h.sessions.standing(scope.user, scope.chat)).map(view => view.key)).toEqual([other]);
  expect(await f.read()).toBeUndefined();
  expect(await summary()).toBeUndefined();
  expect((await f.h.sessions.standingPage(scope.user, scope.chat, { limit: 2 })).items.map(i => i.key)).toEqual([other]);
  await f.h.close();
  const seat = await f.restart();
  const id = await f.seed(seat, key);
  expect(id).not.toBe(f.conv);
  await f.detach();
  const reopened = f.start();
  const fresh = await f.read(reopened);
  expect(fresh).toBeString();
  expect(fresh).not.toBe(f.incarnation);
  expect((await summary(reopened))?.incarnation).toBe(fresh);
  expect(await f.press(reopened)).toEqual(result);
  expect(await f.read(reopened)).toBe(fresh);
  expect((await reopened.sessions.standing(scope.user, scope.chat)).map(view => view.key).sort()).toEqual([other, key].sort());
});

test("loss of the pin before passive withdrawal leaves recovery to the original authenticated writer", async () => {
  const f = await mounted();
  f.flag.pinned = () => {
    const snapshot = f.h.activity!(scope);
    return snapshot.state !== "busy" || !snapshot.unresolved;
  };
  expect(await f.press()).toMatchObject({ forgot: false, receipt: { state: "uncertain" } });
  expect(await f.h.live.receipt!(scope, f.control.op)).toMatchObject({ state: "pending" });
  expect(f.h.activity!(scope)).toMatchObject({ state: "busy", unresolved: 1 });
  await expect(f.h.sessions.copyStore({ user: scope.user, chat: scope.chat }, join(f.dir, "blocked.sqlite")))
    .rejects.toThrow("unresolved");
  await f.h.close();
  const seat = await f.restart();
  expect((await seat.queuedSaid(f.conv, seat.own)).map(row => row.data.id)).toEqual(["passive"]);
  expect((await pendingStanding(seat))?.receipt.op).toBe(f.control.op);
  await f.detach();
  f.flag.allowed = false;
  const reopened = f.start();
  expect((await reopened.sessions.standing(scope.user, scope.chat)).map(view => view.key)).toEqual([other]);
  f.flag.allowed = true;
  expect(await f.press(reopened)).toMatchObject({ forgot: true, letGo: { words: 0, payloads: 1 } });
  expect(reopened.activity!(scope)).toMatchObject({ state: "idle" });
});

test("an earlier database cannot fill in an accepted cut on the original chat", async () => {
  const f = await mounted();
  const old = join(f.dir, "old.sqlite");
  await copyFile(await f.port.file(address), old);
  expect(await f.press()).toMatchObject({ forgot: true });
  await f.h.close();
  const restored = f.start(old);
  const copy = join(f.dir, "stale.sqlite");
  await expect(restored.sessions.copyStore(chatOwner, copy)).rejects.toThrow("unresolved");
  await expect(f.start(join(f.dir, "missing.sqlite")).sessions.copyStore(chatOwner, copy)).rejects.toThrow("unresolved");
  expect(await Bun.file(copy).exists()).toBe(false);
  await expect(restored.sessions.standing(scope.user, scope.chat)).rejects.toThrow();
  expect(await hostKeys(f)).toEqual([other]);
});

test("retirement stays busy from owner admission through release of the authenticated lease", async () => {
  const f = await mounted();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const seen: string[] = [];
  f.flag.admission = async () => {
    seen.push(f.h.activity!(scope).state);
    entered.resolve();
    await resume.promise;
  };
  f.flag.onRelease = () => { seen.push(f.h.activity!(scope).state); };
  const result = f.press();
  await entered.promise;
  seen.push(f.h.activity!(scope).state);
  resume.resolve();
  expect(await result).toMatchObject({ forgot: true });
  expect(seen).toEqual(["busy", "busy", "busy"]);
  expect(f.h.activity!(scope)).toMatchObject({ state: "idle" });
});

test("closing during the deferred host cut keeps the decision for the next original opening", async () => {
  const f = await mounted();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const set = f.host.store.set;
  f.host.store.set = async (...args) => {
    if (args[1].endsWith("/cutoff")) {
      entered.resolve();
      await resume.promise;
    }
    return set.apply(f.host.store, args);
  };
  const result = f.press();
  await entered.promise;
  const busy = f.h.activity!(scope);
  const closing = f.h.close();
  resume.resolve();
  try {
    expect(busy).toMatchObject({ state: "busy", unresolved: 1 });
    expect(await result).toMatchObject({ forgot: false, receipt: { state: "uncertain" } });
    await closing;
  } finally { f.host.store.set = set; }
  expect(f.h.activity!(scope)).toEqual({ state: "unknown", reason: "closed" });
  expect(await f.press()).toMatchObject({ forgot: false, why: "forbidden" });
  const reopened = f.start();
  expect(await f.press(reopened)).toMatchObject({ forgot: true });
  expect(reopened.activity!(scope)).toMatchObject({ state: "idle" });
});

test("an unconfigured paired owner cannot start a retirement or bypass an accepted one", async () => {
  const f = await mounted();
  await f.h.close();
  const without = () => createHarness({ ...f.env, owner: { ...f.env.owner!, retirement: undefined } });
  const first = without();
  try {
    expect(await f.read(first)).toBeUndefined();
    expect(await f.press(first)).toMatchObject({ forgot: false, why: "forbidden" });
    expect((await first.sessions.standing(scope.user, scope.chat)).map(s => s.key).sort()).toEqual([other, key].sort());
    expect(first.activity!(scope)).toMatchObject({ state: "idle" });
  } finally { await first.close(); }
  const original = f.start();
  f.flag.pinned = () => {
    const state = original.activity!(scope);
    return state.state !== "busy" || !state.unresolved;
  };
  expect(await f.press(original)).toMatchObject({ forgot: false, receipt: { state: "uncertain" } });
  await original.close();
  const denied = without();
  try {
    await expect(denied.sessions.standing(scope.user, scope.chat)).rejects.toThrow();
    expect(denied.activity!(scope)).toMatchObject({ state: "busy", unresolved: 1 });
    expect(await hostKeys(f)).toContain(key);
  } finally { await denied.close(); }
  expect(await f.press(f.start())).toMatchObject({ forgot: true });
});

test("standing controls page 47 cold keys without history and revalidate one exact key and its pause after restart", async () => {
  const f = await fixture();
  const { user, chat } = address;
  const names = Array.from({ length: 45 }, (_, n) => `keeper-${n}`);
  await f.seat.harness.commit(async tx => {
    for (const name of names) await tx.doc(INDEX, name, null);
    await tx.appendEntry(f.sibling, { kind: "fixture", data: { text: "z".repeat(65536) } });
  }, f.seat.own);
  await f.detach();
  const { store } = f.host;
  const get = store.get.bind(store);
  let reads = 0, files = 0, roots = 0, catalog = 0;
  const durable = { ...f.port, file: async (o: Parameters<DurablePort["file"]>[0]) => { files++; return f.port.file(o); },
    earlierSessions: async () => { roots++; return []; } };
  const start = () => {
    const h = createHarness({ ...f.host, durable, store: { ...store, get: async (s, k) => {
      if (k === f.listing) catalog++;
      if (k.startsWith("holds/session/")) reads++;
      return get(s, k);
    } } });
    cleanup.push(() => h.close());
    return h;
  };
  const h = start();
  const scan = spyOn(SqliteStorage.prototype, "scanDocuments");
  const entries = spyOn(SqliteStorage.prototype, "scanEntries");
  const page = (cursor?: string) => h.sessions.standingPage(user, chat, { limit: 7, cursor });
  try {
    const first = await page();
    expect(first.gaps).toBe(0);
    expect(first.items).toHaveLength(7);
    expect([files, roots, catalog, reads]).toEqual([1, 0, 0, 7]);
    expect(scan.mock.calls.map(([q, n]) => [q.kind, n])).toEqual([["rph.standing", 7]]);
    const idle = first.items[0]!;
    expect(idle).toMatchObject({ key, session: "st-guide-a", state: "idle", incarnation: f.incarnation });
    expect(await h.sessions.standingSummary(user, chat, key)).toEqual(idle);
    expect(await h.sessions.standingSummary(user, chat, alias)).toBeUndefined();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(reads).toBe(8);
    expect((await page(first.next + "x")).unavailable).toBe("stale");
    expect((await h.sessions.standingPage("else", chat, { cursor: first.next, limit: 2 })).unavailable).toBe("stale");
    const small = await h.sessions.standingPage(user, chat, { limit: 7, bytes: 410 });
    expect(small.items).toEqual([idle]);
    expect((await page(small.next)).items[0]?.key).toBe(other);
    const found = first.items.map(i => i.key);
    let cursor = first.next;
    while (cursor && found.length < 47) {
      const next = await page(cursor);
      expect(next.next).not.toBe(cursor);
      found.push(...next.items.map(i => i.key));
      cursor = next.next;
    }
    expect(found).toEqual([key, other, ...names]);
    expect(cursor).toBeUndefined();
    expect(entries).not.toHaveBeenCalled();
    expect([roots, catalog]).toEqual([0, 0]);
    expect(await h.live.pauseSession(user, chat, key)).toBeTrue();
    const held = await h.sessions.standingSummary(user, chat, key);
    expect(held?.state).toBe("paused");
    expect(held?.rev).not.toBe(idle.rev);
    expect((await h.sessions.standingSummary(user, chat, other))?.state).toBe("idle");
    await h.close();
    const reopened = start();
    expect(await reopened.sessions.standingSummary(user, chat, key)).toMatchObject({ state: "paused", incarnation: idle.incarnation });
    expect(await reopened.live.letGoSession(user, chat, key)).toBeTrue();
    const before = await reopened.sessions.standingSummary(user, chat, key);
    expect(before?.state).toBe("idle");
    expect(await reopened.live.pauseSession(user, chat, key)).toBeTrue();
    expect(await reopened.live.letGoSession(user, chat, key)).toBeTrue();
    const released = await reopened.sessions.standingSummary(user, chat, key);
    expect(released?.rev).not.toBe(before?.rev);
    const unrelated = await f.restart();
    await unrelated.harness.commit(tx => tx.appendEntry(f.sibling, { kind: "fixture", data: { n: 2 } }), unrelated.own);
    await f.detach();
    expect(await reopened.sessions.standingSummary(user, chat, key)).toEqual(released);
    const writer = await f.restart();
    await writer.admitSaid(f.conv, { id: "new", to: key, from: { owner: true }, text: "7",
      attached: [], turn: "t", wake: false, urgent: false, at: 1 }, { passive: true });
    await f.detach();
    const queued = await reopened.sessions.standingSummary(user, chat, key);
    expect(queued?.incarnation).toBe(released?.incarnation);
    expect(queued?.rev).not.toBe(released?.rev);
    const next = await f.restart();
    await next.harness.commit(async tx => { (await tx.doc(INDEX, key, null)).stretches.push("new"); }, next.own);
    await f.detach();
    const worked = await reopened.sessions.standingSummary(user, chat, key);
    expect(worked?.incarnation).toBe(f.incarnation);
    expect(worked?.rev).not.toBe(queued?.rev);
  } finally { scan.mockRestore(); entries.mockRestore(); }
});

test("a failed hold lookup advances the cursor and a cancelled cold read frees an arriving writer", async () => {
  const f = await fixture();
  await f.detach();
  const { user, chat } = address;
  const stop = new AbortController();
  let waiting = Promise.withResolvers<void>();
  const blocked = Promise.withResolvers<undefined>();
  const { store } = f.host;
  let fail = true;
  const h = createHarness({ ...f.host, durable: f.port, store: { ...store, async get(s, k) {
    if (k.startsWith("holds/session/")) {
      if (fail) throw new Error("missing");
      waiting.resolve();
      return blocked.promise;
    }
    return store.get(s, k);
  } } });
  cleanup.push(() => h.close());
  const first = await h.sessions.standingPage(user, chat, { limit: 1 });
  expect(first).toMatchObject({ items: [], gaps: 1 });
  expect(first.next).toBeString();
  const next = await h.sessions.standingPage(user, chat, { limit: 1, cursor: first.next });
  expect(next).toEqual({ items: [], gaps: 1 });
  fail = false;
  const pending = h.sessions.standingSummary(user, chat, key, stop.signal);
  await waiting.promise;
  try {
    stop.abort();
    await expect(pending).rejects.toThrow();
    await expect(h.sessions.standingPage(user, chat, { signal: stop.signal })).rejects.toThrow();
    waiting = Promise.withResolvers<void>();
    const overlap = h.sessions.standingPage(user, chat, { limit: 1 });
    await waiting.promise;
    expect((await h.sessions.open(address)).id).toBe(address.session);
    expect((await overlap).unavailable).toBe("unavailable");
  } finally { blocked.resolve(undefined); }
  expect((await h.sessions.standingSummary(user, chat, key))?.incarnation).toBe(f.incarnation);
  expect((await h.sessions.standingPage(user, chat)).items.map(item => item.key)).toEqual([key, other]);
});

test("the unpaired factory keeps ordinary file and memory sessions independent of retirement", async () => {
  const f = await fixture();
  await f.detach();
  for (const durable of [undefined, f.port]) {
    const h = createHarness({ ...f.host, durable });
    try {
      expect(h.sessions.forgetStanding).toBeUndefined();
      expect(h.sessions.incarnation).toBeUndefined();
      expect((await h.sessions.open(address)).id).toBe(address.session);
      expect((await h.sessions.standing(address.user, address.chat)).length).toBe(durable ? 2 : 0);
      expect((await h.sessions.copyStore({ user: address.user, chat: address.chat }, join(f.dir, "view.sqlite"))).copied).toBe(!!durable);
    } finally { await h.close(); }
  }
});

test("retargeting a held chat file during owner authorization cannot accept a cut", async () => {
  const f = await mounted();
  await f.h.close();
  const file = await f.port.file(address);
  const copy = join(f.dir, "other.sqlite");
  const link = join(f.dir, "active.sqlite");
  await copyFile(file, copy);
  await symlink(file, link);
  const linked = f.start(link);
  expect(await f.read(linked)).toBe(f.incarnation);
  f.flag.before = async () => {
    await unlink(link);
    await symlink(copy, link);
  };
  try {
    expect(await f.press(linked)).toMatchObject({ forgot: false, why: "unresolved", receipt: { state: "refused" } });
    expect(await hostKeys(f)).toContain(key);
  } finally {
    await unlink(link);
    await symlink(file, link);
    await linked.close();
  }
  f.flag.before = undefined;
  for (const path of [file, copy]) {
    const h = f.start(path);
    expect(await f.read(h)).toBe(f.incarnation);
    expect(await h.live.receipt!(scope, f.control.op)).toBeUndefined();
    await h.close();
  }
});

for (const first of ["retirement", "actions"]) {
  test(`stock controls retain approval, tell and retirement receipt when attaching ${first} first`, async () => {
    const f = await mounted();
    await f.h.close();
    const { flag, env, control, target } = f;
    const seats = new Seats(undefined, env.log, settings);
    seats.settingsOf = async () => settings;
    const { owner, authority } = env;
    const approve = { ...control, op: "confirm", run: "r" };
    const ask = { id: "ask", generation: scope.generation, run: approve.run, rev: target.rev,
      agent: "one", callId: "call", lane: "work", tool: "test", argsDigest: "args" };
    const tell = { kind: "tell" as const, to: "@guide", text: "4" };
    const hosted: Environment = {
      ...env,
      authority: { ...authority!, async acquire() {
        const lease = await authority!.acquire();
        return lease && { ...lease, run: flag.authorized.control.run };
      } },
      owner: { ...owner!, live: { ...owner!.live!, head: () => ({
        ...flag.authorized.control, generation: scope.generation, rev: target.rev, members: [],
        ...(flag.authorized.variant.kind === "approval" ? { target: ask.id, approval: ask } : { target: tell.to }),
      }) } },
    };
    const hub = createLiveHub(hosted, true, () => seats, { agentModel: async () => { throw new Error("unexpected"); } }, () => false);
    const controls = stockControls(hub)!;
    const seen: string[] = [];
    const actions = () => controls.attach({
      async approval() { seen.push("approval"); return { state: "effective", value: { answered: true } }; },
      async tell() { seen.push("tell"); return { state: "effective", value: "inbox" }; },
    });
    const receipts = () => controls.attach({
      async forgetReceipt(_, op) {
        seen.push("receipt");
        return { op, requested: "forgetStanding", argsDigest: f.candidate.argsDigest, generation: scope.generation,
          target: key, state: "pending", observed: target.rev, affected: [], survivors: [] };
      },
    });
    try {
      for (const attach of first === "retirement" ? [receipts, actions] : [actions, receipts]) attach();
      expect(await hub.receipt(scope, control.op)).toMatchObject({ op: control.op, state: "pending" });
      const answer = { go: true } as const;
      flag.authorized = candidateOf(scope, approve, { kind: "approval", target: ask, answer });
      flag.use = { kind: "command", op: approve.op, action: "approval", target: { ...target, kind: "approval", id: ask.id } };
      const approved = await controls.hooks.decide(scope, approve, ask, answer);
      expect(approved.delivery).toEqual({ answered: true });
      expect(await controls.hooks.decide(scope, approve, ask, answer)).toEqual(approved);
      const send = { ...control, op: "tell" };
      flag.authorized = candidateOf(scope, send, tell);
      flag.use = { kind: "command", op: send.op, action: "tell", target: { ...target, id: tell.to } };
      const sent = await hub.command(scope, send, tell);
      expect(sent.value).toBe("inbox");
      expect(await hub.command(scope, send, tell)).toEqual(sent);
      expect(seen).toEqual(["receipt", "approval", "tell"]);
    } finally { await seats.close(); }
  });
}
