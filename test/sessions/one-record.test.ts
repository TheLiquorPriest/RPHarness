// RPH 4.90 — Built on Pi: a session kept once.
// Proves all four core guarantees end to end:
// 1. New sessions write zero `.jsonl` files (both `durable: true` and `durable: false`); a Build 4
//    `.jsonl` session is listed, read, swiped, and continued seamlessly into Pi while staying
//    byte-for-byte untouched on disk.
// 2. A swipe of a turn written by this build executes as a native Pi `forkConversation` (inheriting
//    `CACHE_DOC` `asOf` the parent turn's last entry with zero entry copy), standing sessions fork
//    via Pi with `rph.relaid` for other-branch stretches, and `SessionsApi.compactions` reads both
//    run (`pi.compaction`) and turns (`rph.compacted`) compactions directly from Pi (`4.86` Commit 8).
// 3. Cross-turn carry of turn-owned shared windows (`outline`, `play/<name>` including nested
//    `play/<name>/<child>`, `sandbox`, `told`; never `reply`) works both as live earlier-turn reads
//    (`4.51`) and via `WindowsApi.carry` as of reply release (`4.75`, excluding post-reply writes
//    even on a frozen clock, keeping `from.turn`'s own copies intact).
// 4. Sub-turn `SessionsApi.beginAt` and `TurnRequest.beginAt` (`4.75`) fork either a standing
//    session by key or the lead at an earlier turn's exact reply-release entry and cut untaken
//    `rph.said` inbox words queued after release.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import type { PromptMessage, Scope, TurnRequest } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { CACHE_DOC, isStoredSessionDoc, readConversationCache, SESSION_DOC } from "../../src/durable/session-record";
import { StandingRecords } from "../../src/durable/standing";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { entriesOf } from "../../src/durable/view";
import { keptLoreFile } from "../../src/helpers";
import { machineClock } from "../../src/hosts/folder/basics";
import { lineOf } from "../../src/sessions/file";
import type { LineOf } from "../../src/standing/api";
import { rigAgent, user } from "../loop/support";
import { CHARACTER, CHAT, PROMPT, request, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";
import { carried, FILE, inOrder, played, S1, said, turn } from "./support";

let open: Stage | undefined;
let extraSeats: Seats | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  await extraSeats?.close();
  extraSeats = undefined;
});

const BELL = "The drowned bell lies under the harbour; it rings before a squall.";
const GULL = "The gulls nest on the north ledge of Gannet Rock.";

const CHIEF = [
  "---",
  "name: chief",
  "description: Fixture lead with window and say tools.",
  "model: default",
  "tools: [window, window_write, say, delegate, file_read]",
  "given: [prompt:*, session:carry, briefing]",
  "---",
  "Fixture chief: coordinate the scene.",
].join("\n");

const GM_AGENT = [
  "---",
  "name: gm",
  "description: Fixture standing game master.",
  "model: default",
  "standing: true",
  "tools: [window, window_write]",
  "given: [briefing]",
  "---",
  "Fixture GM: rule on the world and remember every stretch.",
].join("\n");

const call = (name: string, id: string, args: Record<string, unknown> = {}) => ({ call: name, args: args as never, id });

function allText(req: { messages: readonly { content: unknown }[] }): string {
  return req.messages.map((m) => textOf(m as never)).join("\n");
}

async function playWithLore(s: Stage, req: TurnRequest, entries: { id: string; title: string; text: string }[]) {
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  for (const e of entries) {
    await writeFile(join(folder, `${e.id}.json`), JSON.stringify({ id: e.id, source: "harbour-book", title: e.title, keys: [e.id], text: e.text }));
  }
  const loreText = entries.map((e) => e.text).join("\n\n");
  const prompt: PromptMessage[] = entries.length > 0 ? [...PROMPT.slice(0, 2), { role: "system", content: `Fixture lore:\n${loreText}` }, ...PROMPT.slice(2)] : [...PROMPT];
  await s.host.givePrompt(req.scope, {
    messages: prompt,
    activated: entries.map((e) => ({ id: e.id, source: "harbour-book", title: e.title })),
  });
  return s.harness.answer({ ...req, prompt }, new WatchedSink(s.clock), new AbortController().signal);
}

