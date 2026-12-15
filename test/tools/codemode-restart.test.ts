// A job's script across a restart (4.96): the process is killed at a point of the script by itself
// (`SCRIPT_CHILD`), and the job is taken up in this process (`durable.resumeJobs`). The script goes on
// by Pi's replay, never answered as a call cut off: the calls that had finished are not made again and
// its output is what an uncut run gives; a call waiting on the owner's word is asked again under its
// id and runs once on his yes; a call the restart cut in its middle is made again where its tool may
// be run again, and rejected in the script in the runner's words where it may not; it goes on under
// the values it began with; and an engine changed in between ends it in the words for that. Every
// name and text is invented.
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { ApprovalAsk, JsonValue, SwitchesPort } from "../../src/contract";
import { createFolderHost } from "../../src/hosts/folder";
import { createHarness } from "../../src/index";
import { type Answer, FakeClock, scriptedModel } from "../../src/testing/rig";
import { CHAT, said, type Stage, stage, textOf, USER } from "../harness/support";

/**
 * Where the killed process dies, and what its script does:
 * - `between`: three calls, one after another; dies as the third begins, before it runs.
 * - `confirm`: a look, then an open the owner set to Confirm; dies while it waits on his word.
 * - `safe`, `unsafe`: a look, then a count (which may be run again) or an open (which may not); dies inside it.
 * - `limits`: two looks, then prints and holds more than the values set after the restart allow; dies as the second look begins.
 * - `engine`: as `limits`, the engine it began on being another's by the time it is taken up.
 */
type Kind = "between" | "confirm" | "safe" | "unsafe" | "limits" | "engine";

const ON: SwitchesPort = { state: async () => "on" };
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [codemode, ledger_look, ledger_open, ledger_count]\n---\nFixture keeper: you look after the ledgers you are asked to.\n";
const ONE = { properties: { holder: { type: "string" } }, required: ["holder"] };
const TOOLS = {
  ledger_open: { tier: "write" as const, lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: ONE },
  ledger_look: { tier: "read" as const, family: "money", description: "Fixture: looks over a holder's ledger.", parameters: ONE },
  ledger_count: { tier: "read" as const, family: "money", description: "Fixture: counts a holder's ledger.", parameters: ONE, replay: "safe" as const },
};
const holder = (args: JsonValue): string => (typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["holder"]) : "");
const CUT = (tool: string): string => `const a = await tools.ledger_look({ holder: "Mira" });\nlet c;\ntry { c = await tools.${tool}({ holder: "Ode" }); } catch (error) { c = \`rejected: \${error.message}\`; }\ntext(\`\${a} \${c}\`);`;
const HELD = 'const a = await tools.ledger_look({ holder: "Mira" });\nconst b = await tools.ledger_look({ holder: "Tam" });\nconst kept = new Array(4 * 1024 * 1024).fill(1);\ntext(`${a} ${b} ${kept.length} ${"x".repeat(200)}`);';
const SCRIPTS: Record<Kind, string> = {
  between: 'const a = await tools.ledger_look({ holder: "Mira" });\nconst b = await tools.ledger_look({ holder: "Tam" });\nconst c = await tools.ledger_open({ holder: "Ode" });\ntext(`${a} ${b} ${c}`);',
  confirm: 'const a = await tools.ledger_look({ holder: "Mira" });\nconst c = await tools.ledger_open({ holder: "Ode" });\ntext(`${a} ${c}`);',
  safe: CUT("ledger_count"),
  unsafe: CUT("ledger_open"),
  limits: HELD,
  engine: HELD,
};
const BRIEF = "Fixture brief: the ledgers.";
/** The values a script begins with, and those set before it is taken up, which would end it. */
const BEGAN = "codemode:\n  heapBytes: 268435456\n  outputChars: 100000\n";
const SINCE = "codemode:\n  heapBytes: 8388608\n  outputChars: 100\n";

/** The keeper's answers: its script at its first call, and its report once it has the script's answer. */
function answers(kind: Kind): Answer[] {
  const route: Answer = (request) => (request.messages.some((message: Message) => message.role === "toolResult") ? { pieces: [{ text: "Looked after." }] } : { pieces: [{ call: "codemode", args: { code: SCRIPTS[kind] }, id: "cm-1" }] });
  return Array.from({ length: 6 }, () => route);
}

