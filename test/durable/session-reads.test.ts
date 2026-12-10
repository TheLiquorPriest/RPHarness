// Reading a session on the seat (build 2's design, §4) as its files and the host's store come and
// go: a session file of an earlier build that only grew after it was carried has what it gained
// taken in, once; one changed in any other way is logged and the database's lines stand; a session
// a prune forgot and whose folder it removed is not made again by a read or a search; and a session
// whose root the host's store lost is found in its chat's database. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Seat } from "../../src/durable/seat";
import { isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { entriesOf } from "../../src/durable/view";
import { lineOf } from "../../src/sessions/file";
import { CHARACTER, CHAT, request, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const reply = (text: string) => ({ pieces: [{ text: `<reply>${text}</reply>` }] });

/** Where the stage's scene session keeps its folder. */
function folderOf(s: Stage, session = "s1"): string {
  return join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", session);
}

/** Seeds a Build 4 `.jsonl` file for `s1` with turn 1 on disk. */
async function seedBuild4(file: string): Promise<void> {
  const legacy = [
    lineOf({ type: "session", version: 1, id: "s1", user: USER, chat: CHAT, at: 1000 }),
    lineOf({ type: "turn", id: "b4-t1", parent: null, turn: "t1", kind: "new", lead: "lead", at: 1001 }),
    lineOf({ type: "message", id: "b4-m1", parent: "b4-t1", turn: "t1", call: 1, text: "<reply>The tide is out.</reply>", stop: "stop", at: 1002 }),
    lineOf({ type: "spent", id: "b4-s1", parent: "b4-t1", turn: "t1", usage: { calls: 1, input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, ms: 10, at: 1003 }),
  ].join("");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, legacy, "utf8");
}

test("a session file an earlier build added to after it was carried has what it gained taken in, once, and the file stays as that build left it", async () => {
  const s = (open = await stage({ durable: true, answers: [reply("The causeway is dry."), reply("She crosses.")] }));
  const scope = request("t1").scope;
  const file = join(folderOf(s), "s1.jsonl");
  await seedBuild4(file);
  // This build snapshots the legacy file and plays t2 in Pi's record.
  await s.turn(request("t2", { lead: "lead", carry: "continuing" }));
  await s.harness.close();
  // An earlier build appends t3 directly to `s1.jsonl`.
  const added = [
    lineOf({ type: "turn", id: "b4-t3", parent: "b4-m1", turn: "t3", kind: "new", lead: "lead", at: 1010 }),
    lineOf({ type: "message", id: "b4-m3", parent: "b4-t3", turn: "t3", call: 1, text: "<reply>A gull calls.</reply>", stop: "stop", at: 1011 }),
  ].join("");
  await appendFile(file, added, "utf8");
  const left = await readFile(file);

  await s.restart(true);
  await s.harness.sessions.get(scope);
  await s.turn(request("t4", { lead: "lead", carry: "continuing" }));
  await s.harness.close();
  expect(Buffer.compare(await readFile(file), left)).toBe(0);
  await s.restart(true);
  await s.harness.sessions.get(scope);
  await s.harness.close();
  // In the database: Pi entries hold t2 and t4, and `doc.legacy` holds t3 taken in from the file once, however often the session was read since.
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const snap = await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT);
    expect(isStoredSessionDoc(snap)).toBe(true);
    if (!isStoredSessionDoc(snap)) throw new Error("Missing session doc");
    const legacyText = snap.legacy?.text ?? "";
    expect(legacyText.split("A gull calls.").length - 1).toBe(1);
    const conv = (await seat.harness.conversation(snap.activeConversation as ConversationId, BACKGROUND_CONTEXT))!;
    const raw = JSON.stringify(await entriesOf(conv, BACKGROUND_CONTEXT));
    for (const said of ["The causeway is dry.", "She crosses."]) expect(raw).toContain(said);
  } finally {
    await seat.close();
  }
  expect(s.logged.filter((line) => line.message.includes("changed after it was carried"))).toEqual([]);
});

test("a session file changed after it was carried in any other way is logged, and the session stands as its database keeps it", async () => {
  const s = (open = await stage({ durable: true, answers: [reply("The causeway is dry.")] }));
  const scope = request("t1").scope;
  const file = join(folderOf(s), "s1.jsonl");
  await seedBuild4(file);
  await s.turn(request("t2", { lead: "lead", carry: "continuing" }));
  await s.harness.close();
  // Someone writes the file over with something else.
  await writeFile(file, "");

  await s.restart(true);
  expect((await s.harness.sessions.get(scope))?.turns).toBe(2);
  expect(s.logged.filter((line) => line.message.includes("changed after it was carried")).map((line) => line.fields?.path)).toEqual(["sessions/s1/s1.jsonl"]);
  expect((await readFile(file, "utf8")).length).toBe(0);
});

test("a session a prune forgot and whose folder it removed is not made again by a read or a search: get finds nothing, no folder is there after, and archive_search finds none of its words", async () => {
  const s = (open = await stage({
    durable: true,
    answers: [reply("The causeway floods at dusk."), { pieces: [{ call: "archive_search", args: { query: "causeway" }, id: "find-1" }] }, reply("Nothing is remembered.")],
  }));
  await s.turn(request("t1", { lead: "lead" }));
  // A prune forgets the session in its chat's database, then removes its folder.
  expect(await s.harness.sessions.forget(request("t1").scope)).toMatchObject({ session: "s1", done: true });
  await s.harness.close();
  await rm(folderOf(s), { recursive: true, force: true });

  await s.restart(true);
  expect(await s.harness.sessions.get(request("t1").scope)).toBeUndefined();
  const next = request("t2", { lead: "lead" });
  await s.turn({ ...next, scope: { ...next.scope, session: "s2" } });
  expect(JSON.stringify(s.model.requests.at(-1)!.messages)).not.toContain("The causeway floods at dusk.");
  expect(await stat(folderOf(s)).then(() => true, () => false)).toBe(false);
});

test("a session whose root the host's store lost is found in its chat's database: it is read with its earlier turn, and its next turn goes on after it", async () => {
  const s = (open = await stage({ durable: true, answers: [reply("The tide is out."), reply("The causeway is dry.")] }));
  const scope = request("t1").scope;
  await s.turn(request("t1", { lead: "lead" }));
  await s.harness.close();
  const keys = await Array.fromAsync(new Bun.Glob("**/durable/roots/**").scan({ cwd: join(s.dir, "host"), onlyFiles: true }));
  expect(keys.length).toBe(1);
  await rm(join(s.dir, "host", keys[0]!));

  await s.restart(true);
  expect((await s.harness.sessions.get(scope))?.turns).toBe(1);
  await s.turn(request("t2", { lead: "lead", carry: "continuing" }));
  expect((await s.harness.sessions.get(scope))?.turns).toBe(2);
});
