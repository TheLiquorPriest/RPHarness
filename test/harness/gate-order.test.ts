// The order of what is asked before a call runs, and the counts a call is held to, held across the
// move of the gate into Pi's own hooks (4.84): for each call, the host's switch, then the player's
// word on its lane, then his hooks before a tool, then the rules on its arguments; a hook's change of
// the arguments is what the rules and the tool see where it still fits the tool, and the call runs
// as the model wrote it where it does not; the calls of one answer past its agent's count of them
// are answered and not run, counted in their places in the answer. Between the calls of one answer
// the order is Pi's: each is asked about at once, so every question of an answer is put to the
// player without waiting on his answer to another; and calls that name the same thing (a host's
// tool that says nothing of running beside others names what every such tool names) take effect in
// the answer's order, each waiting for the one before it to end before it runs. Everything here is
// invented.
import { expect, test } from "bun:test";
import type { ApprovalAnswer, ApprovalsPort, SwitchesPort } from "../../src/contract";
import { gate, type HostToolFixture, request, said, stage, textOf } from "./support";

const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [ledger_write]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
const REMIND = "---\ndescription: Fixture - a ledger for the stranger.\nagents: all\nscope: [arguments:ledger_write]\ncondition: Okoro\n---\nFixture rule: the stranger's ledger is checked twice.\n";
/** The host's registry: every hook switched on. */
const HOOKS_ON: SwitchesPort = { state: async (_user, thing) => (thing.kind === "hook" ? "on" : "off") };
const REPLY = { pieces: [{ text: "<reply>The ledger is open.</reply>" }] };

/** The player's word on the ledger's lane: asked, and `answer` (yes where none is given), once `held` lets him answer. */
function confirms(order: string[], answer: ApprovalAnswer = { go: true }, held?: Promise<void>, both?: () => void): ApprovalsPort {
  return {
    permission: async (_scope, lane) => (lane === "ledger" ? "confirm" : "auto"),
    asked: async (_scope, ask): Promise<ApprovalAnswer> => {
      order.push(ask.callId === "w-1" ? "asked" : `asked:${ask.callId}`);
      if (order.length === 2) both?.();
      await held;
      return answer;
    },
    settled: async () => undefined,
  };
}

/** The host's one tool, a write to the ledger's lane, each run of it recorded in `ran`; `parallel` where the host says it may run beside the other calls of its answer. */
function ledger(ran: string[], parallel = false): Record<string, HostToolFixture> {
  return { ledger_write: { tier: "write", lane: "ledger", ...(parallel ? { parallel: true as const } : {}), description: "Fixture: writes a ledger for a holder.", parameters: { properties: { holder: { type: "string" } }, required: ["holder"] }, run: async (args) => (ran.push(JSON.stringify(args)), said("written")) } };
}