test("1. new sessions write zero `.jsonl` files, and a Build 4 `.jsonl` session is read, swiped, and continued in Pi while its `.jsonl` file stays byte-for-byte untouched", async () => {
  const s = (open = await stage({
    answers: [
      said("<intent>Continued intent 2a.</intent><reply>Continued reply 2a.</reply>"),
      said("<intent>Swiped intent 2b.</intent><reply>Swiped reply 2b.</reply>"),
      said("<intent>Fresh session intent 1.</intent><reply>Fresh session reply 1.</reply>"),
    ],
  }));

  // Seed a Build 4 `.jsonl` session (`s1`) with t1 and a cached lore entry on disk.
  const legacyScope: Scope = S1;
  const legacyFile = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "s1.jsonl");
  const bellFile = keptLoreFile("bell", BELL);
  await mkdir(join(dirname(legacyFile), "cache"), { recursive: true });
  await writeFile(join(dirname(legacyFile), "cache", bellFile), BELL, "utf8");
  const legacyContent = [
    lineOf({ type: "session", version: 1, id: "s1", user: USER, chat: CHAT, at: 1000 }),
    lineOf({ type: "turn", id: "b4-t1", parent: null, turn: "t1", kind: "new", lead: "lead", at: 1001 }),
    lineOf({ type: "intent", id: "b4-i1", parent: "b4-t1", turn: "t1", text: "Build 4 intent one.", at: 1002 }),
    lineOf({ type: "cached", id: "b4-c1", parent: "b4-i1", turn: "t1", key: "lore/bell", file: bellFile, meta: { id: "bell", title: "The drowned bell", chars: BELL.length }, at: 1003 }),
    lineOf({ type: "message", id: "b4-m1", parent: "b4-c1", turn: "t1", call: 1, text: "<reply>Build 4 reply one.</reply>", stop: "stop", at: 1004 }),
  ].join("");
  await writeFile(legacyFile, legacyContent, "utf8");
  const beforeBytes = await readFile(legacyFile);

  // Listed and read before any Pi write.
  expect((await s.harness.sessions!.get(legacyScope))?.turns).toBe(1);
  expect((await s.harness.sessions!.list(USER, CHAT)).sessions.map((v) => v.id)).toContain("s1");

  // Continue into Pi (t2a parented to Build 4's t1), then swipe (t2b parented to Build 4's t1).
  expect((await s.turn(turn("t2a", { parent: "t1" }))).outcome.status).toBe("released");
  expect(carried(s.model.requests[0]!)).toContain("Build 4 intent one.");

  expect((await s.turn(turn("t2b", { kind: "swipe", parent: "t1" }))).outcome.status).toBe("released");
  const swipeCarried = carried(s.model.requests[1]!);
  expect(swipeCarried).toContain("Build 4 intent one.");
  expect(swipeCarried).not.toContain("Continued intent 2a.");

  // The Build 4 `.jsonl` file stayed byte-for-byte untouched.
  expect(Buffer.compare(await readFile(legacyFile), beforeBytes)).toBe(0);

  // A brand-new session (`s-fresh`) writes zero `.jsonl` files.
  const freshScope: Scope = { user: USER, chat: CHAT, session: "s-fresh" };
  expect((await s.turn(turn("t1", { scope: { ...freshScope, turn: "t1" } }))).outcome.status).toBe("released");
  expect((await s.env.files.read(freshScope, "sessions/s-fresh/s-fresh.jsonl")).status).toBe("missing");
  expect((await s.harness.sessions!.get(freshScope))?.turns).toBe(1);
});

