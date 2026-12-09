// A question a job's call waits on outlives a restart (4.84): the call's task sleeps on its key in
// the job's database, its question kept by the host by RPH's id; when RPH starts again and the job
// goes on (`durable.resumeJobs`), the host is told the question again by the same id, and the user's
// word given after the restart, through the harness, runs the call, once, and its agent reads the
// call's answer. So for a tool the job's agent holds, and for one it does not hold, found and called
// through `tool_use`, whose carrier waits on the found call holding nothing: the seat opened again
// offers the found tool from its start. Two calls of one answer that name the same thing run in the
// answer's order after the restart too, whichever he answers first. A found tool gone from the host
// after the restart: its question is taken down. A close of RPH in order, and an open, is a restart
// as a kill is: the question stays kept, and is answered after the open. A turn's question whose
// run its process left parked stays kept with it (task 4.89): his word is taken, and the call runs once
// the turn is gone on with; a stop of the parked run (the turn leaving the path) takes it down as
// stopped. The process killed is this file, run again as a
// script (`QUESTION_CHILD`). Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { ApprovalAsk, ApprovalSettled, ApprovalsPort, JsonValue } from "../../src/contract";
import { createFolderHost } from "../../src/hosts/folder";
import { QUESTION, questionOf } from "../../src/loop/questions";
import { createHarness } from "../../src/index";
import { type Answer, FakeClock, type Piece, type RecordedRequest, scriptedModel } from "../../src/testing/rig";
import { CHAT, request, said, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";

/**
 * How the job's agent calls the ledger: by its own name (`held`), through `tool_use` (`found`),
 * twice in one answer by its own name, for two holders (`two`); or a turn's lead, by its own name
 * (`turn`).
 */
type Kind = "held" | "found" | "two" | "turn";

/** The job's agent: it holds the ledger, or finds it (it holds only `tool_search` and `tool_use`). */
const keeper = (kind: Kind): string => `---\nname: keeper\ndescription: Fixture keeper of the harbour's ledgers.\nmodel: default\ntools: [${kind === "found" ? "tool_search, tool_use" : "ledger_open"}]\n---\nFixture keeper: you open the ledgers you are asked to.\n`;
const BRIEF = "Open the ledgers.";
/** The ledger the job's agent opens: a write to the engine's lane, which the user set to Confirm. */
const LEDGER = { tier: "write" as const, lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] } };
const PERMISSIONS = { "*": { engine: "confirm" } };
const OPENED = (args: JsonValue): string => `Ledger opened for ${typeof args === "object" && args !== null && !Array.isArray(args) ? String(args["holder"]) : ""}.`;

/** The job's agent: it opens the ledger, as `kind` says, then answers once the calls have their answers. */
function answers(kind: Kind): Answer[] {
  const calls: Piece[] =
    kind === "two"
      ? [
          { call: "ledger_open", args: { holder: "Mira" }, id: "l-1" },
          { call: "ledger_open", args: { holder: "Tam" }, id: "l-2" },
        ]
      : kind === "found"
        ? [{ call: "tool_use", args: { name: "ledger_open", args: { holder: "Mira" } }, id: "u-1" }]
        : [{ call: "ledger_open", args: { holder: "Mira" }, id: "l-1" }];
  const route: Answer = (request) => (request.messages.some((message: Message) => message.role === "toolResult") ? { pieces: [{ text: "The ledgers are open." }] } : { pieces: calls });
  return Array.from({ length: 6 }, () => route);
}

