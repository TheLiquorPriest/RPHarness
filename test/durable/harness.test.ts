// A whole turn on a host that gives each root session a database (build 2): the harness holds the
// session's seat for the turn, its lead runs on the session's conversation, a sub-agent it delegates
// to on a conversation of its own that the call owns (and a message continues it there), the
// database is in the session's own folder, and the harness's close closes it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationRecord } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { CHARACTER, CHAT, request, type Stage, stage } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, agent_message]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [ask_author]\n---\nFixture GM: rule on what you are asked.\n";

test("a turn on a host with a place for each root session's database runs its lead and its sub-agent there, in the session's own folder", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump to the far ledge." }, id: "d-1" }] },
      { pieces: [{ text: "Measuring." }, { call: "ask_author", args: { question: "How wide is the gap?", searched: "the scene notes" }, id: "a-1" }] },
      { pieces: [{ call: "agent_message", args: { agent: "gm-1", message: "Twenty feet." }, id: "m-1" }] },
      { pieces: [{ text: "At twenty feet the jump fails." }] },
      { pieces: [{ text: "<reply>She falls short of the far ledge.</reply>" }] },
    ],
  }));

  const { outcome, sink } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  expect(sink.text).toBe("She falls short of the far ledge.");
  expect(s.harness.kept().find((row) => row.name === "Session databases open")?.count).toBe(1);
  const file = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite");
  await s.harness.close();
  await access(file);

  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const conversations: readonly ConversationRecord[] = await seat.harness.commit(async (tx) => (await tx.scanConversations({}, 100)).items, BACKGROUND_CONTEXT);
    const scene = await seat.conversation("s1", BACKGROUND_CONTEXT);
    const owned = conversations.filter((record) => record.owner?.conversationId === scene);
    expect(owned.length).toBe(1);
    // The sub-agent's work, its continuation by the message among it, is in its own conversation.
    const entries = await (await seat.harness.conversation(owned[0]!.id, BACKGROUND_CONTEXT))!.entries({ order: "ascending" }, 100, undefined, BACKGROUND_CONTEXT);
    const answers = entries.items.filter((entry) => entry.kind === "pi.assistant").map((entry) => JSON.stringify(entry.model));
    expect(answers.some((text) => text.includes("At twenty feet the jump fails."))).toBe(true);
    expect(await seat.live(BACKGROUND_CONTEXT)).toEqual([]);
  } finally {
    await seat.close();
  }
});