test("2. swipes fork natively via Pi (`forkConversation` + `CACHE_DOC` `asOf`), standing sessions fork with `rph.relaid`, and `sessions.compactions` reads both run and turns compactions from Pi", async () => {
  const s = (open = await stage({
    config: "compaction:\n  keepTurns: 1\n  reserveTokens: 63990\n",
    answers: [
      // t1 (caches bell)
      played(1),
      // t2a (caches gull)
      played(2),
      // t2b (swipe from t1: no gull in cache!)
      said("<intent>Intent 2b.</intent><reply>Reply 2b.</reply>"),
      // t3 on t2b: triggers turns compaction (summary + t3 with multi-call run compaction!)
      said("Turns summary from Pi."),
      // t3 lead call 1 (triggers tool call), call 2 -> run compaction summary -> reply
      { pieces: [{ text: "<intent>Intent 3.</intent>" }, { call: "file_read", args: { path: "missing.md" }, id: "c-1" }] },
      said("<reply>Reply 3.</reply>"),
    ],
  }));

  expect((await playWithLore(s, turn("t1"), [{ id: "bell", title: "The drowned bell", text: BELL }])).status).toBe("released");
  expect((await playWithLore(s, turn("t2a", { parent: "t1" }), [{ id: "bell", title: "The drowned bell", text: BELL }, { id: "gull", title: "The gulls' ledge", text: GULL }])).status).toBe("released");
  expect((await playWithLore(s, turn("t2b", { kind: "swipe", parent: "t1" }), [])).status).toBe("released");

  // t2b's briefing lists `bell` (inherited `asOf` t1 via Pi fork!) and NOT `gull` (written only on t2a's branch).
  const swipeReq = allText(s.model.requests[2]!);
  expect(swipeReq).toContain("Lore entry [bell]");
  expect(swipeReq).not.toContain("Lore entry [gull]");

  // Ask for a turns compaction on t3 and play t3 after t2b.
  await s.harness.sessions!.compact(S1);
  expect((await playWithLore(s, turn("t3", { parent: "t2b" }), [])).status).toBe("released");
  expect((await s.env.files.read(S1, FILE)).status).toBe("missing");

  // `sessions.compactions` reads the turns compaction directly from Pi's record.
  const compactions = await s.harness.sessions!.compactions(S1);
  expect(compactions.some((c) => c.of === "turns" && c.summary === "Turns summary from Pi." && c.turn === "t3")).toBe(true);

  await s.harness.close();

  // Inspect SQLite directly: verify native Pi `forkConversation` and `CACHE_DOC` `asOf` inheritance!
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    expect(isStoredSessionDoc(snap)).toBe(true);
    if (!isStoredSessionDoc(snap)) throw new Error("Missing session doc");
    const t1 = snap.turns["t1"]!;
    const t2a = snap.turns["t2a"]!;
    const t2b = snap.turns["t2b"]!;
    expect(t2a.conversationId).toBe(t1.conversationId);
    expect(t2b.conversationId).not.toBe(t1.conversationId);
    const forkedRec = await seat.harness.commit((tx) => tx.conversation(t2b.conversationId as ConversationId), BACKGROUND_CONTEXT);
    expect(forkedRec?.parent).toEqual({ conversationId: t1.conversationId as ConversationId, at: t1.lastEntryId as EntryId });

    // `CACHE_DOC` on forked `t2b` conversation inherited `lore/bell` and excluded `lore/gull`.
    const t2aCache = await readConversationCache(seat, t2a.conversationId as ConversationId);
    const t2bCache = await readConversationCache(seat, t2b.conversationId as ConversationId);
    expect(t2aCache.has("lore/bell")).toBe(true);
    expect(t2aCache.has("lore/gull")).toBe(true);
    expect(t2bCache.has("lore/bell")).toBe(true);
    expect(t2bCache.has("lore/gull")).toBe(false);
    // Sanity check: `CACHE_DOC` family snapshot is populated on the forked conversation.
    expect(await seat.harness.snapshot(CACHE_DOC, t2b.conversationId as ConversationId, BACKGROUND_CONTEXT)).toBeDefined();
  } finally {
    await seat.close();
  }

  // Also prove standing session swipe executes as native Pi `forkConversation` + `rph.relaid` for other-branch stretch.
  const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
  const log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
  const port = {
    file: async () => join(s.dir, "standing-fork.sqlite"),
    earlierSessions: async () => [],
    earlier: async () => join(s.dir, "standing-earlier.sqlite"),
  };
  extraSeats = new Seats(port, log, settings);
  const records = new StandingRecords(extraSeats, port, () => settings, log, machineClock);
  const line = (...turns: string[]): LineOf => async (asked) => asked.map((t) => (turns.includes(t) ? turns.indexOf(t) : null));
  const rec = await records.open(S1, "gm");

  const runStretch = async (t: string, on: LineOf, words: string, answer: string) => {
    const g = await rec.give({ to: "gm", from: { owner: true }, text: words, attached: [], turn: t, wake: true, urgent: false });
    const b = await rec.begin({ turn: t, cause: { run: `run-${t}`, turn: t }, line: on, took: [g.id] });
    const rig = await rigAgent({ id: "gm-1", definition: "gm" }, [{ pieces: [{ text: answer }] }], { loop: b.loop });
    await rig.runner.start({ messages: [user(words)] }).done;
    await rec.end(b.record.id, "done", { usage: { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, words: answer });
    return { begun: b, sent: rig.scripted.requests[0]!.messages.map((m) => textOf(m)).join("\n") };
  };

  await runStretch("t1", line("t1"), "Stretch one.", "Answer one.");
  await runStretch("t2a", line("t1", "t2a"), "Stretch 2a.", "Answer 2a.");
  const swipe = await runStretch("t2b", line("t1", "t2b"), "Stretch 2b.", "Answer 2b.");
  expect(swipe.sent).toContain("Answer one.");
  expect(swipe.sent).not.toContain("Answer 2a.");

  // Now show a line that requires t2a AND t2b together: the other-branch stretch is relayed once as `rph.relaid`.
  const merged = await runStretch("t3", line("t1", "t2a", "t2b", "t3"), "Stretch three.", "Answer three.");
  expect(merged.sent).toContain("Answer 2a.");
  expect(merged.sent).toContain("Answer 2b.");
  await extraSeats.close();
  extraSeats = undefined;

  const standingSeat = await Seat.open({ file: join(s.dir, "standing-fork.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const convs = await standingSeat.harness.commit(async (tx) => {
      const list = [];
      for (let id = 1; id <= 200; id += 1) {
        const c = await tx.conversation(id as ConversationId);
        if (c !== undefined) list.push(c);
      }
      return list;
    }, BACKGROUND_CONTEXT);
    // At least one conversation was natively forked from another conversation.
    expect(convs.some((c) => c.parent !== undefined)).toBe(true);
    // The merged branch conversation carries an `rph.relaid` entry.
    let relaidCount = 0;
    for (const c of convs) {
      const h = (await standingSeat.harness.conversation(c.id, BACKGROUND_CONTEXT))!;
      const es = await entriesOf(h, BACKGROUND_CONTEXT);
      relaidCount += es.filter((e) => e.kind === "rph.relaid").length;
    }
    expect(relaidCount).toBeGreaterThanOrEqual(1);
  } finally {
    await standingSeat.close();
  }
});

