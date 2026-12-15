// A seat where the host gives no `durable` port is in memory, on pi durable's memory storage: it is
// not kept past `close()`, two holds of one root session share it, it stays alive across turns of
// one harness instance so sessions survive between turns in memory, and `close()` drops it with
// nothing kept on disk or to copy. Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Activity } from "../../src/durable/activity";
import type { Log } from "../../src/contract";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { entriesOf } from "../../src/durable/view";

const quiet = (): void => undefined;
const LOG: Log = { debug: quiet, info: quiet, warn: quiet, error: quiet };
const SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
const OWNER = { user: "user-a", chat: "chat-a", session: "s1" };

test("a seat with no port is in memory, shared across turns until close, gone after close, and has nothing to copy", async () => {
  const seats = new Seats(undefined, LOG, SETTINGS);
  expect(seats.kept).toBe(false);
  const one = await seats.hold(OWNER, SETTINGS);
  const two = await seats.hold(OWNER, SETTINGS);
  expect(one.seat).toBe(two.seat);
  expect(one.seat.kept).toBe(false);
  const conversation = (await one.seat.harness.conversation(await one.seat.conversation("notes", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
  await (await conversation.submit({ type: "write", entry: { kind: "rph.fixture", data: { text: "Fixture: the tide turned." } } }, BACKGROUND_CONTEXT)).status(BACKGROUND_CONTEXT);
  one.release();
  expect(seats.inMemory).toBe(1);
  two.release();
  // Kept in memory across turns of one harness instance until close.
  expect(seats.inMemory).toBe(1);
  expect(seats.size).toBe(0);
  expect(await seats.stored(OWNER)).toBe(true);

  const same = await seats.hold(OWNER, SETTINGS);
  expect(same.seat).toBe(one.seat);
  const notes = (await same.seat.harness.conversation((await same.seat.find("notes", BACKGROUND_CONTEXT))!, BACKGROUND_CONTEXT))!;
  expect((await entriesOf(notes, BACKGROUND_CONTEXT)).filter((entry) => entry.kind === "rph.fixture")).toHaveLength(1);
  expect(await seats.copy(OWNER, "never.sqlite")).toEqual({ copied: false, reason: "none" });
  same.release();
  await seats.close();
  expect(seats.inMemory).toBe(0);
  expect(await seats.stored(OWNER)).toBe(false);
});

test("shutdown sees all seats of an authenticated user, durable receipts, concurrent effects and revoked ownership", async () => {
  const scope = { user: OWNER.user, host: "fixture", generation: "1", principal: "owner",
    grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const activity = new Activity("fixture", (s) => s.generation !== "1" ? "stale" : s.grant.id !== "g" || s.principal !== "owner" ? "forbidden" : "ready");
  const refused = new Seats(undefined, LOG, SETTINGS, async () => { throw new Error("fixture"); }, { activity });
  await expect(refused.hold(OWNER, SETTINGS)).rejects.toThrow("fixture");
  expect(activity.snapshot(scope).state).toBe("idle");
  const seats = new Seats(undefined, LOG, SETTINGS, undefined, { activity });
  seats.recovery = () => { throw new Error("fixture"); };
  await expect(seats.hold(OWNER, SETTINGS)).rejects.toThrow("fixture");
  expect(activity.snapshot(scope).state).toBe("idle");
  seats.recovery = undefined;
  const opening = seats.hold(OWNER, SETTINGS);
  expect(activity.snapshot(scope).state).toBe("unknown");
  const a = await opening;
  const b = await seats.hold({ ...OWNER, chat: "elsewhere", session: "other" }, SETTINGS);
  try {
    expect(activity.snapshot(scope).state).toBe("idle");
    const conversation = await a.seat.conversation("notes", BACKGROUND_CONTEXT);
    const gate = Promise.withResolvers<void>();
    const queued = a.seat.harness.commit(() => gate.promise, BACKGROUND_CONTEXT);
    expect(activity.snapshot(scope)).toMatchObject({ state: "busy", pendingWrites: 1 });
    gate.resolve();
    await queued;
    const pending = a.seat.give(conversation, { role: "user", content: "Fixture lantern", timestamp: 1 }, BACKGROUND_CONTEXT);
    const done = b.seat.activity!.begin("unresolved");
    const checkpoint = a.seat.activity!.begin("uncheckpointed");
    expect(activity.snapshot(scope)).toMatchObject({ state: "busy", unresolved: 1, uncheckpointed: 1, pendingWrites: 1 });
    expect(activity.snapshot({ ...scope, user: "else" }).state).toBe("idle");
    await pending;
    checkpoint();
    checkpoint();
    expect(activity.snapshot(scope)).toEqual({ state: "busy", unresolved: 1, uncheckpointed: 0, pendingWrites: 0 });
    done();
    expect(activity.snapshot(scope).state).toBe("idle");
    for (const invalid of [{ host: "else" }, { principal: "else" }, { grant: { ...scope.grant, id: "else" } }, { generation: "2" }]) {
      expect(activity.snapshot({ ...scope, ...invalid }).state).toBe("unknown");
    }
    a.seat.activity!.uncertain();
    expect(activity.snapshot(scope)).toEqual({ state: "unknown", reason: "unresolved" });
  } finally {
    a.release();
    b.release();
    await seats.close(true);
  }
  expect(activity.snapshot(scope)).toEqual({ state: "unknown", reason: "closed" });
});

test("a guarded writer accounts for each hold and keeps recovery with the observed opening", async () => {
  const scope = { user: OWNER.user, host: "fixture", generation: "1", principal: "owner",
    grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const activity = new Activity("fixture", () => "ready");
  const seats = new Seats(undefined, LOG, SETTINGS, undefined, { activity });
  const hold = Promise.withResolvers<void>();
  let state: "owned" | "held" | "unknown" = "held";
  seats.guardRecovery({
    acquire: async () => undefined, inventory: () => "ready",
    seat: owner => owner.session === OWNER.session && owner.user === OWNER.user && owner.chat === OWNER.chat ? {
      check: () => state, until: () => hold.promise, interrupted: () => false,
    } : undefined,
  });
  const key = { task: 1, conversation: 2, kind: "listen" } as Parameters<import("../../src/durable/recovery").Recovery["check"]>[0];
  const policy = seats.recovery!(OWNER);
  expect(policy.check(key)).toBe("held");
  expect(policy.until!(key)).toBe(hold.promise);
  state = "owned";
  hold.resolve();
  expect(policy.check(key)).toBe("owned");
  state = "unknown";
  expect(policy.check(key)).toBe("unknown");
  expect(seats.recovery!({ ...OWNER, chat: undefined }).check(key)).toBe("unknown");
  const a = await seats.hold(OWNER, SETTINGS);
  try {
    const b = await seats.hold({ user: OWNER.user, session: "another" }, SETTINGS);
    try {
      expect(activity.snapshot(scope)).toMatchObject({ state: "busy", uncheckpointed: 2 });
      expect(activity.snapshot({ ...scope, user: "elsewhere" }).state).toBe("idle");
      a.release();
      a.release();
      expect(activity.snapshot(scope)).toMatchObject({ state: "busy", uncheckpointed: 1 });
    } finally { await b.letGo(); }
    expect(activity.snapshot(scope).state).toBe("idle");
  } finally {
    a.release();
    await seats.close(true);
  }
});
