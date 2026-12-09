// What `todo` and `workflow` keep, as documents of the agent's conversation: a job's run taken up
// after a restart finds its list open and its workflow chosen, with the skills a phase gave it, and a
// handoff after it leaves them be; a fork of the lead's conversation has the lead's list as it stood at
// the fork. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { ApprovalAsk, ApprovalsPort, RuleFiring } from "../../src/contract";
import { type Answer, gate, type Reply } from "../../src/testing/rig";
import { request, type Stage, stage, textOf, USER } from "./support";
import { said } from "../loop/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A rule that reminds `agent` of its steps at `at` (after each of its messages; at the start of its run, which a fork's has) while its list holds one open. */
const STEPS = (agent: string, at: "after-message" | "run-start"): string => `---\ndescription: Fixture - the agent has steps open.\nagents: [${agent}]\nat: ${at}\nfact: todo.open > 0\nrepeat: always\n---\nFixture reminder: steps are open.\n`;
const TIDES_BODY = "Fixture body of fixture-tides: the spring tide runs high.";
const TIDES = `---\nname: fixture-tides\ndescription: Fixture - load it when the tide matters.\n---\n${TIDES_BODY}\n`;
const LEDGER_DAY = "---\nwhen: a day of the ledger\nphases:\n  open: { line: Open the ledger., skills: [fixture-tides] }\n  close: Close the ledger.\n---\n\nFixture ledger day.\n";

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, callId: string): { text: string; error: boolean } {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined && found.role === "toolResult") return { text: textOf(found), error: found.isError };
  }
  return { text: "", error: false };
}

