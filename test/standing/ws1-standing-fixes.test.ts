// Regression tests for RPH 1.2.2.4.12 WS1:
// 1. Auto-heal of 1.2.2.4.11 broken post-swipe DB state (carried rph.view on C_orig, handoffWindow
//    pi.reset mutated onto T1's tipStretch, two off-turn BEFORE_ANY="" stretches forking C_orig -> C_fork
//    leaving stretch #1's entries on C_orig past C_fork's fork point, then swiping T1 -> T1_swipe),
//    plus cross-conversation `giveBackSaid` after a forked pre-first-request failure.
// 2. Decoupled `handoffWindow` ("Housekeeping now -> By hand") surviving a swipe of Turn N.
// 3. Off-turn `BEFORE_ANY` chronological ordering (no spurious forks/replays) and `scopeOf`
//    normalization (never leaking `turn: ""` to host ports).
// 4. Real `SAID_UPDATE(failed, why)` before task abort (never falsely reporting "it was stopped")
//    and visible host trace fault reporting on `begin()` exceptions.
// 5. Turn-scoped `closed-scenes` reverted by `turnLeft`, and `@<CharacterName>` routing via
//    `NamesPort.played` to active ensemble / understudy sessions without rogue standalone sessions.
// Every name and text is invented.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ResetEntry } from "@earendil-works/pi-durable";
import type { Environment, FilesPort, JsonObject, Scope, UserScope } from "../../src/contract";
import { WINDOW as WINDOW_KEPT } from "../../src/durable/edits";
import { KEYS, Seat } from "../../src/durable/seat";
import { ENTRY_RELAID, INDEX, STRETCH, TEXT, WINDOW } from "../../src/durable/standing";
import { INPUT, VIEW } from "../../src/durable/view";
import type { Answer, RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, request, stage, USER } from "../harness/support";
import { all, whose } from "./support";

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function plainDef(name: string, opts: { tools?: string } = {}): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${opts.tools ?? ""}]\n---\nFixture ${name}: you work on the turn.\n`;
}

function standingDef(name: string, opts: { tools?: string; extra?: string } = {}): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: [${opts.tools ?? ""}]\n${opts.extra ?? ""}---\nFixture ${name}: you keep your own thread.\n`;
}

const call = (name: string, args: JsonObject, id: string): Reply => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): Reply => ({ pieces: [{ text }] });

