// A forget takes the jobs the forgotten session started (task 4.112, `SessionsApi.forget`): a job is
// its starter's work, so each job an agent of the session started, each job those jobs' agents
// started, however deep, and each job the user's start named the session for, go with it, with
// their own sessions and everything those own; the jobs of another session of the chat stay. A job an
// earlier build kept names no session it was started in: it is taken only where the chat's index
// names the session its own session was started from, never by its turn's id, which another session
// may share. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobSpentKey } from "../../src/jobs/run";
import type { RecordedRequest, Reply } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, type Stage, stage, stageAt, USER } from "../harness/support";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

const scope = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const mark = (session: string, what: string): string => `Fixture-${session}-${what}-word`;
const KINDS = ["agentbrief", "jobanswer", "jobjobbrief", "jobjobanswer", "userbrief", "useranswer"] as const;
const definition = (name: string, tools: string): string => `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${tools}]\ngiven:\n  - prompt:*\n---\nFixture ${name}: you do the work you are given.\n`;

/** The scripted model: the lead starts a job, the keeper's job starts a job of its own, the scribe answers; each by the session its words name. */
const counts = new Map<string, number>();
function router(asked: RecordedRequest): Reply {
  const system = JSON.stringify(asked.messages[0]);
  const all = JSON.stringify(asked.messages);
  // The second session's lead may be told of the first's jobs; nothing of the first's hears of the second's.
  const session = ["s2", "s1"].find((one) => all.includes(`Fixture-${one}-`)) ?? "s1";
  const who = system.includes("Fixture lead") ? "lead" : system.includes("Fixture keeper") ? "keeper" : "scribe";
  const key = `${who}:${session}:${all.includes(mark(session, "userbrief")) ? "user" : "agent"}`;
  const count = (counts.get(key) ?? 0) + 1;
  counts.set(key, count);
  if (who === "lead") return count === 1 ? { pieces: [{ call: "job_start", args: { agent: "keeper", brief: mark(session, "agentbrief") } }] } : { pieces: [{ text: "<reply>Fixture: the keeper went up.</reply>" }] };
  if (who === "keeper") return count === 1 ? { pieces: [{ call: "job_start", args: { agent: "scribe", brief: mark(session, "jobjobbrief") } }] } : { pieces: [{ text: mark(session, "jobanswer") }] };
  return { pieces: [{ text: mark(session, all.includes(mark(session, "userbrief")) ? "useranswer" : "jobjobanswer") }] };
}

/** Which of the session's words the chat's database, its log and its shared memory hold, as bytes. */
function heldIn(file: string, session: string): string[] {
  const bytes = Buffer.concat([file, `${file}-wal`, `${file}-shm`].filter((one) => existsSync(one)).map((one) => readFileSync(one)));
  return KINDS.filter((kind) => bytes.includes(mark(session, kind)));
}

