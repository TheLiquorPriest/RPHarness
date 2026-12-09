// Makes the fixture of a chat whose process RPH 1.2.2.4.03 was killed in, inside two tool calls: a
// turn's lead's call and a job's agent's call, each of a host tool that had not answered (tag
// `v1.2.2.4.03-alpha`, the harness RPE's published build carries). Then the same build goes on with
// both over a copy of it, the turn as a run that goes on (`resume`) and the job by the owner's
// Resume, and what its model was sent is kept beside it (`requests.json`, each request's messages
// after the system's, by role and text): what this build must send when it goes on with them after
// its carry. It is made by that build's own code, never this checkout's. Every text is invented.
//
// How it is made: a worktree of the tag of its own, its packages installed as locked (as
// `make-build-4-chat.ts` says), then, from this checkout, with that worktree's path:
//
//   RPH_FIXTURE_FROM=<path> bun test ./test/durable/fixtures/make-build-4-cut.ts
//
// The killed process is this file run again. Not a test the gate runs (its name has no `.test`).
import { expect, test } from "bun:test";
import { cp, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** What the maker uses of the tag's test supports (`test/harness/support.ts` of that worktree). */
interface TagSupport {
  CHAT: string;
  USER: string;
  stageAt(dir: string, options: Record<string, unknown>): Promise<TagStage>;
  request(turn: string, extra?: Record<string, unknown>): unknown;
  said(text: string): unknown;
  textOf(message: unknown): string;
}

interface TagStage {
  harness: { jobs: { start(scope: unknown, start: { agent: string; brief: string }): Promise<{ id: string }>; resume(user: string, id: string): Promise<unknown> }; close(): Promise<void> };
  turn(req: unknown): Promise<{ outcome: { status: string } }>;
  trace: { seen(predicate: (record: { event: { kind: string; job?: { id: string; state: string }; tool?: string } }) => boolean): Promise<void>; of(kind: string): unknown[] };
  model: { requests: { messages: { role: string }[] }[] };
  close(): Promise<void>;
}

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [bell]\n---\nFixture chief: you run the turn.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [bell]\n---\nFixture keeper: you count what you are asked to count.\n";
export const CUT_FILES = { ".agents/chief.md": CHIEF, ".agents/keeper.md": KEEPER };
const BELL = { tier: "read", description: "Fixture: rings the tower's bell and says what answered.", parameters: { type: "object", properties: { times: { type: "number" } } } };

async function tag(): Promise<TagSupport> {
  const from = process.env.RPH_FIXTURE_FROM;
  if (from === undefined || from === "") throw new Error("RPH_FIXTURE_FROM names a worktree of tag v1.2.2.4.03-alpha, its packages installed.");
  return (await import(join(from, "test", "harness", "support.ts"))) as unknown as TagSupport;
}

if (process.env.RPH_FIXTURE_CUT_CHILD !== undefined) {
  // The process to kill: a turn's lead and a job's agent each call the bell, which never answers; once both calls are under way, the process is killed.
  const { CHAT, USER, request, stageAt } = await tag();
  const never = new Promise<never>(() => undefined);
  const s = await stageAt(process.env.RPH_FIXTURE_CUT_CHILD, {
    durable: true,
    files: CUT_FILES,
    tools: { bell: { ...BELL, run: () => never } },
    answers: [{ pieces: [{ call: "bell", args: { times: 1 }, id: "bell-lead" }] }, { pieces: [{ text: "Fixture: the keeper begins." }, { call: "bell", args: { times: 3 }, id: "bell-job" }] }],
  });
  const at = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  void s.turn(request("t1", { lead: "chief", scope: at }));
  await s.trace.seen((record) => record.event.kind === "tool_started");
  const job = await s.harness.jobs.start(at, { agent: "keeper", brief: "Fixture brief: count the bells in the tower." });
  await s.trace.seen(() => s.trace.of("tool_started").length >= 2);
  process.stdout.write(`job ${job.id}\n`);
  process.kill(process.pid, "SIGKILL");
} else {
  test("the fixture of a chat the published build was killed in, inside a lead's call and a job's call, is made with what that build sends going on", async () => {
    const { CHAT, USER, request, stageAt, said, textOf } = await tag();
    const dir = await mkdtemp(join(tmpdir(), "rph-fixture-cut-"));
    const again = await mkdtemp(join(tmpdir(), "rph-fixture-cut-again-"));
    try {
      const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, RPH_FIXTURE_CUT_CHILD: dir }, stdout: "pipe", stderr: "inherit" });
      const heard = await new Response(child.stdout).text();
      await child.exited;
      const job = /job (\S+)/.exec(heard)?.[1];
      if (job === undefined) throw new Error(`The killed process said no job: ${heard}`);
      const to = join(import.meta.dir, "build-4-cut");
      await rm(to, { recursive: true, force: true });
      await cp(dir, to, { recursive: true, filter: (path) => relative(dir, path) !== join("files", "defaults") });
      // The published build goes on with both, over a copy: the turn's run, then the job at the owner's Resume.
      await cp(dir, again, { recursive: true });
      const s = await stageAt(again, {
        durable: true,
        config: "durable:\n  resumeJobs: false\n",
        files: CUT_FILES,
        tools: { bell: { ...BELL, run: async () => said("Fixture: the bell rang.") } },
        answers: [{ pieces: [{ text: "<reply>Fixture: the bell is silent.</reply>" }] }, { pieces: [{ text: "Fixture: counted five bells." }] }],
      });
      expect((await s.turn(request("t1", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s1", turn: "t1" }, resume: {} }))).outcome.status).toBe("released");
      await s.harness.jobs.resume(USER, job);
      await s.trace.seen((record) => record.event.kind === "job" && record.event.job?.id === job && record.event.job.state === "done");
      const requests = s.model.requests.map((one) => one.messages.filter((message) => message.role !== "system").map((message) => [message.role, textOf(message)]));
      await s.close();
      await writeFile(join(to, "requests.json"), `${JSON.stringify({ job, requests }, null, 2)}\n`);
      const listed: string[] = [];
      const walk = async (folder: string): Promise<void> => {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const path = join(folder, entry.name);
          if (entry.isDirectory()) await walk(path);
          else listed.push(`${relative(to, path)} ${(await stat(path)).size}`);
        }
      };
      await walk(to);
      console.log(listed.sort().join("\n"));
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(again, { recursive: true, force: true });
    }
  }, 120_000);
}
