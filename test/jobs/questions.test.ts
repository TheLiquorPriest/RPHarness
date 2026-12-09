// A question a job's call waits on outlives a restart (4.84): the call's task sleeps on its key in
// the job's database, its question kept by the host by RPH's id; when RPH starts again and the job
// goes on (`durable.resumeJobs`), the host is told the question again by the same id, and the user's
// word given after the restart, through the harness, runs the call, once. So for a tool the job's
// agent holds, and for one it does not hold, found and called through `tool_use`, whose carrier
// waits on the found call holding nothing: the seat opened again offers the found tool from its start. The process killed is this file, run again as a script (`QUESTION_CHILD`).
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { ApprovalAsk } from "../../src/contract";
import { createFolderHost } from "../../src/hosts/folder";
import { createHarness } from "../../src/index";
import { type Answer, FakeClock, type Piece, scriptedModel } from "../../src/testing/rig";
import { CHAT, said, type Stage, stage, USER } from "../harness/support";

/** The job's agent: it holds the ledger, or finds it (it holds only `tool_search` and `tool_use`). */
const keeper = (kind: Kind): string => `---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [${kind === "held" ? "ledger_open" : "tool_search, tool_use"}]\n---\nFixture keeper: you open the ledgers you are asked to.\n`;
const BRIEF = "Open a ledger for Mira.";
/** The ledger the job's agent opens: a write to the engine's lane, which the user set to Confirm. */
const LEDGER = { tier: "write" as const, lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] } };
const PERMISSIONS = { "*": { engine: "confirm" } };

/** How the job's agent calls the ledger: by its own name, or through `tool_use`. */
type Kind = "held" | "found";

/** The job's agent: it opens the ledger, as `kind` says, then answers once the call has its answer. */
function answers(kind: Kind): Answer[] {
  const call: Piece = kind === "held" ? { call: "ledger_open", args: { holder: "Mira" }, id: "l-1" } : { call: "tool_use", args: { name: "ledger_open", args: { holder: "Mira" } }, id: "u-1" };
  const route: Answer = (request) => (request.messages.some((message: Message) => message.role === "toolResult") ? { pieces: [{ text: "The ledger is open." }] } : { pieces: [call] });
  return Array.from({ length: 6 }, () => route);
}

if (process.env.QUESTION_CHILD !== undefined) {
  // The process that is killed: it starts the job and, once its call waits on the user's word, says so and waits there.
  const dir = process.env.QUESTION_CHILD;
  const kind = (process.env.QUESTION_CHILD_KIND ?? "held") as Kind;
  const clock = new FakeClock();
  const model = scriptedModel(answers(kind), { clock });
  // The ledger never opens in this process: it is opened after the restart, once.
  const host = await createFolderHost({ dir, user: USER, clock, tools: { ledger_open: async () => (await writeFile(join(dir, "opened-before-restart"), "yes"), said("Ledger opened.")) }, durable: true });
  let told = false;
  const harness = createHarness(
    {
      ...host,
      trace: {
        event: (record) => {
          if (record.event.kind !== "approval_asked" || told) return;
          told = true;
          // What the call keeps of its question is written into the job's database as it goes: a moment for it.
          setTimeout(() => void process.stdout.write("asked\n"), 500);
        },
        delta: () => {},
        flush: async () => {},
      },
    },
    { models: { agentModel: async () => model.agentModel() }, ids: () => `child-${Math.random()}` },
  );
  host.answering(harness);
  await harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: BRIEF });
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  for (const kind of ["held", "found"] as const) {
    test(`a job's question asked before a restart${kind === "found" ? " of a tool it does not hold, found and called through tool_use," : ""} is told again by the same id when the job goes on, and the user's word after it runs the call, once`, async () => {
      const runs = { count: 0 };
      const s = (open = await stage({
        durable: true,
        files: { ".agents/keeper.md": keeper(kind) },
        tools: { ledger_open: { ...LEDGER, run: async () => ((runs.count += 1), said("Ledger opened.")) } },
        answers: answers(kind),
      }));
      await writeFile(join(s.dir, "host", "permissions.json"), JSON.stringify(PERMISSIONS));
      expect(await killed(s.dir, kind)).toContain("asked");

      // The question the killed process kept, by RPH's id.
      const asks = join(s.dir, "host", "chats", CHAT, "asks");
      const [file] = await readdir(asks);
      const ask = JSON.parse(await readFile(join(asks, file!), "utf8")) as ApprovalAsk;
      expect(ask).toMatchObject({ tool: "ledger_open", lane: "engine", args: { holder: "Mira" } });
      // Taken off the host's shelf, so that it is seen to be told again.
      await rm(join(asks, file!));

      // The job goes on at the user's first call; its call wakes, waits for its agent, and is told again.
      await s.harness.jobs.list({ user: USER });
      await waitFor(async () => (await readdir(asks).catch((): string[] => [])).includes(file!));
      expect(JSON.parse(await readFile(join(asks, file!), "utf8"))).toMatchObject({ id: ask.id });
      expect(runs.count).toBe(0);

      expect(await s.harness.approvals.answer(USER, ask.id, { go: true })).toEqual({ answered: true });
      await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
      expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "The ledger is open." });
      expect(runs.count).toBe(1);
      expect(await Bun.file(join(s.dir, "opened-before-restart")).exists()).toBe(false);
    });
  }
}

/** Waits until `holds` says so, looking every few milliseconds; a test's own deadline bounds it. */
async function waitFor(holds: () => Promise<boolean>): Promise<void> {
  while (!(await holds())) await Bun.sleep(20);
}

/** Runs this file as the process that is killed, over the stage's folder, until its job's call waits on the user's word, then kills it. */
async function killed(dir: string, kind: Kind): Promise<string> {
  const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, QUESTION_CHILD: dir, QUESTION_CHILD_KIND: kind }, stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let heard = "";
  while (!heard.includes("asked")) {
    const { value, done } = await reader.read();
    if (done) break;
    heard += new TextDecoder().decode(value);
  }
  child.kill(9);
  await child.exited;
  return heard;
}