test("a forget takes every job its session started, a job's job and the user's start for it among them, and leaves the other session's", async () => {
  counts.clear();
  const s = (open = await stage({
    durable: true,
    answers: Array.from({ length: 40 }, () => router),
    files: { ".agents/lead.md": definition("lead", "job_start"), ".agents/keeper.md": definition("keeper", "job_start"), ".agents/scribe.md": definition("scribe", "") },
  }));
  const ended = (n: number) => s.trace.seen(() => new Set(s.trace.records.flatMap((record) => (record.event.kind === "job" && record.event.job.state === "done" ? [record.event.job.id] : []))).size >= n);
  for (const session of ["s1", "s2"]) {
    expect((await s.turn(request(`${session}-t1`, { lead: "lead", scope: scope(session, `${session}-t1`), prompt: [{ role: "user", content: mark(session, "prompt") }] }))).outcome.status).toBe("released");
    const started = await s.harness.jobs.start(scope(session, `${session}-t1`), { agent: "scribe", brief: mark(session, "userbrief") });
    expect(started).toMatchObject({ startedIn: session });
  }
  await ended(6);
  const file = await s.env.durable!.file({ user: USER, chat: CHAT });
  await s.harness.close();
  // Every job's answer is in the chat's database, and every brief its agent was handed.
  const before = { s1: heldIn(file, "s1"), s2: heldIn(file, "s2") };
  expect(before.s1).toEqual(expect.arrayContaining(["agentbrief", "jobanswer", "jobjobbrief", "jobjobanswer", "useranswer"]));
  expect(before.s2).toEqual(before.s1);
  await s.restart(true);
  const jobs = (await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
  const of = (session: string) => jobs.filter((job) => job.startedIn === session || jobs.some((parent) => parent.startedIn === session && parent.scope.session === job.startedIn));
  expect(of("s1")).toHaveLength(3);
  // Each job's record of its spend goes with its record (task 4.87), and the other session's jobs keep theirs.
  const spends = async (session: string) => Promise.all(of(session).map(async (job) => (await s.env.store.get({ user: USER }, jobSpentKey(job.id))) !== undefined));
  expect([await spends("s1"), await spends("s2")]).toEqual([[true, true, true], [true, true, true]]);
  expect(await s.harness.sessions.forget(scope("s1", "s1-t1"))).toMatchObject({ session: "s1", done: true });
  expect([await spends("s1"), await spends("s2")]).toEqual([[false, false, false], [true, true, true]]);
  expect(heldIn(file, "s1")).toEqual([]);
  await s.harness.close();
  expect(heldIn(file, "s1")).toEqual([]);
  expect(heldIn(file, "s2")).toEqual(before.s2);
}, 60_000);

test("jobs an earlier build kept, which name no session they were started in, are not taken by the turn id they name, which another session shares", async () => {
  counts.clear();
  dir = await mkdtemp(join(tmpdir(), "rph-forget-jobs-"));
  const s = (open = await stageAt(dir, {
    durable: true,
    answers: Array.from({ length: 40 }, () => router),
    files: { ".agents/lead.md": definition("lead", "job_start"), ".agents/keeper.md": definition("keeper", "job_start"), ".agents/scribe.md": definition("scribe", "") },
  }));
  const ended = (n: number) => s.trace.seen(() => new Set(s.trace.records.flatMap((record) => (record.event.kind === "job" && record.event.job.state === "done" ? [record.event.job.id] : []))).size >= n);
  // Both sessions play a turn named t1; each lead starts a job, whose agent starts one of its own.
  for (const session of ["s1", "s2"]) expect((await s.turn(request("t1", { lead: "lead", scope: scope(session, "t1"), prompt: [{ role: "user", content: mark(session, "prompt") }] }))).outcome.status).toBe("released");
  await ended(4);
  const jobsOf = async () => (await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
  const before = await jobsOf();
  const of = (session: string) => before.filter((job) => job.startedIn === session || before.some((parent) => parent.startedIn === session && parent.scope.session === job.startedIn)).map((job) => job.id).sort();
  expect(of("s1")).toHaveLength(2);
  expect(of("s2")).toHaveLength(2);
  await s.harness.close();
  // Kept as an earlier build kept them: no record names the session it was started in.
  const users = join(dir, "host", "user");
  for (const user of await readdir(users)) {
    for (const name of await readdir(join(users, user, "jobs"))) {
      const path = join(users, user, "jobs", name);
      const { startedIn: _gone, ...earlier } = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      await writeFile(path, JSON.stringify(earlier));
    }
  }
  await s.restart(true);
  expect((await jobsOf()).filter((job) => job.startedIn !== undefined)).toEqual([]);
  // s1's jobs cannot be told from s2's by their turn: none of them goes with s1, and none with the wrong session.
  expect(await s.harness.sessions.forget(scope("s2", "t1"), { plan: true })).toMatchObject({ session: "s2", jobs: [] });
  expect(await s.harness.sessions.forget(scope("s1", "t1"))).toMatchObject({ session: "s1", done: true, jobs: [] });
  expect((await jobsOf()).map((job) => job.id).sort()).toEqual(before.map((job) => job.id).sort());
}, 60_000);

test("the values the chat's prompt parts were last rendered with for the forgotten session's agents go with it, the briefs among them, and are given back by no read", async () => {
  counts.clear();
  const s = (open = await stage({
    durable: true,
    answers: Array.from({ length: 20 }, () => router),
    files: { ".agents/lead.md": definition("lead", "job_start"), ".agents/keeper.md": definition("keeper", "job_start"), ".agents/scribe.md": definition("scribe", "") },
  }));
  expect((await s.turn(request("s1-t1", { lead: "lead", scope: scope("s1", "s1-t1"), prompt: [{ role: "user", content: mark("s1", "prompt") }] }))).outcome.status).toBe("released");
  await s.trace.seen(() => s.trace.records.filter((record) => record.event.kind === "job" && record.event.job.state === "done").length >= 2);
  const at = scope("s1", "s1-t1");
  const parts = async () => JSON.stringify(await Promise.all(["job-brief", "delegate-brief"].map((name) => s.harness.parts.lastFields(at, "prompt", name))));
  expect(await parts()).toContain("Fixture-s1-prompt-word");
  expect(await s.harness.sessions.forget(at)).toMatchObject({ session: "s1", done: true });
  expect(await parts()).not.toContain("Fixture-s1-");
  await s.restart(true);
  expect(await parts()).not.toContain("Fixture-s1-");
}, 60_000);