function byTag<K extends string>(who: (r: RecordedRequest) => K, scripts: Partial<Record<K, Answer[]>>, asked: Partial<Record<K, RecordedRequest[]>> = {}): Answer[] {
  const next: Partial<Record<K, number>> = {};
  const answer: Answer = (r) => {
    const key = who(r);
    (asked[key] ??= []).push(r);
    const at = next[key] ?? 0;
    next[key] = at + 1;
    const script = scripts[key]?.[at];
    if (script === undefined) throw new Error(`Fixture ${key} was asked more than its script holds (${at + 1}).`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

async function until(s: Awaited<ReturnType<typeof stage>>, check: () => boolean, ms = 5_000): Promise<void> {
  const limit = performance.now() + ms;
  while (!check()) {
    await s.clock.idle();
    if (performance.now() > limit) throw new Error("Timed out waiting for condition.");
    await Bun.sleep(2);
  }
}

/** Wraps a `FilesPort` to throw RPE's exact `safeId` error if `scope.turn === ""` or `scope.session === ""` ever leaks. */
function strictScopeFilesPort(inner: FilesPort): FilesPort {
  const check = (scope: Scope | UserScope): void => {
    if ("session" in scope && !/^[A-Za-z0-9_-]+$/.test(scope.session)) {
      throw new Error(`A session id must be letters, digits, "_" and "-": ${JSON.stringify(scope.session)}.`);
    }
    if ("turn" in scope && scope.turn !== undefined && !/^[A-Za-z0-9_-]+$/.test(scope.turn)) {
      throw new Error(`A turn id must be letters, digits, "_" and "-": ${JSON.stringify(scope.turn)}.`);
    }
  };
  return {
    layers: (scope) => {
      check(scope);
      return inner.layers(scope);
    },
    places: (scope, agent) => {
      check(scope);
      return inner.places(scope, agent);
    },
    ...(inner.moved !== undefined ? { moved: (scope) => (check(scope), inner.moved!(scope)) } : {}),
    ...(inner.carried !== undefined ? { carried: (scope) => (check(scope), inner.carried!(scope)) } : {}),
    read: (scope, path, range) => (check(scope), inner.read(scope, path, range)),
    readBytes: (scope, path, span) => (check(scope), inner.readBytes(scope, path, span)),
    find: (scope, query) => (check(scope), inner.find(scope, query)),
    write: (scope, path, op, by) => (check(scope), inner.write(scope, path, op, by)),
    ...(inner.watch !== undefined ? { watch: (scope, target, onChange) => (check(scope), inner.watch!(scope, target, onChange)) } : {}),
  };
}

test("1.2.2.4.12 WS1 #1: auto-heals 1.2.2.4.11 broken post-swipe cross-conversation DB state on swipe without manual SQLite edits", async () => {
  const asked: Partial<Record<"chief" | "character", RecordedRequest[]>> = {};
  const s = await stage({
    durable: true,
    chat: [
      { id: "t0", role: "user", name: "Player", text: "Earlier harbor arrival." },
      { id: "t1", role: "assistant", name: "Narrator", text: "Original turn one reply." },
    ],
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/character.md": standingDef("character", { tools: "" }),
    },
    names: {
      agent: (_scope, agent) => ({ name: agent.id }),
      played: async (_scope, plays) => (plays === "c-1" || plays === "Mara" ? { id: "c-1", name: "Mara" } : undefined),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture character:") ? "character" : "chief"),
      {
        chief: [
          call("say", { to: "@character:c-1", text: "Swipe turn one: report your watch from the pier.", wait: true }, "s-1"),
          words("<reply>Swipe turn one reply with Mara healed.</reply>"),
          call("say", { to: "@character:c-1", text: "Turn two follow-up: confirm everything stayed intact.", wait: true }, "s-2"),
          words("<reply>Turn two reply after heal.</reply>"),
        ],
        character: [
          words("Mara healed: watch intact on the pier."),
          words("Mara turn two: still standing cleanly."),
        ],
      },
      asked,
    ),
  });

  // Seed turns.jsonl with t0 -> t1, then t1_swipe with parent t0 (swiping t1 off line!).
  await writeFile(
    join(s.dir, "host", "chats", CHAT, "turns.jsonl"),
    [
      JSON.stringify({ turn: "t0", parent: null, at: 1000 }),
      JSON.stringify({ turn: "t1", parent: "t0", at: 2000 }),
      JSON.stringify({ turn: "t1", left: true, at: 3500 }),
      JSON.stringify({ turn: "t1_swipe", parent: "t0", at: 3600 }),
      JSON.stringify({ turn: "t2", parent: "t1_swipe", at: 4000 }),
    ].join("\n") + "\n",
    "utf8",
  );

  // Seed the EXACT 1.2.2.4.11 broken SQLite state for `character:c-1`:
  // - `C_orig` holds pre-patch carried `rph.view` stretch `s-t0` (`conversation: undefined`),
  //   Turn `t1` stretch `s-t1` (`conversation: undefined`, mutated by 1.2.2.4.11 `handoffWindow` to include `pi.reset` + handoff `rph.input` + `rph.window`),
  //   AND off-turn stretch #1 `s-off-1` (`turn: ""`, `conversation: C_orig`, entries on `C_orig` past `C_fork`'s fork point!).
  // - `C_fork` was forked by 1.2.2.4.11 from `C_orig` at `s-t1.last` (BEFORE `s-off-1`'s entries!), holding `ENTRY_RELAID` + off-turn stretch #2 `s-off-2` (`turn: ""`, `conversation: C_fork`).
  const dbFile = await s.env.durable!.file({ user: USER, chat: CHAT });
  let cOrigId = 0;
  let cForkId = 0;
  const seat = await Seat.open({ file: dbFile, restartLimit: 3, progressMs: 10, persistWithinMs: 10, report: () => {} });
  try {
    let t0OutId = 0;
    let t1HandoffLastId = 0;
    let off1OutId = 0;
    await seat.harness.commit(async (tx) => {
      const cOrig = await tx.createConversation({ ownership: { kind: "ownerless" } });
      cOrigId = cOrig.id as number;
      // Pre-patch Turn t0 stretch (`rph.view`, `conversation: undefined`):
      const t0In = await tx.appendEntry(cOrig.id, { kind: INPUT, model: [{ role: "user", content: "PRE_PATCH_T0_CARRIED_MEMORY", timestamp: 1000 }] });
      await tx.appendEntry(cOrig.id, { kind: VIEW, data: { items: [{ e: t0In.id as number, i: 0 }] } });
      const t0Out = await tx.appendEntry(cOrig.id, {
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          content: [{ type: "text", text: "PRE_PATCH_T0_ANSWER" }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "test",
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 1100,
        }],
      });
      t0OutId = t0Out.id as number;

      // Turn t1 stretch + 1.2.2.4.11 `handoffWindow` `pi.reset` mutated onto `s-t1.last`:
      await tx.appendEntry(cOrig.id, { kind: INPUT, model: [{ role: "user", content: "SWIPED_T1_INPUT", timestamp: 2000 }] });
      await tx.appendEntry(cOrig.id, {
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          content: [{ type: "text", text: "SWIPED_T1_ANSWER" }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "test",
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 2100,
        }],
      });
      await tx.appendEntry(cOrig.id, { kind: ResetEntry.kind, head: "self" });
      await tx.appendEntry(cOrig.id, { kind: INPUT, model: [{ role: "user", content: "HANDOFF_NOTE_ON_T1", timestamp: 2200 }], data: { handoff: true } });
      const t1HandoffLast = await tx.appendEntry(cOrig.id, { kind: WINDOW_KEPT, data: { kept: { things: [] } } });
      t1HandoffLastId = t1HandoffLast.id as number;

      // Off-turn stretch #1 on C_orig (entries live ONLY on C_orig, past C_fork's fork point!):
      await tx.appendEntry(cOrig.id, { kind: INPUT, model: [{ role: "user", content: "OFF_TURN_ONE_ON_CORIG", timestamp: 2500 }] });
      const off1Out = await tx.appendEntry(cOrig.id, {
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          content: [{ type: "text", text: "OFF_TURN_ONE_ANSWER_ON_CORIG" }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "test",
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 2600,
        }],
      });
      off1OutId = off1Out.id as number;
    }, seat.own);

    // 1.2.2.4.11 forked C_orig -> C_fork at `t1HandoffLast` in a separate commit (leaving `s-off-1` entries behind on C_orig!).
    await seat.harness.commit(async (tx) => {
      const cFork = await tx.forkConversation(cOrigId as never, t1HandoffLastId as never, { ownership: { kind: "ownerless" } });
      cForkId = cFork.id as number;
      const relaid = await tx.appendEntry(cFork.id, {
        kind: ENTRY_RELAID,
        model: [
          { role: "user", content: "OFF_TURN_ONE_ON_CORIG", timestamp: 2500 },
          {
            role: "assistant",
            content: [{ type: "text", text: "OFF_TURN_ONE_ANSWER_ON_CORIG" }],
            api: "anthropic-messages",
            provider: "anthropic",
            model: "test",
            usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "stop",
            timestamp: 2600,
          },
        ],
        data: { stretch: "s-off-1", turn: "" },
      });
      await tx.appendEntry(cFork.id, { kind: INPUT, model: [{ role: "user", content: "OFF_TURN_TWO_ON_CFORK", timestamp: 3000 }] });
      const off2Out = await tx.appendEntry(cFork.id, {
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          content: [{ type: "text", text: "OFF_TURN_TWO_ANSWER_ON_CFORK" }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "test",
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 3100,
        }],
      });

      // Active conversation key points to C_fork!
      const keyDoc = await tx.doc(KEYS, "standing:character:c-1", cForkId);
      keyDoc.id = cForkId;

      await tx.doc(STRETCH, "s-t0", {
        id: "s-t0",
        turn: "t0",
        cause: { run: "r-t0", turn: "t0" },
        replayed: [],
        took: [],
        status: "done",
        began: 1000,
        ended: 1100,
        from: 0,
        last: t0OutId,
      });
      await tx.doc(STRETCH, "s-t1", {
        id: "s-t1",
        turn: "t1",
        cause: { run: "r-t1", turn: "t1" },
        base: "s-t0",
        replayed: [],
        took: [],
        status: "done",
        began: 2000,
        ended: 2100,
        from: t0OutId,
        last: t1HandoffLastId,
      });
      await tx.doc(STRETCH, "s-off-1", {
        id: "s-off-1",
        turn: "",
        cause: { run: "r-off-1" },
        base: "s-t1",
        replayed: [],
        took: [],
        status: "done",
        began: 2500,
        ended: 2600,
        from: t1HandoffLastId,
        last: off1OutId,
        conversation: cOrigId,
      });
      await tx.doc(STRETCH, "s-off-2", {
        id: "s-off-2",
        turn: "",
        cause: { run: "r-off-2" },
        base: "s-t1",
        replayed: ["s-off-1"],
        took: [],
        status: "done",
        began: 3000,
        ended: 3100,
        from: relaid.id as number,
        last: off2Out.id as number,
        conversation: cForkId,
      });

      const idx = await tx.doc(INDEX, "character:c-1", null);
      idx.stretches = ["s-t0", "s-t1", "s-off-1", "s-off-2"];
      idx.conversations = [cOrigId, cForkId];
    }, seat.own);
  } finally {
    await seat.close();
  }
  await s.env.store.set({ user: USER }, `standing/${CHAT}/keys`, { "character:c-1": { definition: "character", plays: "c-1" } });

  // Swipe Turn `t1` -> `t1_swipe` (parent: `t0`). Zero manual DB edits!
  const swipeRes = await s.turn(request("t1_swipe", { lead: "chief", parent: "t0", kind: "swipe" }));
  expect(swipeRes.outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1_swipe");

  // Waiting caller received Mara's healed answer with ZERO errors!
  expect(asked.character).toHaveLength(1);
  const maraReq1 = all(asked.character![0]!);
  expect(maraReq1).toContain("PRE_PATCH_T0_CARRIED_MEMORY");
  expect(maraReq1).toContain("OFF_TURN_ONE_ON_CORIG");
  expect(maraReq1).toContain("OFF_TURN_TWO_ON_CFORK");
  expect(maraReq1).not.toContain("SWIPED_T1_INPUT");
  const chiefAfterSay = all(asked.chief![1]!);
  expect(chiefAfterSay).toContain("Mara healed: watch intact on the pier.");
  expect(chiefAfterSay).not.toContain("it was stopped");
  expect(chiefAfterSay).not.toContain("holds no message at entry");

  // Subsequent Turn `t2` continues cleanly on the healed conversation!
  const t2Res = await s.turn(request("t2", { lead: "chief", parent: "t1_swipe" }));
  expect(t2Res.outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");
  expect(asked.character).toHaveLength(2);
  expect(all(asked.chief![3]!)).toContain("Mara turn two: still standing cleanly.");

  // Close harness before inspecting SQLite directly to verify neither C_orig nor C_fork was clobbered.
  await s.harness.close();
  const checkSeat = await Seat.open({ file: dbFile, restartLimit: 3, progressMs: 10, persistWithinMs: 10, report: () => {} });
  try {
    const activeConv = await checkSeat.find("standing:character:c-1", checkSeat.own);
    expect(activeConv).toBeDefined();
    expect(activeConv as number).not.toBe(cOrigId);
    expect(activeConv as number).not.toBe(cForkId);
  } finally {
    await checkSeat.close();
  }
});