test("a job's run taken up after a restart finds its todo list as it stood and its workflow chosen with the skills its phase gave, and a handoff after it leaves both", async () => {
  const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo, workflow, skill_load, window]\n---\nFixture keeper: you keep the books.\n";
  const told: ApprovalAsk[] = [];
  const approvals: ApprovalsPort = {
    permission: async (_scope, lane) => (lane === "engine" ? "confirm" : "auto"),
    asked: async (_scope, ask) => void told.push(ask),
    settled: async () => undefined,
  };
  const s = (open = await stage({
    durable: true,
    approvals,
    files: { ".agents/keeper.md": KEEPER.replace("tools: [todo,", "tools: [ledger_open, todo,"), ".rules/keeper-steps.md": STEPS("keeper", "after-message"), ".skills/fixture-tides/SKILL.md": TIDES, ".workflows/ledger-day.md": LEDGER_DAY },
    tools: { ledger_open: { tier: "write", lane: "engine", family: "money", description: "Fixture: opens a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async () => said("Ledger opened.") } },
    answers: [
      { pieces: [{ call: "todo", args: { items: [{ text: "Open the ledger." }, { text: "Close the ledger." }] }, id: "t-1" }, { call: "workflow", args: { name: "ledger-day" }, id: "w-1" }] },
      { pieces: [{ call: "workflow", args: { phase: "open" }, id: "w-2" }, { call: "ledger_open", args: { holder: "Mira" }, id: "own-1" }] },
      { pieces: [{ call: "workflow", args: { phase: "close" }, id: "w-3" }, { call: "skill_load", args: { name: "fixture-tides" }, id: "k-1" }] },
      { pieces: [{ call: "window", args: { handoff: { note: "Fixture note: the ledger is open." } }, id: "h-1" }] },
      { pieces: [{ call: "workflow", args: { phase: "close" }, id: "w-4" }] },
      { pieces: [{ text: "Fixture: the ledger is open." }] },
    ],
  }));
  await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: open the ledger." });
  // The call waiting on the owner's word has landed: the process is restarted, and the job taken up.
  while (told.length === 0 || (await s.harness.jobs.list({ user: USER })).jobs[0]?.state !== "running") await s.clock.idle();
  await s.clock.idle();
  const before = s.trace.of("rule_fired").length;
  const harness = await s.restart(true);
  await harness.jobs.list({ user: USER });
  while (told.length < 2) await s.clock.idle();
  await harness.approvals.answer(USER, told.at(-1)!.id, { go: true });
  while (!["done", "failed", "cancelled"].includes((await harness.jobs.list({ user: USER })).jobs[0]?.state ?? "")) await s.clock.idle();

  expect((await harness.jobs.list({ user: USER })).jobs[0]?.state).toBe("done");
  // The workflow chosen before the restart is followed after it, and after the handoff; the skill its phase gave stands before the keeper.
  for (const id of ["w-3", "w-4"]) expect(answerTo(s, id)).toMatchObject({ error: false, text: expect.stringContaining("Close the ledger.") });
  expect(answerTo(s, "k-1").text).not.toContain(TIDES_BODY);
  // Its list stands open after the restart and after the handoff: the reminder is given after the message whose call waited across the restart, and after each of the three after it.
  const after = s.trace.of("rule_fired").slice(before).filter((record) => record.event.firing.rule === "keeper-steps");
  expect(after.length).toBe(4);
});

test("a fork of the lead's conversation has the lead's todo list as it stood at the fork", async () => {
  const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [todo, task, tide_table]\n---\nFixture chief: you run the turn.\n";
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".rules/chief-steps.md": STEPS("chief", "run-start") },
    tools: { tide_table: { tier: "read", description: "Fixture: gives the tide table.", run: async () => said("High water at six.") } },
    answers: [
      { pieces: [{ call: "todo", args: { items: [{ text: "Read the north shore." }] }, id: "t-1" }] },
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture piece: the north shore.", fork: true }] }, id: "p-1" }] },
      // The fork reads the tide table, then answers.
      (sent) => (textOf(sent.messages.at(-1)!).includes("High water") ? { pieces: [{ text: "North: high water at six." }] } : { pieces: [{ call: "tide_table", args: {}, id: "c-1" }] }),
      (sent) => (textOf(sent.messages.at(-1)!).includes("High water") ? { pieces: [{ text: "North: high water at six." }] } : { pieces: [{ call: "tide_table", args: {}, id: "c-1" }] }),
      { pieces: [{ text: "<reply>High water at six on the north shore.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  // The fork's run started with the reminder: its list held the lead's open step.
  const forks = s.told.filter((told) => told.kind === "ruleFired").map((told) => told.payload as RuleFiring).filter((firing) => firing.rule === "chief-steps" && firing.agent.parent !== undefined);
  expect(forks.length).toBe(1);
});

/** The ids of the calls a request's messages hold. */
const called = (messages: readonly Message[]): string[] => messages.flatMap((message) => (message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])) : []));

for (const [how, ends] of [
  ["stopped", "stop"],
  ["failed", "fail"],
  ["cut by a restart", "restart"],
] as const) {
  test(`a turn ${how} and gone on with reads the todo list, the workflow and the skills its phase gave as its earlier run left them; a new turn begins with none`, async () => {
    const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [todo, workflow, skill_load, tide_hold]\n---\nFixture chief: you run the turn.\n";
    const held = gate();
    let turn = "t1";
    // Words in the shape of a provider's refusal, which ends the run at once.
    const refused: Answer = { pieces: [{ thinking: "Fixture thought." }], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };
    const route = (sent: { messages: Message[] }): Reply => {
      const done = called(sent.messages);
      if (turn === "t2") return done.includes("n-1") ? { pieces: [{ text: "<reply>A new tide.</reply>" }] } : { pieces: [{ call: "workflow", args: { phase: "close" }, id: "n-1" }] };
      if (!done.includes("a-1")) return { pieces: [{ call: "todo", args: { items: [{ text: "Open the ledger." }] }, id: "a-1" }, { call: "workflow", args: { name: "ledger-day", phase: "open" }, id: "w-1" }] };
      if (!done.includes("h-1") && ends !== "fail") return { pieces: [{ call: "tide_hold", args: {}, id: "h-1" }] };
      if (ends === "fail" && !done.includes("r-1") && s.model.requests.filter((one) => called(one.messages).includes("a-1")).length === 1) return refused;
      if (!done.includes("r-1")) return { pieces: [{ call: "workflow", args: { phase: "close" }, id: "r-1" }, { call: "skill_load", args: { name: "fixture-tides" }, id: "k-1" }] };
      return { pieces: [{ text: "<reply>The ledger is closed.</reply>" }] };
    };
    const s: Stage = (open = await stage({
      durable: true,
      config: "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n",
      files: { ".agents/chief.md": CHIEF, ".rules/chief-steps.md": STEPS("chief", "after-message"), ".skills/fixture-tides/SKILL.md": TIDES, ".workflows/ledger-day.md": LEDGER_DAY },
      tools: { tide_hold: { tier: "read", description: "Fixture: waits on the tide.", run: async () => (await held.opened, said("Tide.")) } },
      answers: Array(12).fill(route),
    }));
    const stop = new AbortController();
    const first = s.turn(request("t1", { lead: "chief" }), undefined, stop.signal);
    if (ends !== "fail") await s.trace.seen((record) => record.event.kind === "tool_started" && record.event.tool === "tide_hold");
    if (ends === "stop") stop.abort();
    if (ends === "restart") {
      await s.restart(true);
      held.open();
    }
    const ended = (await first).outcome.status;
    expect(ended).not.toBe("released");
    held.open();
    const before = s.trace.records.length;
    const again = await s.turn(request("t1", { lead: "chief", resume: {} }));
    expect(again.outcome.status).toBe("released");
    // The earlier run's list holds an open step: the reminder is given after the message of the run gone on with. A run the close left parked is taken up whole (task 4.89): the round its cut call was in ends in the run gone on with, and is followed by the reminder as any round is.
    const firedAgain = s.trace.records.slice(before).filter((record) => record.event.kind === "rule_fired" && (record.event.firing as RuleFiring).rule === "chief-steps");
    expect(firedAgain.length).toBe(ends === "restart" ? 2 : 1);
    // Its workflow is followed, and the skill its phase gave stands before the lead.
    expect(answerTo(s, "r-1")).toMatchObject({ error: false, text: expect.stringContaining("Close the ledger.") });
    expect(answerTo(s, "k-1").text).not.toContain(TIDES_BODY);
    // A new turn of the session begins with no list and no workflow.
    turn = "t2";
    const fresh = s.trace.records.length;
    expect((await s.turn(request("t2", { lead: "chief" }))).outcome.status).toBe("released");
    expect(answerTo(s, "n-1").error).toBe(true);
    expect(s.trace.records.slice(fresh).filter((record) => record.event.kind === "rule_fired")).toEqual([]);
  });
}
