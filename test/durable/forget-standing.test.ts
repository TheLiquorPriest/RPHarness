// §5.1. Invented keys and scopes on the same Pi seats as standing.test.ts,
// including the original key's fork, passive inbox and a reopened SQLite seat.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarness } from "../../src/harness";
import { putWait } from "../../src/harness/controls/waits";
import { candidateOf } from "../../src/harness/controls/identity";
import type { RetirementAuthority } from "../../src/harness/stock-forget";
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
import { canInheritStanding, listedStanding, standingDeletion, type StandingForgetDeps } from "../../src/sessions/forget";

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
    writer: () => ({ store: "book", root: "scene", physical: "original" }),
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
    use: { kind: "command", action: "forgetStanding", op: control.op, target } as AuthorityUse,
    authorized: candidate,
  };
  const stop = new AbortController();
  const retirement: RetirementAuthority = {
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
          release() {}, held: () => false, confirmed: () => false };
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
  return { ...f, h, flag, read, start, press, target, candidate, interrupt };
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
  expect(await hostKeys(f)).toEqual([other]);
  expect(h.activity!(scope)).toMatchObject({ state: "idle" });
});

async function hostKeys(f: Awaited<ReturnType<typeof mounted>>) {
  return Object.keys(await f.host.store.get(address, f.listing) as object);
}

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
  expect((await h.live.command!(scope, control, variant)).receipt.requested).toBe("stopSession");
  flag.authorized = f.candidate;
  flag.use = use;
  expect(await f.press()).toMatchObject({ why: "stale" });
  expect(await f.read()).toBe(incarnation);
  expect(await h.live.receipt!(scope, control.op)).toBeUndefined();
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
  const result = await f.press();
  expect(result.forgot).toBeTrue();
  await f.host.store.set(address, f.listing, { [key]: { definition: "guide" }, [other]: { definition: other } });
  expect((await f.h.sessions.standing(scope.user, scope.chat)).map(view => view.key)).toEqual([other]);
  expect(await f.read()).toBeUndefined();
  await f.h.close();
  const seat = await f.restart();
  const id = await f.seed(seat, key);
  expect(id).not.toBe(f.conv);
  await f.detach();
  const reopened = f.start();
  const fresh = await f.read(reopened);
  expect(fresh).toBeString();
  expect(fresh).not.toBe(f.incarnation);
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
  await expect(restored.sessions.standing(scope.user, scope.chat)).rejects.toThrow();
  expect(await hostKeys(f)).toEqual([other]);
});