test("1.2.2.4.12 WS1 #1b: cross-conversation giveBackSaid resolves pre-fork entryIds cleanly when a forked stretch fails before first request", async () => {
  const broken = { on: false };
  const asked: Partial<Record<"chief" | "keeper", RecordedRequest[]>> = {};
  const warns: string[] = [];
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "" }),
    },
    around: (env): Environment => ({
      ...env,
      log: {
        ...env.log,
        warn: (msg, data) => {
          warns.push(msg);
          env.log.warn(msg, data);
        },
      },
      tools: {
        all: async (scope) => {
          if (broken.on) throw new Error("Fixture: post-fork tool list unavailable.");
          return env.tools.all(scope);
        },
        ...(env.tools.known !== undefined ? { known: () => env.tools.known!() } : {}),
      },
    }),
    answers: byTag(
      (r) => (whose(r).includes("Fixture keeper:") ? "keeper" : "chief"),
      {
        chief: [
          call("say", { to: "@keeper", text: "Turn 0 lamp.", wait: true }, "s-0"),
          words("<reply>Turn 0 done.</reply>"),
          call("say", { to: "@keeper", text: "Turn 1 original lamp.", wait: true }, "s-1"),
          words("<reply>Turn 1 done.</reply>"),
          () => {
            broken.on = true;
            return call("say", { to: "@keeper", text: "Turn 1 swipe lamp.", wait: true }, "s-1b");
          },
          words("<reply>Turn 1 swipe done after failure.</reply>"),
        ],
        keeper: [
          words("Keeper t0 done."),
          words("Keeper t1 done."),
          words("Keeper recovered on forked conversation."),
        ],
      },
      asked,
    ),
  });

  expect((await s.turn(request("t0", { lead: "chief" }))).outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t0");
  expect((await s.turn(request("t1", { lead: "chief", parent: "t0" }))).outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Swiping t1 -> t1b triggers `needsFork = true` (C1 -> C2), then `brokenTools` fails before first request -> `giveBackSaid`!
  expect((await s.turn(request("t1b", { lead: "chief", parent: "t0", kind: "swipe" }))).outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1b");

  // `giveBackSaid` MUST NOT warn/fail when resolving pre-fork C1 entryIds on post-fork C2!
  expect(warns.some((w) => w.includes("could not be returned to Pi's inbox"))).toBe(false);
  // Waiting caller saw real failure reason, not "stopped"!
  const chiefAfterFail = all(asked.chief![5]!);
  expect(chiefAfterFail).toContain("Fixture: post-fork tool list unavailable.");
  expect(chiefAfterFail).not.toContain("it was stopped");

  // Once tools recover, next words on C2 take the returned words cleanly!
  broken.on = false;
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Follow-up after fork recovery.")).toBe("woken");
  await until(s, () => (asked.keeper?.length ?? 0) >= 3);
  const recoveredReq = all(asked.keeper![2]!);
  expect(recoveredReq).toContain("Turn 1 swipe lamp.");
  expect(recoveredReq).toContain("Follow-up after fork recovery.");
});

test("1.2.2.4.12 WS1 #2: handoffWindow records its own housekeeping stretch decoupled from swipeable tipStretch so swiping Turn N preserves manual housekeeping", async () => {
  const TABLE_TEXT = "GM Table: Harbor lighthouse watch schedule.";
  const ACTIVE_USER_TEXT = `PRE_HANDOFF_RAW_TURN_N_BLOAT\n\n${TABLE_TEXT}`;
  const tableStart = ACTIVE_USER_TEXT.indexOf(TABLE_TEXT);
  const tableEnd = tableStart + TABLE_TEXT.length;
  const asked: Partial<Record<"chief" | "gm", RecordedRequest[]>> = {};

  const s = await stage({
    durable: true,
    chat: [
      { id: "t0", role: "user", name: "Player", text: "Turn 0." },
      { id: "t1", role: "assistant", name: "Narrator", text: "Turn 1." },
    ],
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/gm.md": standingDef("gm", { tools: "window" }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture gm:") ? "gm" : "chief"),
      {
        chief: [
          call("say", { to: "@gm", text: "Swipe of Turn 1: check the watch.", wait: true }, "s-1"),
          words("<reply>Swipe Turn 1 reply.</reply>"),
        ],
        gm: [words("GM answer after swipe with housekeeping preserved.")],
      },
      asked,
    ),
  });

  await writeFile(
    join(s.dir, "host", "chats", CHAT, "turns.jsonl"),
    [
      JSON.stringify({ turn: "t0", parent: null, at: 1000 }),
      JSON.stringify({ turn: "t1", parent: "t0", at: 2000 }),
    ].join("\n") + "\n",
    "utf8",
  );

  const dbFile = await s.env.durable!.file({ user: USER, chat: CHAT });
  let t1OrigLast = 0;
  const seat = await Seat.open({ file: dbFile, restartLimit: 3, progressMs: 10, persistWithinMs: 10, report: () => {} });
  try {
    await seat.harness.commit(async (tx) => {
      const conv = await tx.createConversation({ ownership: { kind: "ownerless" } });
      const keyDoc = await tx.doc(KEYS, "standing:gm", conv.id as number);
      keyDoc.id = conv.id as number;
      const t0In = await tx.appendEntry(conv.id, { kind: INPUT, model: [{ role: "user", content: "PRE_PATCH_T0_RAW_MASSIVE_LOG", timestamp: 1000 }] });
      await tx.appendEntry(conv.id, { kind: VIEW, data: { items: [{ e: t0In.id as number, i: 0 }] } });
      const t0Out = await tx.appendEntry(conv.id, {
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          content: [{ type: "text", text: "T0 ruling." }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "test",
          usage: { input: 90000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 90020, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 1100,
        }],
      });
      const t1In = await tx.appendEntry(conv.id, { kind: INPUT, model: [{ role: "user", content: ACTIVE_USER_TEXT, timestamp: 2000 }] });
      await tx.appendEntry(conv.id, { kind: VIEW, data: { items: [{ e: t0In.id as number, i: 0 }, { e: t0Out.id as number, i: 0 }, { e: t1In.id as number, i: 0 }] } });
      const t1Out = await tx.appendEntry(conv.id, {
        kind: "pi.assistant",
        model: [{
          role: "assistant",
          content: [{ type: "text", text: "T1 ruling." }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "test",
          usage: { input: 120000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120020, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: 2100,
        }],
      });
      t1OrigLast = t1Out.id as number;
      await tx.doc(STRETCH, "s-t0", { id: "s-t0", turn: "t0", cause: { run: "r0", turn: "t0" }, replayed: [], took: [], status: "done", began: 1000, ended: 1100, from: 0, last: t0Out.id as number, window: { tokens: 90000, of: 200000 } });
      await tx.doc(STRETCH, "s-t1", { id: "s-t1", turn: "t1", cause: { run: "r1", turn: "t1" }, base: "s-t0", replayed: [], took: [], status: "done", began: 2000, ended: 2100, from: t0Out.id as number, last: t1OrigLast, window: { tokens: 120000, of: 200000 } });
      const winDoc = await tx.doc(WINDOW, "s-t1", null);
      winDoc["kept"] = {
        things: [
          {
            name: "window:gm/table",
            kind: "window",
            what: { window: "gm", part: "table" },
            tokens: 18,
            since: 0,
            state: "carried",
            hash: sha256Hex(TABLE_TEXT),
            at: { message: sha256Hex(ACTIVE_USER_TEXT), start: tableStart, end: tableEnd, hash: sha256Hex(TABLE_TEXT) },
          },
        ],
      };
      const idx = await tx.doc(INDEX, "gm", null);
      idx.stretches = ["s-t0", "s-t1"];
    }, seat.own);
  } finally {
    await seat.close();
  }
  await s.env.store.set({ user: USER }, `standing/${CHAT}/keys`, { gm: { definition: "gm" } });

  // Run "Housekeeping now -> By hand".
  const ho = await s.harness.sessions.handoff(USER, CHAT, "gm", { note: "Housekeeping by hand", keep: ["window:gm/table"] });
  expect(ho).toEqual({ ok: true, key: "gm", kept: ["window:gm/table"] });

  // Swipe Turn `t1` -> `t1_swipe` (parent: `t0`). Manual housekeeping MUST survive!
  await writeFile(
    join(s.dir, "host", "chats", CHAT, "turns.jsonl"),
    [
      JSON.stringify({ turn: "t0", parent: null, at: 1000 }),
      JSON.stringify({ turn: "t1", parent: "t0", at: 2000 }),
      JSON.stringify({ turn: "t1", left: true, at: 3000 }),
      JSON.stringify({ turn: "t1_swipe", parent: "t0", at: 3100 }),
    ].join("\n") + "\n",
    "utf8",
  );
  const res = await s.turn(request("t1_swipe", { lead: "chief", parent: "t0", kind: "swipe" }));
  expect(res.outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1_swipe");

  expect(asked.gm).toHaveLength(1);
  const gmReq = all(asked.gm![0]!);
  expect(gmReq).toContain("Housekeeping by hand");
  expect(gmReq).toContain(TABLE_TEXT);
  // Pre-handoff raw bloat from t0 and t1 MUST NOT be resurrected!
  expect(gmReq).not.toContain("PRE_PATCH_T0_RAW_MASSIVE_LOG");
  expect(gmReq).not.toContain("PRE_HANDOFF_RAW_TURN_N_BLOAT");
  expect(gmReq).not.toContain("T0 ruling.");
  expect(gmReq).not.toContain("T1 ruling.");

  // Close harness and verify `s-t1.last` was NOT mutated and a dedicated `handoff: true` stretch was recorded!
  await s.harness.close();
  const verifySeat = await Seat.open({ file: dbFile, restartLimit: 3, progressMs: 10, persistWithinMs: 10, report: () => {} });
  try {
    const s1Snap = await verifySeat.harness.snapshot(STRETCH, "s-t1", verifySeat.own);
    expect(s1Snap?.["last"]).toBe(t1OrigLast);
    const idxSnap = await verifySeat.harness.snapshot(INDEX, "gm", verifySeat.own);
    const ids = idxSnap?.["stretches"] as string[];
    expect(ids.length).toBeGreaterThanOrEqual(4);
    const hoSnap = await verifySeat.harness.snapshot(STRETCH, ids[2]!, verifySeat.own);
    expect(hoSnap?.["handoff"]).toBe(true);
    expect(hoSnap?.["turn"]).toBe("");
  } finally {
    await verifySeat.close();
  }
});

test("1.2.2.4.12 WS1 #3: sequential off-turn stretches stay ordered at tip without spurious forks, and strict FilesPort/ChatPort never see turn: ''", async () => {
  const asked: Partial<Record<"keeper", RecordedRequest[]>> = {};
  const sceneScopes: Scope[] = [];
  const s = await stage({
    durable: true,
    filesPort: strictScopeFilesPort,
    files: {
      ".agents/keeper.md": standingDef("keeper", { tools: "" }),
    },
    around: (env): Environment => ({
      ...env,
      chat: {
        ...env.chat,
        scene: async (scope) => {
          sceneScopes.push(scope);
          if (scope.turn === "") throw new Error(`A turn id must be letters, digits, "_" and "-": "".`);
          return "scene-harbor";
        },
      },
    }),
    answers: byTag(
      () => "keeper",
      {
        keeper: [
          words("Off-turn piece one."),
          words("Off-turn piece two."),
        ],
      },
      asked,
    ),
  });

  // No turns played yet (`head().turn === undefined` -> `turn === BEFORE_ANY === ""`): run two sequential off-turn pieces!
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "First off-turn note.")).toBe("woken");
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "keeper").length >= 1);
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Second off-turn note.")).toBe("woken");
  await until(s, () => s.trace.of("agent_ended").filter((r) => r.agent?.key === "keeper").length >= 2);

  // Zero `turn: ""` ever passed to `ChatPort.scene` or `strictScopeFilesPort`!
  expect(sceneScopes.length).toBeGreaterThanOrEqual(2);
  expect(sceneScopes.every((sc) => sc.turn !== "")).toBe(true);

  // Second request carries first off-turn piece cleanly.
  expect(all(asked.keeper![1]!)).toContain("First off-turn note.");
  expect(all(asked.keeper![1]!)).toContain("Off-turn piece one.");

  // Close harness and verify the 2nd off-turn stretch stayed on the SAME conversation (no spurious fork, no replay)!
  await s.harness.close();
  const dbFile = await s.env.durable!.file({ user: USER, chat: CHAT });
  const seat = await Seat.open({ file: dbFile, restartLimit: 3, progressMs: 10, persistWithinMs: 10, report: () => {} });
  try {
    const idxSnap = await seat.harness.snapshot(INDEX, "keeper", seat.own);
    const ids = idxSnap?.["stretches"] as string[];
    expect(ids).toHaveLength(2);
    const convs = idxSnap?.["conversations"] as number[] | undefined;
    expect(convs?.length ?? 1).toBe(1);
    const s2 = await seat.harness.snapshot(STRETCH, ids[1]!, seat.own);
    expect(s2?.["base"]).toBe(ids[0]);
    expect(s2?.["replayed"]).toEqual([]);
  } finally {
    await seat.close();
  }
});