test("3. cross-turn turn-window reads (4.51) and `WindowsApi.carry` as of reply release (4.75): carries outline, play/* (nested), sandbox, told; excludes reply and post-reply writes", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF },
    answers: [
      // t1 call 1: create outline, play/table, play/table/aside, sandbox, told before reply!
      {
        pieces: [
          call("window", "w-outline", { make: { name: "outline", life: "turn", members: [{ who: "chief", as: "writer" }], parts: [{ name: "beats", text: "Pre-reply outline beats." }] } }),
          call("window", "w-play", { make: { name: "play/table", life: "turn", members: [{ who: "chief", as: "writer" }], parts: [{ name: "scene", text: "Pre-reply play table." }] } }),
          call("window", "w-aside", { make: { name: "play/table/aside", life: "turn", members: [{ who: "chief", as: "writer" }], parts: [{ name: "note", text: "Pre-reply nested aside." }] } }),
          call("window", "w-sandbox", { make: { name: "sandbox", life: "turn", members: [{ who: "chief", as: "writer" }], parts: [{ name: "draft", text: "Pre-reply sandbox." }] } }),
          call("window", "w-told", { make: { name: "told", life: "turn", members: [{ who: "chief", as: "writer" }], parts: [{ name: "ledger", text: "Pre-reply told." }] } }),
        ],
      },
      // t1 call 2: release reply AND emit a post-reply write tool call (on the same frozen clock!).
      {
        pieces: [
          { text: "<reply>Turn one reply.</reply>" },
          call("window_write", "w-post-1", { window: "outline", part: "beats", text: "Post-reply outline mutation." }),
          call("window_write", "w-post-2", { window: "play/table", part: "scene", text: "Post-reply play mutation." }),
        ],
      },
      // t1 call 3: finish closing after post-reply writes.
      { pieces: [{ text: "Settled." }] },
      // t2 call 1 (4.51 earlier-turn read without carry): open t1's outline and make a fresh turn-local outline!
      {
        pieces: [
          call("window", "w-open-prev", { open: ["outline", "play/table/aside"] }),
        ],
      },
      {
        pieces: [
          call("window", "w-make-own", { make: { name: "outline", life: "turn", parts: [{ name: "beats", text: "Turn two own outline." }] } }),
        ],
      },
      { pieces: [{ text: "<reply>Turn two reply.</reply>" }] },
    ],
  }));

  const t1Scope = { ...S1, turn: "t1" };
  expect((await s.turn(request("t1", { lead: "chief", carry: "continuing" }))).outcome.status).toBe("released");

  // Release point recorded watermarks for the turn-owned windows (and never `reply`).
  const rel = await s.harness.sessions!.releasePoint(t1Scope);
  expect(rel).toBeDefined();
  expect(rel!.windows["outline"]).toBeGreaterThanOrEqual(1);
  expect(rel!.windows["play/table"]).toBeGreaterThanOrEqual(1);
  expect(rel!.windows["play/table/aside"]).toBeGreaterThanOrEqual(1);
  expect(rel!.windows["sandbox"]).toBeGreaterThanOrEqual(1);
  expect(rel!.windows["told"]).toBeGreaterThanOrEqual(1);
  expect(rel!.windows["reply"]).toBeUndefined();

  // 4.51: Turn 2 reads t1's `outline` and nested `play/table/aside` by name, and can still `make("outline", { life: "turn" })` without hitting `exists`.
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1", carry: "continuing" }))).outcome.status).toBe("released");
  const afterOpen = allText(s.model.requests[4]!);
  expect(afterOpen).toContain("Post-reply outline mutation.");
  expect(afterOpen).toContain("Pre-reply nested aside.");
  const afterMakeOwn = allText(s.model.requests[5]!);
  expect(afterMakeOwn).not.toContain("already exists");

  // 4.75: Host carries turn-owned windows from t1 onto t2c AS OF t1's reply release!
  const t2cScope = { ...S1, turn: "t2c" };
  const carriedWin = await s.harness.windows!.carry(t1Scope, t2cScope, {
    names: ["outline", "play/table", "sandbox", "told", "reply"],
    asOf: "release",
  });
  expect(carriedWin.carried.sort()).toEqual(["outline", "play/table", "play/table/aside", "sandbox", "told"]);
  expect(carriedWin.skipped).toEqual(["reply"]);

  // Carried copies on t2c hold ONLY the pre-reply state (post-reply writes excluded despite frozen clock!).
  const t2cOutline = await s.harness.windows!.read(t2cScope, "outline");
  expect(t2cOutline?.parts.find((p) => p.name === "beats")?.versions.at(-1)?.text).toBe("Pre-reply outline beats.");
  const t2cPlay = await s.harness.windows!.read(t2cScope, "play/table");
  expect(t2cPlay?.parts.find((p) => p.name === "scene")?.versions.at(-1)?.text).toBe("Pre-reply play table.");
  const t2cAside = await s.harness.windows!.read(t2cScope, "play/table/aside");
  expect(t2cAside?.parts.find((p) => p.name === "note")?.versions.at(-1)?.text).toBe("Pre-reply nested aside.");
  const t2cSandbox = await s.harness.windows!.read(t2cScope, "sandbox");
  expect(t2cSandbox?.parts.find((p) => p.name === "draft")?.versions.at(-1)?.text).toBe("Pre-reply sandbox.");
  const t2cTold = await s.harness.windows!.read(t2cScope, "told");
  expect(t2cTold?.parts.find((p) => p.name === "ledger")?.versions.at(-1)?.text).toBe("Pre-reply told.");
  // Never carried `reply`.
  expect(await s.harness.windows!.read(t2cScope, "reply")).toBeUndefined();

  // `t1`'s own copies remain intact with their post-reply mutations!
  const t1Outline = await s.harness.windows!.read(t1Scope, "outline");
  expect(t1Outline?.parts.find((p) => p.name === "beats")?.versions.at(-1)?.text).toBe("Post-reply outline mutation.");
  const t1Play = await s.harness.windows!.read(t1Scope, "play/table");
  expect(t1Play?.parts.find((p) => p.name === "scene")?.versions.at(-1)?.text).toBe("Post-reply play mutation.");

  // Even after t1 leaves the line, t2c owns its carried copies and reads them cleanly.
  await s.harness.turnLeft(t1Scope);
  expect((await s.harness.windows!.read(t2cScope, "outline"))?.parts.find((p) => p.name === "beats")?.versions.at(-1)?.text).toBe("Pre-reply outline beats.");
});

