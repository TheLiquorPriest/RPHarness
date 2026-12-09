// A job's run taken up after a restart counts its answer as the dead process would have (4.84): the
// count of an answer's calls (`limits.toolsPerAnswer`) is taken from the answer as the engine keeps
// it, so calls the dead process had not yet asked about are counted in their places; and the count
// of the same call in a row (`limits.repeats`) goes on from the calls the record holds. The process
// is killed at the very moment its first call of the answer begins, before any of the answer's calls
// is counted: it kills itself there (`TAKEN_UP_CHILD`). Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonValue } from "../../src/contract";
import { loadGuidance } from "../../src/files";
import { createFolderHost } from "../../src/hosts/folder";
import { createHarness } from "../../src/index";
import { type Answer, FakeClock, type RecordedRequest, scriptedModel } from "../../src/testing/rig";
import { CHAT, said, type Stage, stage, textOf, USER } from "../harness/support";

/** What the job's agent does: three calls in one answer past a count of one (`count`), or the same look twice in a row, an answer each (`repeats`). */
type Kind = "count" | "repeats";

const KEEPER: Record<Kind, string> = {
  count: "---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [ledger_open]\nlimits:\n  toolsPerAnswer: 1\n---\nFixture keeper: you open the ledgers you are asked to.\n",
  repeats: "---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [ledger_look]\n---\nFixture keeper: you look over the ledgers you are asked to.\n",
};
const TOOLS = {
  ledger_open: { tier: "write" as const, lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] } },
  ledger_look: { tier: "read" as const, family: "money", description: "Fixture: looks over a holder's ledger.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] } },
};
const holder = (args: JsonValue): string => (typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["holder"]) : "");

/** The job's agent, by how many calls it has had answered so far. */
function answers(kind: Kind): Answer[] {
  const route: Answer = (request) => {
    const answered = request.messages.filter((message: Message) => message.role === "toolResult").length;
    if (kind === "count")
      return answered === 0
        ? {
            pieces: [
              { call: "ledger_open", args: { holder: "Mira" }, id: "l-1" },
              { call: "ledger_open", args: { holder: "Tam" }, id: "l-2" },
              { call: "ledger_open", args: { holder: "Ode" }, id: "l-3" },
            ],
          }
        : { pieces: [{ text: "The ledgers are open." }] };
    return answered < 2 ? { pieces: [{ call: "ledger_look", args: { holder: "Mira" }, id: `k-${answered + 1}` }] } : { pieces: [{ text: "The ledger is looked over." }] };
  };
  return Array.from({ length: 6 }, () => route);
}

if (process.env.TAKEN_UP_CHILD !== undefined) {
  // The process that is killed: it starts the job and dies, at once, as its answer's first call begins (the second answer's, for `repeats`).
  const dir = process.env.TAKEN_UP_CHILD;
  const kind = (process.env.TAKEN_UP_KIND ?? "count") as Kind;
  const clock = new FakeClock();
  const model = scriptedModel(answers(kind), { clock });
  const ran = async (args: JsonValue) => said(`Done for ${holder(args)}.`);
  const host = await createFolderHost({ dir, user: USER, clock, tools: { ledger_open: ran, ledger_look: ran }, durable: true });
  let started = 0;
  const harness = createHarness(
    {
      ...host,
      trace: {
        event: (record) => {
          if (record.event.kind !== "tool_started") return;
          started += 1;
          if (started === (kind === "count" ? 1 : 2)) process.kill(process.pid, "SIGKILL");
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

  /** A stage over which a job of `kind` was killed as its call began; `runs`: each run of a tool after the restart. */
  async function killedAt(kind: Kind, runs: string[], config?: string): Promise<Stage> {
    const run = async (args: JsonValue) => (runs.push(holder(args)), said(`Done for ${holder(args)}.`));
    const s = (open = await stage({
      durable: true,
      ...(config !== undefined ? { config } : {}),
      files: { ".agents/keeper.md": KEEPER[kind] },
      tools: { ledger_open: { ...TOOLS.ledger_open, run }, ledger_look: { ...TOOLS.ledger_look, run } },
      answers: answers(kind),
    }));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, TAKEN_UP_CHILD: s.dir, TAKEN_UP_KIND: kind }, stdout: "inherit", stderr: "inherit" });
    await child.exited;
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
    const s = await killedAt("count", runs);
    await s.harness.jobs.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
    expect(runs).toEqual(["Mira"]);
    const notices = await loadGuidance(s.env.files, { user: USER, chat: CHAT, session: "s1" }).part("tool-notices");
    const past = notices?.format === "lines" ? notices.line("past_answer_count", { tool: "ledger_open", max: "1" }) : undefined;
    expect([readOf(s.model.requests, "l-1"), readOf(s.model.requests, "l-2"), readOf(s.model.requests, "l-3")]).toEqual(["Done for Mira.", past, past]);
  });

  test("a job killed as the same call began a second time in a row, taken up after the restart: the count of the same call in a row goes on from the first, and its work ends at that limit, the call not run again", async () => {
    const runs: string[] = [];
    const s = await killedAt("repeats", runs, "limits:\n  repeats: 2\n");
    await s.harness.jobs.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state !== "running" && record.event.job.state !== "queued"));
    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    expect(job?.limit).toMatchObject({ limit: "repeats", max: 2, value: 2 });
    expect(runs).toEqual([]);
  });
}