test("1.2.2.4.12 WS1 #4: record.begin() exception emits real SAID_UPDATE(failed, why) before aborting and logs a visible trace fault event", async () => {
  const asked: Partial<Record<"chief" | "keeper", RecordedRequest[]>> = {};
  const s = await stage({
    durable: true,
    chat: [{ id: "t0", role: "user", name: "Player", text: "Turn 0." }],
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper.md": standingDef("keeper", { tools: "" }),
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture keeper:") ? "keeper" : "chief"),
      {
        chief: [
          call("say", { to: "@keeper", text: "Wake up and check the broken record.", wait: true }, "s-1"),
          words("<reply>Chief handled keeper startup failure.</reply>"),
        ],
      },
      asked,
    ),
  });

  await writeFile(join(s.dir, "host", "chats", CHAT, "turns.jsonl"), `${JSON.stringify({ turn: "t0", parent: null, at: 1000 })}\n`, "utf8");

  // Seed a corrupt earlier-build `rph.view` stretch referencing a non-existent entry id `999999` so `seat.byReference` throws inside `begin()` AFTER `STRETCH` is recorded!
  const dbFile = await s.env.durable!.file({ user: USER, chat: CHAT });
  const seat = await Seat.open({ file: dbFile, restartLimit: 3, progressMs: 10, persistWithinMs: 10, report: () => {} });
  try {
    await seat.harness.commit(async (tx) => {
      const conv = await tx.createConversation({ ownership: { kind: "ownerless" } });
      const keyDoc = await tx.doc(KEYS, "standing:keeper", conv.id as number);
      keyDoc.id = conv.id as number;
      const viewEntry = await tx.appendEntry(conv.id, { kind: VIEW, data: { items: [{ e: 999999, i: 0 }] } });
      await tx.doc(STRETCH, "s-corrupt", {
        id: "s-corrupt",
        turn: "t0",
        cause: { run: "r0", turn: "t0" },
        replayed: [],
        took: [],
        status: "done",
        began: 1000,
        ended: 1100,
        from: 0,
        last: viewEntry.id as number,
      });
      const idx = await tx.doc(INDEX, "keeper", null);
      idx.stretches = ["s-corrupt"];
    }, seat.own);
  } finally {
    await seat.close();
  }
  await s.env.store.set({ user: USER }, `standing/${CHAT}/keys`, { keeper: { definition: "keeper" } });

  const res = await s.turn(request("t1", { lead: "chief", parent: "t0" }));
  expect(res.outcome.status).toBe("released");

  // Waiting caller MUST receive the real failure reason (`holds no message at entry 999999`), NEVER `"it was stopped"`!
  const chiefSecond = all(asked.chief![1]!);
  expect(chiefSecond).toContain("holds no message at entry 999999");
  expect(chiefSecond).not.toContain("it was stopped");

  // Trace MUST carry a visible `{ kind: "session", change: "unreadable", key: "keeper", reason }` event!
  const faultEvents = s.trace.of("session").filter((r) => r.event.change === "unreadable" && r.event.key === "keeper");
  expect(faultEvents.length).toBeGreaterThanOrEqual(1);
  const firstEvent = faultEvents[0]!.event;
  expect(firstEvent.change === "unreadable" ? firstEvent.reason : "").toContain("holds no message at entry 999999");
});

