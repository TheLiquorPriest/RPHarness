// A job's run taken up after a restart counts its answers as the same run whole in one process does
// (4.84): the count of an answer's calls (`limits.toolsPerAnswer`) is taken from the answer as the
// engine keeps it, so calls the dead process had not yet asked about are counted in their places;
// and the count of the same call in a row (`limits.repeats`) goes on from the row the dead process
// kept, broken by every write of the run it kept: a write its tool made before the kill, one of a
// tool found and called through `tool_use`, a helper's. The process is killed at a point of its run
// by itself (`TAKEN_UP_CHILD`), and each job ends as the same job run whole in one process ends.
// What the session's database keeps of it does not only grow: the count is let go as the job ends,
// and the tools the session offered are cut, at each open, to those of the calls still live. Every
// text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonValue } from "../../src/contract";
import { loadGuidance } from "../../src/files";
import { Seat } from "../../src/durable/seat";
import { rowsOf } from "../durable/earlier";
import { createFolderHost } from "../../src/hosts/folder";
import { createHarness } from "../../src/index";
import { type Answer, FakeClock, type RecordedRequest, scriptedModel } from "../../src/testing/rig";
import { CHAT, said, type Stage, stage, textOf, USER } from "../harness/support";

/**
 * What the job's agent does, and where the killed process dies:
 * - `count`: three calls in one answer past a count of one; dies as the first begins.
 * - `repeats`: the same look twice in a row, an answer each; dies as the second begins.
 * - `cutwrite`: a look, an open of another ledger, the look again; dies inside the open.
 * - `carried`: a look, the open found and called through `tool_use`, the look again; dies as its agent is asked for the third answer.
 * - `helper`: the same helper started twice in a row, which opens a ledger each time; dies as its agent is asked for its second answer.
 */
type Kind = "count" | "repeats" | "cutwrite" | "carried" | "helper";

const ledgerTools = (extra: string) => `---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [${extra}]\n---\nFixture keeper: you look after the ledgers you are asked to.\n`;
const KEEPER: Record<Kind, string> = {
  count: "---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [ledger_open]\nlimits:\n  toolsPerAnswer: 1\n---\nFixture keeper: you open the ledgers you are asked to.\n",
  repeats: ledgerTools("ledger_look"),
  cutwrite: ledgerTools("ledger_look, ledger_open"),
  carried: ledgerTools("ledger_look, tool_search, tool_use"),
  helper: ledgerTools("ledger_look, delegate"),
};
const HELPER = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [ledger_open]\n---\nFixture helper: you open the ledger you are asked to.\n";
const TOOLS = {
  ledger_open: { tier: "write" as const, lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] } },
  ledger_look: { tier: "read" as const, family: "money", description: "Fixture: looks over a holder's ledger.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] } },
};
const holder = (args: JsonValue): string => (typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["holder"]) : "");
const LOOK = { call: "ledger_look", args: { holder: "Mira" } };
const OPEN = { call: "ledger_open", args: { holder: "Tam" } };

/** The job's agents, by how many of their calls have been answered; `asked`: told each time the keeper is asked, with that count. */
function answers(kind: Kind, asked?: (answered: number) => void): Answer[] {
  const route: Answer = (request) => {
    const answered = request.messages.filter((message: Message) => message.role === "toolResult").length;
    // The helper's requests open with its definition's words.
    if (kind === "helper" && JSON.stringify(request).includes("Fixture helper: you open")) return answered === 0 ? { pieces: [{ ...OPEN, id: `h-${request.messages.length}` }] } : { pieces: [{ text: "Tam's ledger is open." }] };
    asked?.(answered);
    switch (kind) {
      case "count":
        return answered === 0
          ? {
              pieces: [
                { call: "ledger_open", args: { holder: "Mira" }, id: "l-1" },
                { call: "ledger_open", args: { holder: "Tam" }, id: "l-2" },
                { call: "ledger_open", args: { holder: "Ode" }, id: "l-3" },
              ],
            }
          : { pieces: [{ text: "The ledgers are open." }] };
      case "repeats":
        return answered < 2 ? { pieces: [{ ...LOOK, id: `k-${answered + 1}` }] } : { pieces: [{ text: "Looked after." }] };
      case "helper":
        return answered < 2 ? { pieces: [{ call: "delegate", args: { agent: "helper", brief: "Fixture brief: open Tam's ledger." }, id: `d-${answered + 1}` }] } : { pieces: [{ text: "Looked after." }] };
      default:
        if (answered === 0) return { pieces: [{ ...LOOK, id: "k-1" }] };
        if (answered === 1) return { pieces: [kind === "carried" ? { call: "tool_use", args: { name: "ledger_open", args: OPEN.args }, id: "o-1" } : { ...OPEN, id: "o-1" }] };
        if (answered === 2) return { pieces: [{ ...LOOK, id: "k-2" }] };
        return { pieces: [{ text: "Looked after." }] };
    }
  };
  return Array.from({ length: 10 }, () => route);
}

const kill = (): void => void process.kill(process.pid, "SIGKILL");