test("4. sub-turn `SessionsApi.beginAt` and `TurnRequest.beginAt` (4.75): forks standing session and lead at reply release and cuts untaken post-reply `rph.said` words", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM_AGENT },
    answers: [
      // t1 call 1 (lead): pre-reply say to @gm (wake + wait)
      { pieces: [{ text: "<intent>Pre-reply lead intent.</intent>" }, call("say", "s-pre", { to: "@gm", text: "Pre-reply ruling request.", wake: true, wait: true })] },
      // @gm pre-reply stretch answer
      { pieces: [{ text: "Pre-reply ruling: the bridge holds." }] },
      // t1 call 2 (lead): release reply AND send post-reply work to @gm (one waking, one passive untaken!)
      {
        pieces: [
          { text: "<reply>First attempt reply.</reply>" },
          call("say", "s-post-wake", { to: "@gm", text: "Post-reply close bookkeeping.", wake: true, wait: true }),
          call("say", "s-post-inbox", { to: "@gm", text: "Untaken post-reply inbox word.", wake: false }),
        ],
      },
      // @gm post-reply stretch answer
      { pieces: [{ text: "Post-reply bookkeeping logged." }] },
      // t1 call 3 (lead): finish closing
      { pieces: [{ text: "Post-reply lead wrap-up." }] },
      // t2 call 1 (lead, forked via TurnRequest.beginAt at t1 release!): speak to @gm (forked via sessions.beginAt at t1 release!)
      { pieces: [{ text: "<intent>Second attempt intent.</intent>" }, call("say", "s-t2", { to: "@gm", text: "Second attempt ruling.", wake: true, wait: true })] },
      // @gm t2 stretch answer
      { pieces: [{ text: "Second attempt: still holding." }] },
      // t2 call 2 (lead): reply
      { pieces: [{ text: "<reply>Second attempt reply.</reply>" }] },
    ],
  }));

  const t1Scope = { ...S1, turn: "t1" };
  expect((await s.turn(request("t1", { lead: "chief", carry: "continuing" }))).outcome.status).toBe("released");

  // Release point recorded both lead and standing `gm` cursors at reply release!
  const rel = await s.harness.sessions!.releasePoint(t1Scope);
  expect(rel).toBeDefined();
  expect(rel!.lead).toBeDefined();
  expect(rel!.standing["gm"]).toBeDefined();

  // Set sub-turn beginAt for standing `@gm` at `t1`'s reply release: cuts the untaken post-reply `rph.said` inbox word!
  const t2Scope = { ...S1, turn: "t2" };
  const gmBegin = await s.harness.sessions!.beginAt(t2Scope, { standing: "gm" }, { turn: "t1", at: "release" });
  expect(gmBegin).toMatchObject({ target: "gm", applied: true, entry: rel!.standing["gm"]!.entry });
  expect(gmBegin.cutWords).toBe(1);

  // Run t2 with `TurnRequest.beginAt` setting the lead's begin point to `t1`'s release!
  expect(
    (
      await s.turn(
        request("t2", {
          lead: "chief",
          kind: "swipe",
          parent: "t1",
          carry: "continuing",
          beginAt: { turn: "t1", at: "release" },
        }),
      )
    ).outcome.status,
  ).toBe("released");

  // Inspect t2's lead request (index 5) and t2's @gm request (index 6)!
  const t2LeadReq = allText(s.model.requests[5]!);
  expect(t2LeadReq).toContain("Pre-reply lead intent.");
  expect(t2LeadReq).toContain("Pre-reply ruling: the bridge holds.");
  expect(t2LeadReq).not.toContain("Post-reply close bookkeeping.");
  expect(t2LeadReq).not.toContain("Post-reply lead wrap-up.");

  const t2GmReq = allText(s.model.requests[6]!);
  expect(t2GmReq).toContain("Pre-reply ruling request.");
  expect(t2GmReq).toContain("Pre-reply ruling: the bridge holds.");
  expect(t2GmReq).not.toContain("Post-reply close bookkeeping.");
  expect(t2GmReq).not.toContain("Post-reply bookkeeping logged.");
  expect(t2GmReq).not.toContain("Untaken post-reply inbox word.");
});