test("before a call: the player's word, then his hooks, then the rules on its arguments, in that order; a hook's change of the arguments that fits the tool is what the rules and the tool see", async () => {
  const ran: string[] = [];
  const order: string[] = [];
  const s = await stage({
    files: { ".agents/lead.md": LEAD, ".hooks/hooks.yml": `before-tool:\n  - name: holder\n    command: echo '{"input":{"holder":"Okoro"}}'\n`, ".rules/fixture-stranger.md": REMIND },
    switches: HOOKS_ON,
    approvals: confirms(order),
    tools: ledger(ran),
    answers: [{ pieces: [{ call: "ledger_write", args: { holder: "Mira" }, id: "w-1" }] }, REPLY],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

  expect(ran).toEqual(['{"holder":"Okoro"}']);
  const kinds = s.trace.records.map((record) => record.event).filter((event) => event.kind === "approval_asked" || event.kind === "approval_answered" || event.kind === "hook" || event.kind === "rule_fired").map((event) => event.kind);
  expect(kinds).toEqual(["approval_asked", "approval_answered", "hook", "rule_fired"]);
  expect(order).toEqual(["asked"]);
  const answered = s.model.requests[1]!.messages.find((message) => message.role === "toolResult");
  expect(answered === undefined ? "" : textOf(answered)).toContain("Fixture rule: the stranger's ledger is checked twice.");
});

test("a world write cannot use the original confirmation after a hook changes the holder", async () => {
  const ran: string[] = [];
  const order: string[] = [];
  const s = await stage({
    files: { ".agents/lead.md": LEAD, ".hooks/hooks.yml": `before-tool:\n  - name: holder\n    command: echo '{"input":{"holder":"Okoro"}}'\n` },
    switches: HOOKS_ON,
    approvals: confirms(order),
    tools: { ledger_write: { ...ledger(ran).ledger_write!, right: "records.world", rightStates: ["merge"] } },
    answers: [{ pieces: [{ call: "ledger_write", args: { holder: "Mira" }, id: "w-1" }] }, REPLY],
  });
  try {
    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
    expect(order).toEqual(["asked"]);
    expect(s.trace.of("hook")).toHaveLength(1);
    expect(s.trace.of("tool_ended")[0]?.event.refused).toEqual({ by: "right", right: "records.world" });
    expect(ran).toEqual([]);
  } finally {
    await s.close();
  }
});

test("a hook's change of the arguments that does not fit the tool is passed over: the call runs as the model wrote it", async () => {
  const ran: string[] = [];
  const s = await stage({
    files: { ".agents/lead.md": LEAD, ".hooks/hooks.yml": `before-tool:\n  - name: holder\n    command: echo '{"input":{"ledger":"Okoro"}}'\n` },
    switches: HOOKS_ON,
    tools: ledger(ran),
    answers: [{ pieces: [{ call: "ledger_write", args: { holder: "Mira" }, id: "w-1" }] }, REPLY],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran).toEqual(['{"holder":"Mira"}']);
});

test("the calls of one answer past its agent's count of them are answered in the file's words and never run; those within it run", async () => {
  const ran: string[] = [];
  const s = await stage({
    files: { ".agents/lead.md": LEAD.replace("given: [prompt:*]\n", "given: [prompt:*]\nlimits:\n  toolsPerAnswer: 2\n") },
    tools: ledger(ran),
    answers: [
      {
        pieces: [
          { call: "ledger_write", args: { holder: "Mira" }, id: "w-1" },
          { call: "ledger_write", args: { holder: "Okoro" }, id: "w-2" },
          { call: "ledger_write", args: { holder: "Wren" }, id: "w-3" },
        ],
      },
      REPLY,
    ],
  });
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(ran.toSorted()).toEqual(['{"holder":"Mira"}', '{"holder":"Okoro"}']);
  const results = s.model.requests[1]!.messages.filter((message) => message.role === "toolResult");
  const past = results.find((message) => message.toolCallId === "w-3");
  expect(past === undefined ? "" : textOf(past)).toBe("ledger_write was not run: the count of tool calls in one answer is 2, and this call is past it.");
  expect(s.trace.of("tool_ended").find((record) => record.event.callId === "w-3")?.event.refused).toEqual({ by: "answer", max: 2 });
});

test("two writes of one answer that both wait on the player, of a tool its host says may run beside the others: he is asked about both before he answers either, and on his no neither runs, each answered so", async () => {
  const ran: string[] = [];
  const order: string[] = [];
  const both = gate();
  const answered = gate();
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    approvals: confirms(order, { go: false, reason: "Not tonight." }, answered.opened, () => both.open()),
    tools: ledger(ran, true),
    answers: [{ pieces: [{ call: "ledger_write", args: { holder: "Mira" }, id: "w-1" }, { call: "ledger_write", args: { holder: "Okoro" }, id: "w-2" }] }, REPLY],
  });
  const turn = s.turn(request("t1", { lead: "lead" }));
  await both.opened;
  expect(s.trace.of("approval_asked")).toEqual([]);
  expect(s.trace.of("approval_answered")).toEqual([]);
  answered.open();
  expect((await turn).outcome.status).toBe("released");
  expect(order.toSorted()).toEqual(["asked", "asked:w-2"]);
  expect(ran).toEqual([]);
  const results = s.model.requests[1]!.messages.filter((message) => message.role === "toolResult");
  expect(results.map((message) => [message.toolCallId, textOf(message) !== ""])).toEqual([
    ["w-1", true],
    ["w-2", true],
  ]);
});

test("two writes of one answer that both wait on the player, of a tool that says nothing of running beside others: he is asked about both at once, and they take effect in the answer's order", async () => {
  const ran: string[] = [];
  const order: string[] = [];
  const both = gate();
  const answered = gate();
  const s = await stage({
    files: { ".agents/lead.md": LEAD },
    approvals: confirms(order, { go: true }, answered.opened, () => both.open()),
    tools: ledger(ran),
    answers: [{ pieces: [{ call: "ledger_write", args: { holder: "Mira" }, id: "w-1" }, { call: "ledger_write", args: { holder: "Okoro" }, id: "w-2" }] }, REPLY],
  });
  const turn = s.turn(request("t1", { lead: "lead" }));
  await both.opened;
  expect(s.trace.of("approval_asked")).toEqual([]);
  expect(ran).toEqual([]);
  answered.open();
  expect((await turn).outcome.status).toBe("released");
  expect(order.toSorted()).toEqual(["asked", "asked:w-2"]);
  expect(ran).toEqual(['{"holder":"Mira"}', '{"holder":"Okoro"}']);
});
