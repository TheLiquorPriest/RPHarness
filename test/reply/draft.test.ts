// The turn's reply draft (RPH 1.2.1.3.05): its parts in the order each was first asked for, a part
// written again in its place, a part mended by a passage (once, everywhere, not found, found more than
// once) or whole, what the writer has not seen yet kept until it is shown it, the parts sent as one
// text, and every change written through to the turn's folder and read back from it, with what the
// draft keeps of each part beside its text (`cache/draft.json`: its edits and the thing of the lead's
// window that holds it). Every text is invented.
import { expect, test } from "bun:test";
import type { AgentRef, FilesPort, FileQuery, Log } from "../../src/contract";
import { isPartName, readDraft, ReplyDraft } from "../../src/reply/draft";

const SCOPE = { user: "fixture-user", chat: "fixture-chat", session: "s1", turn: "t1" };
const TURN = "sessions/s1/turns/t1/";
const WRITER: AgentRef = { id: "scribe-1", definition: "scribe" };
const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as Log;

/** A folder in memory, as much of the files port as the draft uses. */
function folder(): { files: Pick<FilesPort, "write" | "find" | "read">; held: Map<string, string>; settled(): Promise<void>; track(write: Promise<unknown>): void } {
  const held = new Map<string, string>();
  const writes: Promise<unknown>[] = [];
  const files = {
    write: async (_scope: unknown, path: string, op: { op: string; text?: string }) => {
      held.set(path, op.text ?? "");
      return { status: "written", path, kind: "generated", op: "write", bytes: (op.text ?? "").length, hash: null, before: null };
    },
    find: async (_scope: unknown, query: FileQuery) => ({ status: "found", hits: [...held.keys()].filter((path) => path.startsWith(query.path ?? "")).map((path) => ({ path })) }),
    read: async (_scope: unknown, path: string) => (held.has(path) ? { status: "read", path, text: held.get(path) } : { status: "missing", path }),
  } as unknown as Pick<FilesPort, "write" | "find" | "read">;
  return { files, held, settled: async () => void (await Promise.all(writes)), track: (write) => void writes.push(write) };
}

test("parts keep the order they were first asked for; one written again keeps its place; the parts go out as one text with what stands between them", async () => {
  const f = folder();
  const draft = new ReplyDraft({ files: f.files, scope: SCOPE, turn: TURN, log: QUIET, track: f.track });
  expect(draft.write("arrival", "Wren reaches the quay.\n", WRITER)).toMatchObject({ again: false, part: { order: 1 } });
  expect(draft.write("turn", "\nThe boat is gone.", WRITER)).toMatchObject({ again: false, part: { order: 2 } });
  expect(draft.write("arrival", "Wren reaches the quay at dusk.", WRITER)).toMatchObject({ again: true, part: { order: 1 } });
  expect(draft.parts().map((part) => [part.order, part.name])).toEqual([
    [1, "arrival"],
    [2, "turn"],
  ]);
  expect(draft.joined("\n\n")).toBe("Wren reaches the quay at dusk.\n\nThe boat is gone.");
  expect(draft.joined("\n")).toBe("Wren reaches the quay at dusk.\nThe boat is gone.");
  await f.settled();
  const { [`${TURN}cache/draft.json`]: state, ...texts } = Object.fromEntries(f.held);
  expect(texts).toEqual({ [`${TURN}output/draft/01-arrival.md`]: "Wren reaches the quay at dusk.", [`${TURN}output/draft/02-turn.md`]: "\nThe boat is gone." });
  // Beside the text, each part by its name, with its edits: none yet.
  expect(JSON.parse(state!)).toEqual({ parts: { arrival: { edits: 0 }, turn: { edits: 0 } } });
  expect(draft.file(draft.part("turn")!)).toBe(`${TURN}output/draft/02-turn.md`);
});

test("a part is mended by a passage once, everywhere with all, or whole; a passage not there or there twice changes nothing; what was changed waits for the writer until it is shown it", () => {
  const f = folder();
  const draft = new ReplyDraft({ files: f.files, scope: SCOPE, turn: TURN, log: QUIET, track: f.track });
  draft.write("arrival", "The quay is wet.\nThe quay is empty.", WRITER);
  expect(draft.edit("arrival", { old: "quay", new: "pier", all: false })).toEqual({ ok: false, why: "ambiguous", times: 2 });
  expect(draft.edit("arrival", { old: "boat", new: "skiff", all: false })).toEqual({ ok: false, why: "unmatched" });
  expect(draft.edit("absent", { text: "Nothing." })).toEqual({ ok: false, why: "no_part" });
  expect(draft.edit("arrival", { old: "empty", new: "bare", all: false })).toMatchObject({ ok: true, times: 1, at: "The quay is bare." });
  expect(draft.edit("arrival", { old: "quay", new: "pier", all: true })).toMatchObject({ ok: true, times: 2, at: "The pier is wet." });
  expect(draft.part("arrival")).toMatchObject({ text: "The pier is wet.\nThe pier is bare.", edits: 2 });
  expect(draft.seen()).toEqual([
    {
      part: "arrival",
      edits: [
        { old: "empty", new: "bare", all: false },
        { old: "quay", new: "pier", all: true },
      ],
    },
  ]);
  expect(draft.seen()).toEqual([]);
  expect(draft.edit("arrival", { text: "The pier is gone." })).toMatchObject({ ok: true, part: { text: "The pier is gone.", edits: 3 } });
  // Written again by the writer, the part has nothing left for it to be shown.
  draft.write("arrival", "The pier stands.", WRITER);
  expect(draft.seen()).toEqual([]);
});

test("a turn gone on with reads its parts back from the folder in their order, with their edits and the thing that held each, and goes on numbering after them", async () => {
  const f = folder();
  const first = new ReplyDraft({ files: f.files, scope: SCOPE, turn: TURN, log: QUIET, track: f.track });
  first.write("turn", "The boat is gone.", WRITER);
  first.write("arrival", "Wren reaches the quay.", WRITER);
  first.hold("arrival", "reply:arrival");
  expect(first.edit("arrival", { old: "quay", new: "pier", all: false })).toMatchObject({ ok: true });
  await f.settled();
  f.held.set(`${TURN}output/draft/notes.txt`, "Not a part.");
  const read = await readDraft(f.files, SCOPE, TURN);
  expect(read).toEqual([
    { order: 1, name: "turn", text: "The boat is gone.", edits: 0 },
    { order: 2, name: "arrival", text: "Wren reaches the pier.", edits: 1, held: { thing: "reply:arrival", edits: 0 } },
  ]);
  const again = new ReplyDraft({ files: f.files, scope: SCOPE, turn: TURN, log: QUIET, track: f.track }, read);
  expect(again.part("arrival")).toMatchObject({ edits: 1, held: { thing: "reply:arrival", edits: 0 } });
  expect(again.write("close", "Night falls.", WRITER).part.order).toBe(3);
  expect(again.joined("\n\n")).toBe("The boat is gone.\n\nWren reaches the pier.\n\nNight falls.");
  expect(await readDraft(folder().files, SCOPE, TURN)).toEqual([]);
});

test("a part's name is letters, digits, - and _", () => {
  expect(["arrival", "part_2", "the-turn", "reply"].every(isPartName)).toBe(true);
  expect(["", "*", "two words", "a/b", "é"].some(isPartName)).toBe(false);
});