const kill = (): void => void process.kill(process.pid, "SIGKILL");

if (process.env.SCRIPT_CHILD !== undefined) {
  // The process that is killed: it starts the job, and dies where its kind says.
  const dir = process.env.SCRIPT_CHILD;
  const kind = (process.env.SCRIPT_KIND ?? "between") as Kind;
  const clock = new FakeClock();
  const model = scriptedModel(answers(kind), { clock });
  const ran = async (args: JsonValue) => said(`Done for ${holder(args)}.`);
  const dies = (args: JsonValue) => (holder(args) === "Ode" ? (kill(), ran(args)) : ran(args));
  const host = await createFolderHost({ dir, user: USER, clock, tools: { ledger_look: ran, ledger_open: kind === "unsafe" ? dies : ran, ledger_count: kind === "safe" ? dies : ran }, durable: true });
  let calls = 0;
  const harness = createHarness(
    {
      ...host,
      switches: ON,
      // The count may be run again, as the host's code says of it.
      tools: { all: async (scope) => (await host.tools.all(scope)).map((tool) => (tool.name === "ledger_count" ? { ...tool, replay: "safe" as const } : tool)) },
      trace: {
        event: (record) => {
          // What the call keeps of its question is written into the job's database as its task goes to sleep: a moment for it.
          if (record.event.kind === "approval_asked" && kind === "confirm") setTimeout(kill, 500);
          if (record.event.kind !== "tool_started" || record.event.via !== "codemode") return;
          calls += 1;
          if ((kind === "between" && calls === 3) || ((kind === "limits" || kind === "engine") && calls === 2)) kill();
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

  /** A stage for the job; `runs`: each run of a tool in this process. */
  async function staged(kind: Kind, runs: string[], config?: string): Promise<Stage> {
    await open?.close();
    const run = (name: string) => async (args: JsonValue) => (runs.push(`${name} ${holder(args)}`), said(`Done for ${holder(args)}.`));
    const s = (open = await stage({
      durable: true,
      switches: ON,
      ...(config !== undefined ? { config } : {}),
      files: { ".agents/keeper.md": KEEPER },
      tools: { ledger_open: { ...TOOLS.ledger_open, run: run("open") }, ledger_look: { ...TOOLS.ledger_look, run: run("look") }, ledger_count: { ...TOOLS.ledger_count, run: run("count") } },
      answers: answers(kind),
    }));
    // The owner set the engine's lane to Confirm.
    if (kind === "confirm") await writeFile(join(s.dir, "host", "permissions.json"), JSON.stringify({ "*": { engine: "confirm" } }));
    return s;
  }

  /** The job's end, and the script's answer as its agent read it. */
  async function ended(s: Stage): Promise<{ state: string; answer: string }> {
    await s.trace.seen(() => s.trace.of("job").some((record) => !["queued", "running"].includes(record.event.job.state)));
    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    let answer = "";
    for (const request of s.model.requests) {
      const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === "cm-1");
      if (found !== undefined) answer = textOf(found);
    }
    return { state: job?.state ?? "", answer: answer.replace(/after [\d.]+ seconds/, "after N seconds") };
  }

  /** The job run whole in this process. */
  async function whole(kind: Kind, config?: string): Promise<{ state: string; answer: string }> {
    const s = await staged(kind, [], config);
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: BRIEF });
    return ended(s);
  }

  /** The job killed where its kind says; `between`, what changes before the job is taken up. */
  async function killed(kind: Kind, runs: string[], config?: string): Promise<Stage> {
    const s = await staged(kind, runs, config);
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, SCRIPT_CHILD: s.dir, SCRIPT_KIND: kind }, stdout: "inherit", stderr: "inherit" });
    await child.exited;
    return s;
  }

  /** The databases a stage's folder holds. */
  async function databases(dir: string): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(dir, { recursive: true })) if (entry.endsWith(".sqlite")) found.push(join(dir, entry));
    return found;
  }

  test("a job's script cut by a restart between its second and third call is taken up: the two finished calls are not made again, the third is, and its output is an uncut run's", async () => {
    const uncut = await whole("between");
    expect(uncut).toMatchObject({ state: "done" });
    expect(uncut.answer).toContain("Done for Mira. Done for Tam. Done for Ode.");
    const runs: string[] = [];
    const s = await killed("between", runs);
    await s.harness.jobs.list({ user: USER });
    expect(await ended(s)).toEqual(uncut);
    expect(runs).toEqual(["open Ode"]);
  }, 60_000);

  test("a script waiting on the owner's word across a restart: the call is asked again under its id, his yes runs it once, and the script goes on", async () => {
    const runs: string[] = [];
    const s = await killed("confirm", runs);
    const asks = join(s.dir, "host", "chats", CHAT, "asks");
    const [file] = await readdir(asks);
    const ask = JSON.parse(await readFile(join(asks, file ?? ""), "utf8")) as ApprovalAsk;
    expect(ask).toMatchObject({ callId: "cm-1/c2", tool: "ledger_open", args: { holder: "Ode" } });
    // Taken off the host's shelf, so that it is seen to be told again.
    await rm(join(asks, file ?? ""));
    await s.harness.jobs.list({ user: USER });
    while (!(await readdir(asks).catch((): string[] => [])).includes(file ?? "")) await Bun.sleep(20);
    expect(JSON.parse(await readFile(join(asks, file ?? ""), "utf8"))).toMatchObject({ id: ask.id, callId: "cm-1/c2" });
    expect(runs).toEqual([]);
    expect(await s.harness.approvals.answer(USER, ask.id, { go: true })).toEqual({ answered: true });
    expect(await ended(s)).toMatchObject({ state: "done", answer: expect.stringContaining("Done for Mira. Done for Ode.") });
    expect(runs).toEqual(["open Ode"]);
  }, 60_000);

  test("a call a restart cut in its middle is made again where its tool may be run again, and rejected in the script in the runner's words for a call cut off where it may not", async () => {
    const counted: string[] = [];
    let s = await killed("safe", counted);
    await s.harness.jobs.list({ user: USER });
    expect(await ended(s)).toEqual({ state: "done", answer: "The script finished after N seconds.\nOutput:\nDone for Mira. Done for Ode." });
    expect(counted).toEqual(["count Ode"]);

    const opened: string[] = [];
    s = await killed("unsafe", opened);
    await s.harness.jobs.list({ user: USER });
    expect(await ended(s)).toEqual({
      state: "done",
      answer: "The script finished after N seconds.\nOutput:\nDone for Mira. rejected: ledger_open was stopped before it finished. Its effects may have outlasted the interruption. Check what changed and use any result already recorded. Repeat a change only if you can verify that it never took effect. If you cannot tell, leave that change pending and say what remains uncertain.",
    });
    expect(opened).toEqual([]);
  }, 60_000);

  test("a script taken up after a restart goes on under the heap and the limits it began with, though they changed in between", async () => {
    const uncut = await whole("limits", BEGAN);
    expect(uncut.answer).toContain(`Done for Mira. Done for Tam. ${4 * 1024 * 1024} ${"x".repeat(200)}`);
    const s = await killed("limits", [], BEGAN);
    await writeFile(join(s.dir, "files", "config.yml"), SINCE, "utf8");
    await s.harness.jobs.list({ user: USER });
    expect(await ended(s)).toEqual(uncut);
  }, 60_000);

  test("a script whose engine changed between the cut and the take-up ends in the words for that, which its agent reads", async () => {
    const s = await killed("engine", [], BEGAN);
    // The engine it began on, as its start keeps it, made another's: as an update that changed the engine leaves it.
    let rewrote = 0;
    for (const file of await databases(s.dir)) {
      const db = new DatabaseSync(file);
      try {
        for (const table of ["documents", "document_revisions"]) {
          for (const column of (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]).map((row) => row.name)) {
            rewrote += Number(db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, 'quickjs-wasi ', 'quickjs-wasi 0.0.0-before-') WHERE typeof(${column}) = 'text' AND ${column} LIKE '%quickjs-wasi %'`).run().changes);
          }
        }
      } finally {
        db.close();
      }
    }
    expect(rewrote).toBeGreaterThan(0);
    await s.harness.jobs.list({ user: USER });
    const { answer } = await ended(s);
    expect(answer).toStartWith("The script was cut by a restart and cannot go on, because its sandbox has changed since it began (quickjs-wasi 0.0.0-before-");
  }, 60_000);
}
