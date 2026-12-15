// §5.1. Invented keys and scopes on the same Pi seats as standing.test.ts,
// including the original key's fork, passive inbox and a reopened SQLite seat.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Harness, type Storage } from "@earendil-works/pi-durable";
import type { Control, DurablePort, OwnerScope } from "../../src/contract";
import { pendingStanding, standingCutoff, useStanding } from "../../src/durable/forget-intent";
import { standingReader, type StandingReader } from "../../src/durable/forget-standing";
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
  const readers = new WeakMap<Seat, StandingReader>();
  async function open(where = address) {
    // Capture the existing storage at Pi's normal open until Seat supplies
    // its reader directly. Keep both real backends and the real Harness.
    const original = Harness.open;
    let storage: Storage | undefined;
    Harness.open = (source, options, context) => {
      storage = source;
      return original(source, options, context);
    };
    try {
      const held = await seats.hold(where, settings);
      if (storage) readers.set(held.seat, standingReader(storage));
      return held;
    } finally {
      Harness.open = original;
    }
  }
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
    reader: (s) => readers.get(s)!,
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
  return { seat, seats, open, api, seed, restart, press, service, deps, busy, port, dir, host, listing, conv, sibling, incarnation, invalidated, control };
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
    await expect(service.recover(again, address)).rejects.toThrow("unresolved");
    deps.readOnly = false;
    deps.invalidate = async () => {};
    await service.recover(again, address);
    await service.recover(again, address);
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
    await service.recover(again, address);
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
