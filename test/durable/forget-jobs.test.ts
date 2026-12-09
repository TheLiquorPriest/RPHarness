// A forget takes the jobs the forgotten session started (task 4.112, `SessionsApi.forget`): a job is
// its starter's work, so each job an agent of the session started, each job those jobs' agents
// started, however deep, and each job the user's start named the session for, go with it, with
// their own sessions and everything those own; the jobs of another session of the chat stay. A job an
// earlier build kept names no session it was started in, and is found by the turn its record names;
// its own earlier database is recorded forgotten and named. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  expect(await s.harness.sessions.forget(scope("s1", "s1-t1"))).toMatchObject({ session: "s1", done: true });
  expect(heldIn(file, "s1")).toEqual([]);
  await s.harness.close();
  expect(heldIn(file, "s1")).toEqual([]);
  expect(heldIn(file, "s2")).toEqual(before.s2);
}, 60_000);

test("a job an earlier build's agent started is found by its turn, and its own earlier database is recorded forgotten and named", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-jobs-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  // The fixture's job, as an agent of s1's turn t2b would have started it: an earlier build's record, which names no session it was started in.
  const users = join(dir, "host", "user");
  const [user] = await readdir(users);
  const record = join(users, user!, "jobs", "0000000000000000~id-54.json");
  const job = JSON.parse(await readFile(record, "utf8")) as Record<string, unknown>;
  await writeFile(record, JSON.stringify({ ...job, scope: { ...(job["scope"] as object), turn: "t2b" }, startedBy: { id: "id-30", definition: "chief", key: "chief" } }));
  const earlier = join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "id-53", "rph.sqlite");
  const own = join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite");
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  // The job the earlier build left live is the chat at work until it ends.
  await s.harness.jobs.cancel(USER, "id-54");
  const view = await s.harness.sessions.forget({ user: USER, chat: CHAT, session: "s1" });
  expect(view).toMatchObject({ session: "s1", done: true });
  if (!("earlier" in view)) throw new Error(`Not forgotten: ${JSON.stringify(view)}`);
  expect(view.earlier.sort()).toEqual([earlier, own].sort());
  const states = Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, Object.keys(one.state)[0]]));
  expect(states).toMatchObject({ "id-53": "forgotten", s1: "forgotten", s2: "carried" });
  await s.harness.close();
  const bytes = readFileSync(await s.env.durable!.file({ user: USER, chat: CHAT }));
  expect(bytes.includes("Fixture: counted three bells so far.")).toBe(false);
});
