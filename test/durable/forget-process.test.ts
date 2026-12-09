// A forget leaves nothing of what it took in the process either (task 4.112, `SessionsApi.forget`):
// every read the contract has of a session, made just before the forget so that the harness holds
// what it read, answers nothing of it just after, in the same process, with no restart: its view,
// its place in the list, what it carries, its compactions, a standing session's place, a talk
// thread, a turn to go on with, the stretches of a turn it worked in. A session begun again under
// the forgotten id is a session again, read whole at once. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT, request, type Stage, stage, stageAt, USER } from "../harness/support";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

const TAKEN = ["s1", "s2", "talk-1", "st-gm"];

test("after a forget, no read of the same process answers anything of the sessions it took", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-process-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const h = s.harness;
  // The job the published build left at work holds the chat's database while it runs: it is ended first.
  await h.jobs.cancel(USER, "id-54");
  const at = (session: string) => ({ user: USER, chat: CHAT, session });
  /** Every read of the taken sessions: what each answers of them. */
  const reads = async () => ({
    listed: (await h.sessions.list(USER, CHAT)).sessions.map((view) => view.id).filter((id) => TAKEN.includes(id)),
    views: await Promise.all(TAKEN.map((session) => h.sessions.get(at(session)))),
    carried: await Promise.all(TAKEN.map((session) => h.sessions.carried(at(session), "continuing"))),
    compactions: (await Promise.all(TAKEN.map((session) => h.sessions.compactions(at(session))))).flat(),
    standing: (await h.sessions.standing(USER, CHAT)).map((view) => view.key),
    talk: await h.talks!.get(at("talk-1")),
    talked: (await h.talks!.read(at("talk-1"))).entries.length,
    resumable: await h.resumable({ ...at("s2"), turn: "t4" }),
    stretches: (await h.sessions.stretches(USER, CHAT, "t1")).length,
  });
  // Read once, so that what the harness keeps of them is held now.
  const before = await reads();
  expect(before.listed.sort()).toEqual([...TAKEN].sort());
  expect(before.views.every((view) => view !== undefined)).toBe(true);
  expect(before.carried.some((text) => text.length > 0)).toBe(true);
  expect(before.resumable).toBeDefined();
  for (const session of TAKEN) expect(await h.sessions.forget(at(session))).toMatchObject({ done: true });
  expect(await reads()).toEqual({ listed: [], views: [undefined, undefined, undefined, undefined], carried: ["", "", "", ""], compactions: [], standing: [], talk: undefined, talked: 0, resumable: undefined, stretches: 0 });
});

test("a session begun again under a forgotten id reads whole in the same process, as after a restart", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/author.md": "---\nname: author\ndescription: Fixture author.\nmodel: default\ntools: []\n---\nFixture author: answer between <reply> and </reply>.\n" }, answers: [{ pieces: [{ text: "<reply>Fixture: the first reply.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: a new first reply.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: a new second reply.</reply>" }] }] }));
  const at = { user: USER, chat: CHAT, session: "s1" };
  expect((await s.turn(request("t1"))).outcome.status).toBe("released");
  expect(await s.harness.sessions.forget(at)).toMatchObject({ done: true });
  expect(await s.harness.sessions.get(at)).toBeUndefined();
  expect((await s.turn(request("n1"))).outcome.status).toBe("released");
  expect(await s.harness.sessions.get(at)).toMatchObject({ id: "s1", turns: 1 });
  expect((await s.turn(request("n2", { parent: "n1" }))).outcome.status).toBe("released");
  const same = await s.harness.sessions.get(at);
  expect(same).toMatchObject({ id: "s1", turns: 2 });
  await s.restart(true);
  expect(await s.harness.sessions.get(at)).toEqual(same);
});
