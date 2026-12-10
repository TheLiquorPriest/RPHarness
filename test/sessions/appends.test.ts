// A session is kept once on Pi Durable (4.90): a multi-call turn writes zero `.jsonl` files and
// lands its entries in order on its Pi conversation, with its opening block and turn index in
// `rph.session`.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { FilesPort, Scope } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { entriesOf } from "../../src/durable/view";
import { CHARACTER, CHAT, request, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const S1: Scope = { user: USER, chat: CHAT, session: "s1" };
const FILE = "sessions/s1/s1.jsonl";
const TIDE = "chats/wren-hale/lighthouse/persistent-workspace/tide.md";

test("a multi-call turn writes zero `.jsonl` files and lands its entries whole and in order in Pi's record", async () => {
  let jsonlWrites = 0;
  const filesPort = (inner: FilesPort): FilesPort => ({
    layers: (scope) => inner.layers(scope),
    readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
    places: (scope) => inner.places(scope),
    find: (scope, query) => inner.find(scope, query),
    read: (scope, path, range) => inner.read(scope, path, range),
    write: async (scope, path, change, by) => {
      if (path === FILE) jsonlWrites += 1;
      return inner.write(scope, path, change, by);
    },
  });
  const s = (open = await stage({
    filesPort,
    files: { [TIDE]: "High water at nine.\n" },
    answers: [
      { pieces: [{ text: "<intent>Intent one.</intent>" }, { call: "file_read", args: { path: "persistent-workspace/tide.md" } }] },
      { pieces: [{ text: "<reply>Reply one.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(jsonlWrites).toBe(0);
  expect((await s.env.files.read(S1, FILE)).status).toBe("missing");

  await s.harness.close();
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    expect(isStoredSessionDoc(snap)).toBe(true);
    if (!isStoredSessionDoc(snap)) throw new Error("Missing session doc");
    expect(snap.openings["lead"]).toBeDefined();
    const t1 = snap.turns["t1"]!;
    const handle = (await seat.harness.conversation(t1.conversationId as ConversationId, BACKGROUND_CONTEXT))!;
    const entries = await entriesOf(handle, BACKGROUND_CONTEXT);
    const recordKinds = new Set(["rph.turn", "rph.intent", "pi.assistant", "pi.tool-result", "rph.spent"]);
    const t1Entries = entries.filter((e) => (e.id as number) >= t1.firstEntryId && (e.id as number) <= t1.lastEntryId && recordKinds.has(e.kind));
    expect(t1Entries.map((e) => e.kind)).toEqual(["rph.turn", "rph.intent", "pi.assistant", "pi.tool-result", "pi.assistant", "rph.spent"]);
  } finally {
    await seat.close();
  }
});