test("1.2.2.4.12 WS1 #5c: closed-scenes markers are scoped to their closing turn and reverted on turnLeft", async () => {
  const asked: Partial<Record<"chief" | "keeper", RecordedRequest[]>> = {};
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/keeper/agent.yml": "name: keeper\ndescription: Fixture keeper.\nstanding: true\n",
      ".agents/keeper/tools.yml": "tools:\n  window: held\n",
      ".agents/keeper/context.yml": "prompt:\n  system-prompt: on\nsizes:\n  tellAtSceneEnd: true\n",
      ".agents/keeper/system-prompt.md": "Fixture keeper: you keep your own thread.\n",
    },
    answers: byTag(
      (r) => (whose(r).includes("Fixture keeper:") ? "keeper" : "chief"),
      {
        chief: [
          call("say", { to: "@keeper", text: "Harbor work in t1.", wait: true }, "s-1"),
          words("<reply>t1 done.</reply>"),
          call("say", { to: "@keeper", text: "Swipe t1b check.", wait: true }, "s-2"),
          words("<reply>t1b done.</reply>"),
          call("say", { to: "@keeper", text: "Post-close t2 check.", wait: true }, "s-3"),
          words("<reply>t2 done.</reply>"),
        ],
        keeper: [
          words("Keeper t1 harbor."),
          words("Keeper t1b swipe."),
          words("Keeper t2 after close."),
        ],
      },
      asked,
    ),
  });

  // Turn t1 runs in `scene-harbor` and closes `scene-harbor`.
  expect((await s.turn(request("t1", { lead: "chief", scene: "scene-harbor" }))).outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");
  await s.harness.sessions.sceneClosed({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, "scene-harbor");

  // Swiping t1 away (`turnLeft`) reverts the closed-scene marker recorded by t1!
  await s.harness.turnLeft({ user: USER, chat: CHAT, session: "s1", turn: "t1" });

  // Run t1b (still in scene-harbor) — keeper MUST NOT receive `scene_closed` for `scene-harbor`!
  expect((await s.turn(request("t1b", { lead: "chief", scene: "scene-harbor" }))).outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1b");
  expect(all(asked.keeper![1]!)).not.toContain("A scene has closed.");

  // Now close `scene-harbor` on t1b (kept on line) and move to t2 in `scene-cliff`: keeper MUST receive `scene_closed`!
  await s.harness.sessions.sceneClosed({ user: USER, chat: CHAT, session: "s1", turn: "t1b" }, "scene-harbor");
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1b", scene: "scene-cliff" }))).outcome.status).toBe("released");
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t2");
  expect(all(asked.keeper![2]!)).toContain("A scene has closed.");
});

test("1.2.2.4.12 WS1 #5d: @<CharacterName> and @character:<Name> route via NamesPort.played to active ensemble and understudy sessions without creating rogue standalone sessions", async () => {
  const asked: Partial<Record<"chief" | "ensemble" | "understudy" | "character", RecordedRequest[]>> = {};
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": plainDef("chief", { tools: "say" }),
      ".agents/character.md": standingDef("character", { tools: "" }),
      ".agents/ensemble.md": standingDef("ensemble", { tools: "" }),
      ".agents/understudy.md": standingDef("understudy", { tools: "" }),
    },
    names: {
      agent: (_scope, agent) => ({ name: agent.id }),
      played: async (_scope, plays, definition) => {
        if (plays === "Bram" || plays === "c-bram") {
          if (definition === "ensemble") return { id: "watch", name: "Harbor Watch" };
          if (definition === "character") return { id: "ensemble:watch", name: "Harbor Watch" };
          return { id: "c-bram", name: "Bram" };
        }
        if (plays === "watch" || plays === "Harbor Watch") {
          if (definition === "ensemble" || definition === undefined) return { id: "watch", name: "Harbor Watch" };
        }
        if (plays === "Lira" || plays === "c-lira") {
          return { id: "c-lira", name: "Lira", user: true };
        }
        return undefined;
      },
    },
    answers: byTag(
      (r) => {
        const sys = whose(r);
        if (sys.includes("Fixture ensemble:")) return "ensemble";
        if (sys.includes("Fixture understudy:")) return "understudy";
        if (sys.includes("Fixture character:")) return "character";
        return "chief";
      },
      {
        chief: [
          call("say", { to: "@understudy:Lira", text: "Seed Lira's understudy session.", wait: true }, "s-0"),
          call("say", { to: "@Bram", text: "Bare name to grouped character Bram.", wait: true }, "s-1"),
          call("say", { to: "@character:Bram", text: "Prefixed name to grouped character Bram.", wait: true }, "s-2"),
          call("say", { to: "@Lira", text: "Bare name to understudied character Lira.", wait: true }, "s-3"),
          words("<reply>All routed cleanly.</reply>"),
        ],
        understudy: [
          words("Understudy Lira seeded."),
          words("Understudy Lira received bare @Lira."),
        ],
        ensemble: [
          words("Ensemble Watch received bare @Bram."),
          words("Ensemble Watch received @character:Bram."),
        ],
      },
      asked,
    ),
  });

  const res = await s.turn(request("t1", { lead: "chief" }));
  expect(res.outcome).toMatchObject({ status: "released" });
  await s.trace.seen((r) => r.event.kind === "turn_settled" && r.event.turn === "t1");

  // Both `@Bram` and `@character:Bram` routed to `ensemble:watch`, and `@Lira` routed to `understudy:c-lira`.
  expect(asked.ensemble).toHaveLength(2);
  expect(asked.understudy).toHaveLength(2);
  // ZERO rogue `character:*` sessions were ever called or created!
  expect(asked.character).toBeUndefined();
  const keys = (await s.harness.sessions.standing(USER, CHAT)).map((v) => v.key).sort();
  expect(keys).toEqual(["ensemble:watch", "understudy:c-lira"]);
});
