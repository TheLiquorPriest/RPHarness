// What a forget takes outside the chat's database (task 4.112, `SessionsApi.forget`). Every record
// the harness wrote through the host's store for the forgotten session, its jobs and its talk goes:
// the jobs' records (their briefs and reports), the talk's record (its words), the session's place in
// the chat's index, its root, the chat's kept turns it played; and spend stays. The folder host takes
// what it was told of them out of its own files (`events.jsonl`, `trace.jsonl`, their streamed
// text). The files of the tree are the host's: the answer, the plan's too, names each folder of
// the tree that holds files of what was forgotten, and once those are removed no file holds the
// session's words. The other session keeps all of its own. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { RecordedRequest, Reply } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const scope = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const mark = (session: string, what: string): string => `Fixture-${session}-${what}-word`;
const KINDS = ["reply", "agentbrief", "jobanswer", "userbrief", "useranswer", "talkwords", "talkanswer"] as const;
const definition = (name: string, tools: string): string => `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\ntools: [${tools}]\n---\nFixture ${name}: you do the work you are given.\n`;

/** The scripted model: the lead of each session starts a job and replies; the keeper answers a job or a talk; each by the session its words name. */
const counts = new Map<string, number>();
const now = { session: "s1" };
function router(asked: RecordedRequest): Reply {
  const system = JSON.stringify(asked.messages[0]);
  const all = JSON.stringify(asked.messages);
  const session = ["s2", "s1"].find((one) => all.includes(`Fixture-${one}-`)) ?? now.session;
  if (system.includes("Fixture lead")) {
    const count = (counts.get(session) ?? 0) + 1;
    counts.set(session, count);
    return count === 1 ? { pieces: [{ call: "job_start", args: { agent: "keeper", brief: mark(session, "agentbrief") } }] } : { pieces: [{ text: `<reply>${mark(session, "reply")}</reply>` }] };
  }
  if (all.includes(mark(session, "talkwords"))) return { pieces: [{ text: mark(session, "talkanswer") }] };
  if (all.includes(mark(session, "userbrief"))) return { pieces: [{ text: mark(session, "useranswer") }] };
  return { pieces: [{ text: mark(session, "jobanswer") }] };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

/** Each file under `dir` that holds any of the session's words, with which. */
function holding(dir: string, session: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const path of walk(dir)) {
    const bytes = readFileSync(path);
    const found = KINDS.filter((kind) => bytes.includes(mark(session, kind)));
    if (found.length > 0) out[relative(dir, path)] = found;
  }
  return out;
}

/** Two sessions of one chat, each with a turn whose lead started a job, a job the user started for it, and a talk; every job ended. */
async function played(): Promise<Stage> {
  counts.clear();
  const s = (open = await stage({ durable: true, answers: Array.from({ length: 40 }, () => router), files: { ".agents/lead.md": definition("lead", "job_start"), ".agents/keeper.md": definition("keeper", "") } }));
  for (const session of ["s1", "s2"]) {
    now.session = session;
    expect((await s.turn(request(`${session}-t1`, { lead: "lead", scope: scope(session, `${session}-t1`) }))).outcome.status).toBe("released");
    expect(await s.harness.jobs.start(scope(session, `${session}-t1`), { agent: "keeper", brief: mark(session, "userbrief") })).toMatchObject({ startedIn: session });
    await s.harness.talk!({ user: USER, chat: CHAT, session }, "keeper", mark(session, "talkwords"), new WatchedSink());
  }
  await s.trace.seen(() => new Set(s.trace.records.flatMap((record) => (record.event.kind === "job" && record.event.job.state === "done" ? [record.event.job.id] : []))).size >= 4);
  await s.host.close();
  return s;
}

test("a forget takes out of the host's store and the folder host's own files every record of the session, its jobs and its talk, and leaves spend and the other session's", async () => {
  const s = await played();
  const host = join(s.dir, "host");
  expect(Object.keys(holding(host, "s1")).length).toBeGreaterThan(0);
  const s2Before = holding(host, "s2");
  // Spend: the day's hours and the kept runs, as the store keeps them.
  const spend = (await s.env.store.list({ user: USER }, "usage/")).sort();
  const jobs = (await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
  const ofS1 = jobs.filter((job) => job.startedIn === "s1").map((job) => job.id);
  const view = await s.harness.sessions.forget(scope("s1", "s1-t1"));
  expect(view).toMatchObject({ session: "s1", done: true });
  if (!("jobs" in view)) throw new Error(`Not forgotten: ${JSON.stringify(view)}`);
  expect([...view.jobs].sort()).toEqual([...ofS1].sort());
  await s.host.close();
  expect(holding(host, "s1")).toEqual({});
  expect(holding(host, "s2")).toEqual(s2Before);
  for (const id of ofS1) expect(await s.harness.jobs.get(USER, id)).toBeUndefined();
  expect((await s.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((job) => job.startedIn === "s2")).toHaveLength(2);
  expect((await s.harness.sessions.list(USER, CHAT)).sessions.map((one) => one.id)).not.toContain("s1");
  expect((await s.env.store.list({ user: USER }, "usage/")).sort()).toEqual(spend);
}, 60_000);

test("the plan and the forget name every folder of the tree that holds the session's files, and with those removed no file of the tree holds its words", async () => {
  const s = await played();
  const files = join(s.dir, "files");
  const plan = await s.harness.sessions.forget(scope("s1", "s1-t1"), { plan: true });
  if (!("folders" in plan)) throw new Error(`No plan: ${JSON.stringify(plan)}`);
  const deed = await s.harness.sessions.forget(scope("s1", "s1-t1"));
  if (!("folders" in deed)) throw new Error(`Not forgotten: ${JSON.stringify(deed)}`);
  expect(deed.folders).toEqual(plan.folders);
  // The session's own folder and each of its jobs' sessions' folders.
  expect(deed.folders).toHaveLength(1 + deed.jobs.length);
  const s2Before = holding(files, "s2");
  expect(Object.keys(holding(files, "s1")).length).toBeGreaterThan(0);
  // The folder host gives each folder by its path in the chat's level of the tree.
  const level = dirname(await s.env.durable!.file({ user: USER, chat: CHAT }));
  for (const folder of deed.folders) await rm(join(level, folder), { recursive: true, force: true });
  await s.harness.close();
  expect(holding(files, "s1")).toEqual({});
  expect(holding(files, "s2")).toEqual(s2Before);
}, 60_000);