if (process.env.QUESTION_CHILD !== undefined) {
  // The process that is killed: it starts the job and, once each of its calls waits on the user's word, says so and waits there.
  const dir = process.env.QUESTION_CHILD;
  const kind = (process.env.QUESTION_CHILD_KIND ?? "held") as Kind;
  const clock = new FakeClock();
  const model = scriptedModel(answers(kind), { clock });
  // The ledger never opens in this process: it is opened after the restart, once a call.
  const host = await createFolderHost({ dir, user: USER, clock, tools: { ledger_open: async (args) => (await writeFile(join(dir, "opened-before-restart"), "yes"), said(OPENED(args))) }, durable: true });
  let asked = 0;
  const harness = createHarness(
    {
      ...host,
      trace: {
        event: (record) => {
          if (record.event.kind !== "approval_asked") return;
          asked += 1;
          // What each call keeps of its question is written into the job's database as it goes: a moment for it.
          if (asked === (kind === "two" ? 2 : 1)) setTimeout(() => void process.stdout.write("asked\n"), 500);
        },
        delta: () => {},
        flush: async () => {},
      },
    },
    { models: { agentModel: async () => model.agentModel() }, ids: () => `child-${Math.random()}` },
  );
  host.answering(harness);
  if (kind === "turn") {
    // A turn led by the keeper, whose run the kill leaves parked as a close will (task 4.89).
    const req = request("t1", { lead: "keeper" });
    await host.givePrompt(req.scope, { messages: req.prompt });
    await harness.answer(req, new WatchedSink(clock), new AbortController().signal);
  } else await harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: BRIEF });
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /** A stage over which a job of `kind` was killed with its calls waiting on the user's word, and the questions it kept, in the order they were asked. */
  async function killedAsking(kind: Kind, runs: JsonValue[], approvals?: ApprovalsPort): Promise<{ s: Stage; asks: string; kept: { file: string; ask: ApprovalAsk }[] }> {
    const s = (open = await stage({
      durable: true,
      ...(approvals !== undefined ? { approvals } : {}),
      files: { ".agents/keeper.md": keeper(kind) },
      tools: { ledger_open: { ...LEDGER, run: async (args) => (runs.push(args), said(OPENED(args))) } },
      answers: answers(kind),
    }));
    await writeFile(join(s.dir, "host", "permissions.json"), JSON.stringify(PERMISSIONS));
    expect(await killed(s.dir, kind)).toContain("asked");
    const asks = join(s.dir, "host", "chats", CHAT, "asks");
    const kept = await Promise.all((await readdir(asks)).map(async (file) => ({ file, ask: JSON.parse(await readFile(join(asks, file), "utf8")) as ApprovalAsk })));
    return { s, asks, kept: kept.toSorted((a, b) => a.ask.at - b.ask.at || a.ask.callId.localeCompare(b.ask.callId)) };
  }

  /** What the job's agent read of a call, in the first request after it that holds its answer. */
  function readOf(requests: readonly RecordedRequest[], callId: string): string | undefined {
    for (const request of requests) {
      const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
      if (found !== undefined) return textOf(found);
    }
    return undefined;
  }

  for (const kind of ["held", "found"] as const) {
    test(`a job's question asked before a restart${kind === "found" ? " of a tool it does not hold, found and called through tool_use," : ""} is told again by the same id when the job goes on, and the user's word after it runs the call, once; its agent reads the call's answer`, async () => {
      const runs: JsonValue[] = [];
      const { s, asks, kept } = await killedAsking(kind, runs);
      const [{ file, ask }] = kept as [{ file: string; ask: ApprovalAsk }];
      expect(ask).toMatchObject({ tool: "ledger_open", lane: "engine", args: { holder: "Mira" } });
      // Taken off the host's shelf, so that it is seen to be told again.
      await rm(join(asks, file));

      // The job goes on at the user's first call; its call wakes, waits for its agent, and is told again.
      await s.harness.jobs.list({ user: USER });
      await waitFor(async () => (await readdir(asks).catch((): string[] => [])).includes(file));
      expect(JSON.parse(await readFile(join(asks, file), "utf8"))).toMatchObject({ id: ask.id });
      expect(runs).toEqual([]);

      expect(await s.harness.approvals.answer(USER, ask.id, { go: true })).toEqual({ answered: true });
      await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
      expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "The ledgers are open." });
      expect(runs).toEqual([{ holder: "Mira" }]);
      expect(readOf(s.model.requests, kind === "held" ? "l-1" : "u-1")).toBe("Ledger opened for Mira.");
      expect(await Bun.file(join(s.dir, "opened-before-restart")).exists()).toBe(false);
    });
  }

  test("two calls of one answer that name the same thing, both waiting on his word at a restart, run in the answer's order after it though he answers the second first; its agent reads each call's own answer", async () => {
    const runs: JsonValue[] = [];
    const { s, kept } = await killedAsking("two", runs);
    const [first, second] = kept.map((one) => one.ask);
    expect([first?.args, second?.args]).toEqual([{ holder: "Mira" }, { holder: "Tam" }]);
    await s.harness.jobs.list({ user: USER });
    expect(await s.harness.approvals.answer(USER, second!.id, { go: true })).toEqual({ answered: true });
    // Everything that can happen with the second answered and the first not has happened: the second waits for the first.
    await s.trace.seen((record) => record.event.kind === "approval_answered" && record.event.callId === "l-2");
    await s.clock.idle();
    expect(runs).toEqual([]);
    expect(await s.harness.approvals.answer(USER, first!.id, { go: true })).toEqual({ answered: true });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
    expect(runs).toEqual([{ holder: "Mira" }, { holder: "Tam" }]);
    expect([readOf(s.model.requests, "l-1"), readOf(s.model.requests, "l-2")]).toEqual(["Ledger opened for Mira.", "Ledger opened for Tam."]);
  });

  test("a job's question waiting when the host closes RPH in order and opens it again in the same process: nothing is taken down at the close, the question is told again by the same id after the open, and his word then runs the call once; its agent reads the tool's own answer", async () => {
    const runs: JsonValue[] = [];
    const told: ApprovalAsk[] = [];
    const settled: [string, ApprovalSettled][] = [];
    const port: ApprovalsPort = {
      permission: async () => "confirm",
      asked: async (_scope, ask) => void told.push(ask),
      settled: async (_scope, id, how) => void settled.push([id, how]),
    };
    const s = (open = await stage({
      durable: true,
      approvals: port,
      files: { ".agents/keeper.md": keeper("held") },
      tools: { ledger_open: { ...LEDGER, run: async (args) => (runs.push(args), said(OPENED(args))) } },
      answers: answers("held"),
    }));
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: BRIEF });
    await s.trace.seen((record) => record.event.kind === "approval_asked");
    // What the call keeps of its question reaches its database as its task goes to sleep: the trace says nothing of that moment, so the close waits on the job's database.
    await waitFor(async () => (await s.harness.jobs.list({ user: USER })).jobs[0]?.state === "running" && told.length === 1);
    const harness = await s.restart(true);
    expect(settled).toEqual([]);
    await harness.jobs.list({ user: USER });
    await waitFor(async () => told.length === 2);
    expect(told.map((ask) => ask.id)).toEqual([told[0]!.id, told[0]!.id]);
    expect(await harness.approvals.answer(USER, told[0]!.id, { go: true })).toEqual({ answered: true });
    await waitFor(async () => (await harness.jobs.list({ user: USER })).jobs[0]?.state === "done");
    expect(runs).toEqual([{ holder: "Mira" }]);
    expect(settled).toEqual([[told[0]!.id, { answered: { go: true } }]]);
    expect(readOf(s.model.requests, "l-1")).toBe("Ledger opened for Mira.");
  });

  test("a question of one session's call, its chat's seat first opened by another session of the chat, is told again by the very same id after a restart at which the call's own session opens the seat first, and his word runs the call once", async () => {
    const runs: JsonValue[] = [];
    const told: ApprovalAsk[] = [];
    const port: ApprovalsPort = {
      permission: async () => "confirm",
      asked: async (_scope, ask) => void told.push(ask),
      settled: async () => undefined,
    };
    const chief = "---\nname: chief\ndescription: Fixture harbour master.\nmodel: default\ntools: []\n---\nFixture chief: you run the turn.\n";
    const s = (open = await stage({
      durable: true,
      approvals: port,
      files: { ".agents/keeper.md": keeper("held"), ".agents/chief.md": chief },
      tools: { ledger_open: { ...LEDGER, run: async (args) => (runs.push(args), said(OPENED(args))) } },
      answers: [{ pieces: [{ text: "<reply>Fixture: the harbour is quiet.</reply>" }] }, ...answers("held")],
    }));
    // Session s0 opens the chat's seat first; then a job of session s1 asks.
    expect((await s.turn(request("t0", { lead: "chief", scope: { user: USER, chat: CHAT, session: "s0", turn: "t0" } }))).outcome.status).toBe("released");
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: BRIEF });
    await s.trace.seen((record) => record.event.kind === "approval_asked");
    await waitFor(async () => (await s.harness.jobs.list({ user: USER })).jobs[0]?.state === "running" && told.length === 1);
    // Its id names the chat's seat, and the call's conversation, task and key in it: nothing of the session that opened the seat.
    expect(questionOf(told[0]!.id)).toEqual({ chat: CHAT, conversation: expect.any(Number), task: expect.any(Number), key: QUESTION });
    // After the restart the job of s1 goes on first, and its session opens the chat's seat.
    const harness = await s.restart(true);
    await harness.jobs.list({ user: USER });
    await waitFor(async () => told.length === 2);
    expect(told[1]!.id).toBe(told[0]!.id);
    expect(await harness.approvals.answer(USER, told[0]!.id, { go: true })).toEqual({ answered: true });
    await waitFor(async () => (await harness.jobs.list({ user: USER })).jobs[0]?.state === "done");
    expect(runs).toEqual([{ holder: "Mira" }]);
  });

  test("a turn's question waiting when its process ends stays kept with its run, which the kill leaves parked: his word given after the restart is taken, and the call runs once, when the turn is gone on with; the host is told it settled as answered", async () => {
    const told: ApprovalAsk[] = [];
    const settled: [string, ApprovalSettled][] = [];
    const port: ApprovalsPort = {
      permission: async () => "confirm",
      asked: async (_scope, ask) => void told.push(ask),
      settled: async (_scope, id, how) => void settled.push([id, how]),
    };
    const runs: JsonValue[] = [];
    const { s, kept } = await killedAsking("turn", runs, port);
    const [{ ask }] = kept as [{ file: string; ask: ApprovalAsk }];
    // Nothing is taken down at the open: the turn's run is parked, its call waiting on his word.
    expect(await s.harness.approvals.answer(USER, ask.id, { go: true })).toEqual({ answered: true });
    expect(settled).toEqual([]);
    expect(runs).toEqual([]);
    await s.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(runs).toEqual([{ holder: "Mira" }]);
    expect(settled).toEqual([[ask.id, { answered: { go: true } }]]);
    expect(readOf(s.model.requests, "l-1")).toBe("Ledger opened for Mira.");
  });

  test("a turn's question waiting when its process ends is taken down as stopped when the turn leaves the path, which stops its parked run: his word then finds it settled, and the tool never runs", async () => {
    const settled: [string, ApprovalSettled][] = [];
    const port: ApprovalsPort = {
      permission: async () => "confirm",
      asked: async () => undefined,
      settled: async (_scope, id, how) => void settled.push([id, how]),
    };
    const runs: JsonValue[] = [];
    const { s, kept } = await killedAsking("turn", runs, port);
    const [{ ask }] = kept as [{ file: string; ask: ApprovalAsk }];
    await s.harness.turnLeft(request("t1").scope);
    expect(settled).toEqual([[ask.id, { takenDown: "stopped" }]]);
    expect(await s.harness.approvals.answer(USER, ask.id, { go: true })).toEqual({ answered: false, why: "settled" });
    expect(runs).toEqual([]);
  });

  test("a found tool gone from the host after a restart: its call's question is taken down, his word after it finds it settled, and the tool never runs", async () => {
    const runs: JsonValue[] = [];
    const { s, asks, kept } = await killedAsking("found", runs);
    const [{ ask }] = kept as [{ file: string; ask: ApprovalAsk }];
    // The host offers the ledger no more: its manifest and the session's list of tools are emptied, and RPH starts again over them.
    await writeFile(join(s.dir, "host", "tools.json"), JSON.stringify({ tools: [] }));
    for await (const file of new Bun.Glob("host/chats/*/sessions/*/tools.json").scan({ cwd: s.dir })) await writeFile(join(s.dir, file), JSON.stringify({ tools: [] }));
    const harness = await s.restart(true);
    await harness.jobs.list({ user: USER });
    await waitFor(async () => (await harness.jobs.list({ user: USER })).jobs[0]?.state === "done");
    expect(await readdir(asks)).toEqual([]);
    expect(await harness.approvals.answer(USER, ask.id, { go: true })).toEqual({ answered: false, why: "settled" });
    expect(runs).toEqual([]);
  });
}

/** Waits until `holds` says so, looking every few milliseconds; a test's own deadline bounds it. */
async function waitFor(holds: () => Promise<boolean>): Promise<void> {
  while (!(await holds())) await Bun.sleep(20);
}

/** Runs this file as the process that is killed, over the stage's folder, until its job's calls wait on the user's word, then kills it. */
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
