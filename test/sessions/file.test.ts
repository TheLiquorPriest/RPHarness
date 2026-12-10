// The session record (§11 & 4.90): turns live on Pi conversations and the `rph.session` document
// in the chat's SQLite database with zero `.jsonl` file written. Each turn's entries follow one
// another in order, a swipe forks via Pi's `forkConversation` at the parent turn's last entry, a
// turn that left is marked in the turns index and kept, and never a word of thinking is persisted.
// A harness started again finds the session in its chat database as it stood.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { entriesOf } from "../../src/durable/view";
import { createHarness } from "../../src/index";
import { scriptedModel } from "../../src/testing/rig";
import { CHARACTER, CHAT, PROMPT, request, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const TIDE = "chats/wren-hale/lighthouse/persistent-workspace/tide.md";

test("each turn's entries follow in order on Pi; a swipe forks at the parent turn's last entry; a turn that left is marked and kept; no thinking or `.jsonl` file is written", async () => {
  const s = (open = await stage({
    files: { [TIDE]: "High water at nine.\n" },
    answers: [
      { pieces: [{ thinking: "FIXTURE-THINKING-ONE" }, { text: "<intent>Check the tide.</intent>" }, { call: "file_read", args: { path: "persistent-workspace/tide.md" } }] },
      { pieces: [{ text: "<reply>The tide is high.</reply>" }] },
      { pieces: [{ thinking: "FIXTURE-THINKING-TWO" }, { text: "<intent>Answer the keeper.</intent><reply>The keeper nods.</reply>" }] },
      { pieces: [{ text: "<intent>A first try.</intent><reply>A gull cries.</reply>" }] },
      { pieces: [{ text: "<intent>A second try.</intent><reply>A bell rings.</reply>" }] },
    ],
  }));
  for (const req of [request("t1", { lead: "lead" }), request("t2", { lead: "lead", parent: "t1" }), request("t3", { lead: "lead", parent: "t2" }), request("t3b", { lead: "lead", kind: "swipe", parent: "t2" })]) {
    expect((await s.turn(req)).outcome.status).toBe("released");
  }
  // Zero `.jsonl` session file written.
  expect((await s.env.files.read({ user: USER, chat: CHAT, session: "s1" }, "sessions/s1/s1.jsonl")).status).toBe("missing");

  // The host takes the swipe off the path: marked in `SESSION_DOC.left`, kept in the turns index.
  await s.harness.turnLeft({ user: USER, chat: CHAT, session: "s1", turn: "t3b" });
  const carried = await s.harness.sessions!.carried({ user: USER, chat: CHAT, session: "s1" }, "continuing");
  expect(carried).toContain("Check the tide.");
  expect(carried).toContain("Answer the keeper.");
  expect(carried).not.toContain("FIXTURE-THINKING");
  await s.harness.close();

  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    expect(isStoredSessionDoc(snap)).toBe(true);
    if (!isStoredSessionDoc(snap)) throw new Error("Missing session doc");
    expect(snap.header).toMatchObject({ type: "session", version: 1, id: "s1", user: USER, chat: CHAT });
    expect(snap.turnOrder).toEqual(["t1", "t2", "t3", "t3b"]);

    const t1 = snap.turns["t1"]!;
    const t2 = snap.turns["t2"]!;
    const t3 = snap.turns["t3"]!;
    const t3b = snap.turns["t3b"]!;
    // t1 -> t2 -> t3 continue on the same Pi conversation; swipe t3b forks at t2's last entry!
    expect(t2.conversationId).toBe(t1.conversationId);
    expect(t3.conversationId).toBe(t2.conversationId);
    expect(t3b.conversationId).not.toBe(t2.conversationId);
    expect(t3b).toMatchObject({ kind: "swipe", parentTurn: "t2" });

    const forkedRec = await seat.harness.commit((tx) => tx.conversation(t3b.conversationId as ConversationId), BACKGROUND_CONTEXT);
    expect(forkedRec?.parent).toEqual({ conversationId: t2.conversationId as ConversationId, at: t2.lastEntryId as EntryId });

    // Inspect t1's record entries in order on its conversation: turn -> intent -> assistant (call) -> tool-result -> assistant (reply) -> spent.
    const mainHandle = (await seat.harness.conversation(t1.conversationId as ConversationId, BACKGROUND_CONTEXT))!;
    const mainEntries = await entriesOf(mainHandle, BACKGROUND_CONTEXT);
    const recordKinds = new Set(["rph.turn", "rph.intent", "pi.assistant", "pi.tool-result", "rph.spent"]);
    const t1Entries = mainEntries.filter((e) => (e.id as number) >= t1.firstEntryId && (e.id as number) <= t1.lastEntryId && recordKinds.has(e.kind));
    expect(t1Entries.map((e) => e.kind)).toEqual(["rph.turn", "rph.intent", "pi.assistant", "pi.tool-result", "pi.assistant", "rph.spent"]);
    expect(t1Entries[1]!.data).toMatchObject({ text: "Check the tide." });
    expect(JSON.stringify(t1Entries[3]!.model)).toContain("High water at nine.");
    expect(JSON.stringify(t1Entries[4]!.model)).toContain("The tide is high.");
    expect(snap.left["t3b"]).toBeDefined();
  } finally {
    await seat.close();
  }
});

test("a harness started again reads the session file, and its next turn carries what the earlier harness's turns did", async () => {
  const s = (open = await stage({ answers: [{ pieces: [{ text: "<intent>Intent one.</intent><reply>Reply one.</reply>" }] }, { pieces: [{ text: "<intent>Intent two.</intent><reply>Reply two.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "lead", carry: "continuing" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead", carry: "continuing", parent: "t1" }))).outcome.status).toBe("released");

  const model = scriptedModel([{ pieces: [{ text: "<reply>Reply three.</reply>" }] }], { clock: s.clock });
  let next = 0;
  const again = createHarness(s.env, { models: { agentModel: async () => model.agentModel() }, ids: () => `again-${(next += 1)}` });
  try {
    const req = request("t3", { lead: "lead", carry: "continuing", parent: "t2" });
    await s.host.givePrompt(req.scope, { messages: req.prompt });
    expect((await again.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
    const texts = model.requests[0]!.messages.map((message) => textOf(message));
    const carried = texts[texts.lastIndexOf(String(PROMPT.at(-1)!.content)) + 1]!;
    expect(carried.indexOf("Intent one.")).toBeGreaterThanOrEqual(0);
    expect(carried.indexOf("Intent two.")).toBeGreaterThan(carried.indexOf("Intent one."));
  } finally {
    await again.close();
  }
});
