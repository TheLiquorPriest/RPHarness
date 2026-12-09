// The session file is written in as few appends as the disk allows: the lines made while one append
// is under way go together in the next, in the order they were made, so a host's append (which may
// read the whole file) is paid once per batch and not once per entry.
import { afterEach, expect, test } from "bun:test";
import type { FilesPort, Scope } from "../../src/contract";
import { gate, request, type Stage, stage, USER, CHAT } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const S1: Scope = { user: USER, chat: CHAT, session: "s1" };
const FILE = "sessions/s1/s1.jsonl";
const TIDE = "chats/wren-hale/lighthouse/persistent-workspace/tide.md";

test("the lines a turn makes while an append is under way reach the file together in the next, whole and in order", async () => {
  const held = gate();
  let appends = 0;
  const filesPort = (inner: FilesPort): FilesPort => ({
    layers: (scope) => inner.layers(scope),
    readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
    places: (scope) => inner.places(scope),
    find: (scope, query) => inner.find(scope, query),
    read: (scope, path, range) => inner.read(scope, path, range),
    write: async (scope, path, change, by) => {
      if (path === FILE && change.op === "append") {
        appends += 1;
        // The first append (the file's first line and the turn's) waits until the lead's second call.
        if (appends === 1) await held.opened;
      }
      return inner.write(scope, path, change, by);
    },
  });
  // The appends to the session's `.jsonl` file are held: the session in memory and its file, as before build 2.
  const s = (open = await stage({
    durable: false,
    filesPort,
    files: { [TIDE]: "High water at nine.\n" },
    answers: [
      { pieces: [{ text: "<intent>Intent one.</intent>" }, { call: "file_read", args: { path: "persistent-workspace/tide.md" } }] },
      () => {
        held.open();
        return { pieces: [{ text: "<reply>Reply one.</reply>" }] };
      },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

  const read = await s.env.files.read(S1, FILE);
  if (read.status !== "read") throw new Error(`The session file is not there: ${read.status}`);
  const lines = read.text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { type: string; id: string; parent: string | null });
  expect(lines.map((line) => line.type)).toEqual(["session", "turn", "opening", "intent", "message", "call", "result", "message", "spent"]);
  // The lead's opening block and what the run spent are marks hung from the turn; the turn's own entries follow one another, the first from the turn.
  const entries = lines.filter((line) => line.type !== "opening" && line.type !== "spent");
  expect(lines.at(-1)!.parent).toBe(lines[1]!.id);
  expect(lines[2]!.parent).toBe(lines[1]!.id);
  for (const [i, line] of entries.entries()) if (i > 1) expect(line.parent).toBe(entries[i - 1]!.id);
  // The first append, then what the turn made while it waited, in one; the last message joins it or follows. Never one append per entry.
  expect(appends).toBeLessThanOrEqual(3);
});
