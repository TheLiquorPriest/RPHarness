// A continue (§10.10: the same turn, extended), as a host sends one: the continued turn's own id,
// the kind `continue`, and that turn's own parent. Its work goes on from where that turn stands in
// the session file, so what the turn already did stays carried, by the continue and by every turn
// after it, and a closing the turn made still holds.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Scope, TurnRequest } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { entriesOf } from "../../src/durable/view";
import { CHARACTER, CHAT, PROMPT, type RecordedRequest, request, type Stage, stage, textOf, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const S1: Scope = { user: USER, chat: CHAT, session: "s1" };
const LAST_PROMPT = String(PROMPT.at(-1)!.content);

/** What a request carried from the session: the message between the assembled prompt and the briefing. */
function carried(req: RecordedRequest): string {
  const texts = req.messages.map((message) => textOf(message));
  const between = texts.slice(texts.lastIndexOf(LAST_PROMPT) + 1, -1);
  expect(between.length).toBe(1);
  return between[0]!;
}

/** Whether every part is in the text, in the order given. */
function inOrder(text: string, parts: readonly string[]): boolean {
  const at = parts.map((part) => text.indexOf(part));
  return at.every((place) => place >= 0) && at.every((place, i) => i === 0 || place > at[i - 1]!);
}

const said = (text: string) => ({ pieces: [{ text }] });

function turn(id: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return request(id, { lead: "lead", carry: "continuing", ...extra });
}

test("a continue goes on from the turn it continues: that turn's work stays carried by the continue and by the turn after it, and the closing it made still holds", async () => {
  const s = (open = await stage({
    answers: [
      said("<intent>Intent one.</intent><reply>Reply one.</reply>"),
      said("<intent>Intent two.</intent><reply>Reply two.</reply>"),
      said("<intent>Intent three.</intent><reply>Reply three.</reply>"),
      said("<intent>Intent three, continued.</intent><reply>More of reply three.</reply>"),
      said("<intent>Intent four.</intent><reply>Reply four.</reply>"),
    ],
  }));
  const sessions = s.harness.sessions!;
  for (const req of [turn("t1"), turn("t2", { parent: "t1" }), turn("t3", { parent: "t2" })]) expect((await s.turn(req)).outcome.status).toBe("released");
  expect(await sessions.close({ ...S1, turn: "t3" })).toMatchObject({ state: "closed", closedBy: "t3" });

  // The continue, as a host sends it.
  expect((await s.turn(turn("t3", { kind: "continue", parent: "t2" }))).outcome.status).toBe("released");
  expect(await sessions.get(S1)).toMatchObject({ state: "closed", closedBy: "t3", turns: 3 });
  expect((await s.turn(turn("t4", { parent: "t3" }))).outcome.status).toBe("released");

  const [, , , continued, fourth] = s.model.requests;
  // The continue is given what its turn already did, after the turns before it.
  expect(inOrder(carried(continued!), ["Intent one.", "Intent two.", "Intent three."])).toBe(true);
  // The turn after it carries the continued turn whole: what it did first, then what the continue added.
  expect(inOrder(carried(fourth!), ["Intent one.", "Intent two.", "Intent three.", "Intent three, continued."])).toBe(true);

  // No `.jsonl` file is written; one turn record for `t3` spans both its initial work and the continue on the same Pi conversation.
  expect((await s.env.files.read(S1, "sessions/s1/s1.jsonl")).status).toBe("missing");
  await s.harness.close();
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    expect(isStoredSessionDoc(snap)).toBe(true);
    if (!isStoredSessionDoc(snap)) throw new Error("Missing session doc");
    expect(snap.turnOrder).toEqual(["t1", "t2", "t3", "t4"]);
    const t3 = snap.turns["t3"]!;
    const handle = (await seat.harness.conversation(t3.conversationId as ConversationId, BACKGROUND_CONTEXT))!;
    const all = await entriesOf(handle, BACKGROUND_CONTEXT);
    const t3Turns = all.filter((e) => e.kind === "rph.turn" && typeof e.data === "object" && e.data !== null && (e.data as { turn?: string }).turn === "t3");
    expect(t3Turns).toHaveLength(1);
    expect(t3.lastEntryId).toBeGreaterThan(t3.firstEntryId);
  } finally {
    await seat.close();
  }
});

test("a continue that compacts carries the summary, the turns kept, and what its turn did already; the turn after it carries the summary and the continued turn whole", async () => {
  const s = (open = await stage({
    config: "compaction:\n  keepTurns: 1\n",
    answers: [
      said("<intent>Intent one.</intent><reply>Reply one.</reply>"),
      said("<intent>Intent two.</intent><reply>Reply two.</reply>"),
      said("<intent>Intent three.</intent><reply>Reply three.</reply>"),
      said("Fixture summary: the bell was rung."),
      said("<intent>Intent three, continued.</intent><reply>More of reply three.</reply>"),
      said("<intent>Intent four.</intent><reply>Reply four.</reply>"),
    ],
  }));
  for (const req of [turn("t1"), turn("t2", { parent: "t1" }), turn("t3", { parent: "t2" })]) expect((await s.turn(req)).outcome.status).toBe("released");
  await s.harness.sessions!.compact(S1);
  expect((await s.turn(turn("t3", { kind: "continue", parent: "t2" }))).outcome.status).toBe("released");
  expect((await s.turn(turn("t4", { parent: "t3" }))).outcome.status).toBe("released");

  const [, , , summary, continued, fourth] = s.model.requests;
  const sent = summary!.messages.map((message) => textOf(message)).join("\n");
  expect(sent).toContain("Intent one.");
  expect(sent).not.toContain("Intent three.");
  expect(inOrder(carried(continued!), ["Fixture summary: the bell was rung.", "Intent two.", "Intent three."])).toBe(true);
  expect(inOrder(carried(fourth!), ["Fixture summary: the bell was rung.", "Intent two.", "Intent three.", "Intent three, continued."])).toBe(true);
  for (const req of [continued!, fourth!]) expect(carried(req)).not.toContain("Intent one.");
});
