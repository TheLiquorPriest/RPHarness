// A chat as the first published build that gave each root session a database of its own left it
// (the fixture `build-2-chat`, made by RPH 1.2.1.2.00's own code) is carried into the chat's
// database at its first hold (task 4.112): every root is carried, each session and the job read as
// that build read them, and the next turn of a scene carries its earlier turns' work as that build
// kept it: the first turn's tool call and its answer, and nothing of turns that did no work. Every
// text is invented.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carried } from "../sessions/support";
import { CHAT, request, type Stage, stageAt, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-2-chat");

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A view without what says only whether a process had its database open as it was read. */
function settled(view: unknown): unknown {
  if (typeof view !== "object" || view === null) return view;
  const { live: _live, ...rest } = view as Record<string, unknown>;
  return rest;
}

test("a chat of the first build that gave each root session a database is carried whole, read as that build read it, and played on from its earlier turns", async () => {
  const kept = JSON.parse(await readFile(join(FIXTURE, "reads.json"), "utf8")) as { sessions: Record<string, unknown>; job: { id: string; view: unknown } };
  dir = await mkdtemp(join(tmpdir(), "rph-carry-2-"));
  await cp(FIXTURE, dir, { recursive: true, filter: (path) => !path.endsWith("reads.json") });
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [{ pieces: [{ text: "<reply>Fixture: the gallery holds.</reply>" }] }] }));
  const ids = (await s.harness.sessions.list(USER, CHAT)).sessions.map((one) => one.id).sort();
  expect(ids).toEqual(Object.keys(kept.sessions).sort());
  for (const id of ids) expect(settled(await s.harness.sessions.get({ user: USER, chat: CHAT, session: id }))).toEqual(settled(kept.sessions[id]));
  expect(await s.harness.jobs.get(USER, kept.job.id)).toEqual(kept.job.view as never);
  expect((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, "carried" in one.state])).toEqual(["id-40", "s1", "s2", "talk-1"].map((root) => [root, true]));
  // The next turn of s1 carries its first turn's tool call and its answer; its second turn, shown or swiped, did no work.
  expect((await s.turn(request("t5", { lead: "lead", scope: { user: USER, chat: CHAT, session: "s1", turn: "t5" }, parent: "t2", carry: "continuing" }))).outcome.status).toBe("released");
  const work = carried(s.model.requests[0]!);
  expect(work).toContain("## Turn 1\n\nYou called `todo` with {\"items\":[{\"text\":\"Fixture: check the lamp's wick\"}]}.\nIt answered:\n\n1 open, 0 done.");
  expect(work).not.toContain("## Turn 2");
});
