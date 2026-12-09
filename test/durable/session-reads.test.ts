// Reading a session on the seat (build 2's design, §4) as its files and the host's store come and
// go: a session file of an earlier build that only grew after it was carried has what it gained
// taken in, once; one changed in any other way is logged and the database's lines stand; a session
// whose folder a prune removed is not made again by a read or a search; and a session whose root
// the host's store lost is found in its chat's database. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Seat } from "../../src/durable/seat";
import { SESSION_LINES } from "../../src/durable/sessions";
import { entriesOf } from "../../src/durable/view";
import { CHARACTER, CHAT, request, type Stage, stage } from "../harness/support";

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

test("a session file an earlier build added to after it was carried has what it gained taken in, once, and the file stays as that build left it", async () => {
  const s = (open = await stage({ durable: false, answers: [reply("The tide is out."), reply("The causeway is dry."), reply("A gull calls."), reply("She crosses.")] }));
  const scope = request("t1").scope;
  const file = join(folderOf(s), "s1.jsonl");
  await s.turn(request("t1", { lead: "lead" }));
  // This build carries the file and plays t2 in the database; the earlier build, again, plays t3 in its file.
  await s.restart(true);
  await s.turn(request("t2", { lead: "lead", carry: "continuing" }));
  await s.restart(false);
  await s.turn(request("t3", { lead: "lead", carry: "continuing" }));
  await s.harness.close();
  const left = await readFile(file);

  await s.restart(true);
  await s.harness.sessions.get(scope);
  await s.turn(request("t4", { lead: "lead", carry: "continuing" }));
  await s.harness.close();
  expect(Buffer.compare(await readFile(file), left)).toBe(0);
  await s.restart(true);
  await s.harness.sessions.get(scope);
  await s.harness.close();
  // In the database: t2 and t4 as this build kept them, and t3, taken in from the file once, however often the session was read since.
  const kept = (await piecesOf(s)).join("");
  for (const said of ["The causeway is dry.", "She crosses."]) expect(kept).toContain(said);
  expect(kept.split("A gull calls.").length - 1).toBe(1);
  expect(s.logged.filter((line) => line.message.includes("changed after it was carried"))).toEqual([]);
});

test("a session file changed after it was carried in any other way is logged, and the session stands as its database keeps it", async () => {
  const s = (open = await stage({ durable: false, answers: [reply("The tide is out."), reply("The causeway is dry.")] }));
  const scope = request("t1").scope;
  const file = join(folderOf(s), "s1.jsonl");
  await s.turn(request("t1", { lead: "lead" }));
  await s.restart(true);
  await s.turn(request("t2", { lead: "lead", carry: "continuing" }));
  await s.harness.close();
  // Someone writes the file over with something else.
  await writeFile(file, "");

  await s.restart(true);
  expect((await s.harness.sessions.get(scope))?.turns).toBe(2);
  expect(s.logged.filter((line) => line.message.includes("changed after it was carried")).map((line) => line.fields?.path)).toEqual(["sessions/s1/s1.jsonl"]);
  expect((await readFile(file, "utf8")).length).toBe(0);
});

// Failing until the forget (task 4.112's sixth commit): a session's lines are in its chat's database now, so the removal of its folder alone no longer takes them; a prune forgets the session first.
test.failing("a session whose folder a prune removed is not made again by a read or a search: get finds nothing, no database or folder is there after, and archive_search finds none of its words", async () => {
  const s = (open = await stage({
    durable: true,
    answers: [reply("The causeway floods at dusk."), { pieces: [{ call: "archive_search", args: { query: "causeway" }, id: "find-1" }] }, reply("Nothing is remembered.")],
  }));
  await s.turn(request("t1", { lead: "lead" }));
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

/** The pieces of the stage's scene session's lines in its database, read once the harness is closed. */
async function piecesOf(s: Stage): Promise<string[]> {
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const conversation = (await seat.harness.conversation(await seat.conversation("session:s1", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
    return (await entriesOf(conversation, BACKGROUND_CONTEXT)).flatMap((entry) => (entry.kind === SESSION_LINES && typeof entry.data === "object" && entry.data !== null && "lines" in entry.data && typeof entry.data.lines === "string" ? [entry.data.lines] : []));
  } finally {
    await seat.close();
  }
}