if (process.env.TAKEN_UP_CHILD !== undefined) {
  // The process that is killed: it starts the job and dies, at once, where its kind says.
  const dir = process.env.TAKEN_UP_CHILD;
  const kind = (process.env.TAKEN_UP_KIND ?? "count") as Kind;
  const clock = new FakeClock();
  const model = scriptedModel(
    answers(kind, (answered) => {
      if ((kind === "carried" && answered === 2) || (kind === "helper" && answered === 1)) kill();
    }),
    { clock },
  );
  const ran = async (args: JsonValue) => said(`Done for ${holder(args)}.`);
  const host = await createFolderHost({ dir, user: USER, clock, tools: { ledger_look: ran, ledger_open: async (args) => (kind === "cutwrite" ? kill() : undefined, ran(args)) }, durable: true });
  let started = 0;
  const harness = createHarness(
    {
      ...host,
      trace: {
        event: (record) => {
          if (record.event.kind !== "tool_started") return;
          started += 1;
          if ((kind === "count" && started === 1) || (kind === "repeats" && started === 2)) kill();
        },
        delta: () => {},
        flush: async () => {},
      },
    },
    { models: { agentModel: async () => model.agentModel() }, ids: () => `child-${Math.random()}` },
  );
  await harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture brief: the ledgers." });
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /** A stage for a job of `kind`, with the count of the same call in a row at two; `runs`: each run of a tool in this process. */
  async function staged(kind: Kind, runs: string[]): Promise<Stage> {
    await open?.close();
    const run = (name: string) => async (args: JsonValue) => (runs.push(`${name} ${holder(args)}`), said(`Done for ${holder(args)}.`));
    return (open = await stage({
      durable: true,
      config: "limits:\n  repeats: 2\n",
      files: { ".agents/keeper.md": KEEPER[kind], ".agents/helper.md": HELPER },
      tools: { ledger_open: { ...TOOLS.ledger_open, run: run("open") }, ledger_look: { ...TOOLS.ledger_look, run: run("look") } },
      answers: answers(kind),
    }));
  }

  /** How the job ended: its state and the limit it ended at, as the user is shown them. */
  async function ended(s: Stage): Promise<{ state: string; limit?: string; report?: string }> {
    await s.trace.seen(() => s.trace.of("job").some((record) => !["queued", "running"].includes(record.event.job.state)));
    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    return { state: job?.state ?? "", ...(job?.limit !== undefined ? { limit: job.limit.limit } : {}), ...(job?.report !== undefined ? { report: job.report } : {}) };
  }

  /** The job of `kind` run whole in this process. */
  async function whole(kind: Kind): Promise<{ state: string; limit?: string; report?: string }> {
    const s = await staged(kind, []);
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture brief: the ledgers." });
    return ended(s);
  }

  /** The job of `kind` killed where its kind says, and taken up in this process. */
  async function takenUp(kind: Kind, runs: string[]): Promise<Stage> {
    const s = await staged(kind, runs);
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, TAKEN_UP_CHILD: s.dir, TAKEN_UP_KIND: kind }, stdout: "inherit", stderr: "inherit" });
    await child.exited;
    await s.harness.jobs.list({ user: USER });
    return s;
  }

  /** What the job's agent read of a call, in the first request that holds its answer. */
  function readOf(requests: readonly RecordedRequest[], callId: string): string | undefined {
    for (const request of requests) {
      const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
      if (found !== undefined) return textOf(found);
    }
    return undefined;
  }

  test("a job killed before any call of its answer was counted, taken up after the restart: one call runs and the two past its count of tool calls in one answer are answered so, as in one process", async () => {
    const runs: string[] = [];
    const s = await takenUp("count", runs);
    await ended(s);
    expect(runs).toEqual(["open Mira"]);
    const notices = await loadGuidance(s.env.files, { user: USER, chat: CHAT, session: "s1" }).part("tool-notices");
    const past = notices?.format === "lines" ? notices.line("past_answer_count", { tool: "ledger_open", max: "1" }) : undefined;
    expect([readOf(s.model.requests, "l-1"), readOf(s.model.requests, "l-2"), readOf(s.model.requests, "l-3")]).toEqual(["Done for Mira.", past, past]);
  });

  test("a job killed as the same call began a second time in a row, taken up after the restart: the count of the same call in a row goes on from the first, and its work ends at that limit, the call not run again, as in one process", async () => {
    const one = await whole("repeats");
    const runs: string[] = [];
    const s = await takenUp("repeats", runs);
    const after = await ended(s);
    expect(after).toEqual(one);
    expect(after).toMatchObject({ limit: "repeats" });
    expect(runs).toEqual([]);
  });

  for (const [kind, where] of [
    ["cutwrite", "killed inside a write between two looks"],
    ["carried", "with a write found and called through tool_use between two looks, killed as its agent is asked for the next answer"],
    ["helper", "that starts the same helper twice in a row, the helper writing each time, killed as its agent is asked for its next answer"],
  ] as const) {
    test(`a job ${where}, taken up after the restart: the write breaks the row of the same call as it does in one process, and the job ends as it does there`, async () => {
      const one = await whole(kind);
      expect(one.limit).toBeUndefined();
      const s = await takenUp(kind, []);
      expect(await ended(s)).toEqual(one);
    });
  }

  test("a job's run that ends lets go of its count of the same call in a row, and an open of its session's database keeps no tool past the calls still live", async () => {
    const s = await staged("carried", []);
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture brief: the ledgers." });
    await ended(s);
    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: job!.scope.session });
    await s.harness.close();
    // The database opened again, as a later start opens it, with nothing of its work in flight.
    const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
    await seat.close();
    const { rows } = rowsOf(file);
    const documents = [...rows.documents].map((row) => JSON.parse(row) as { id: number; kind: string; retired_at: number | null });
    expect(documents.filter((one) => one.kind === "rph.job-repeats" && one.retired_at === null)).toEqual([]);
    const tools = documents.find((one) => one.kind === "rph.tools");
    const revisions = [...rows.document_revisions].map((row) => JSON.parse(row) as { document_id: number; seq: number; content: string }).filter((one) => one.document_id === tools?.id);
    expect(JSON.parse(revisions.toSorted((a, b) => a.seq - b.seq).at(-1)!.content)).toEqual({ tools: {} });
  });
}
