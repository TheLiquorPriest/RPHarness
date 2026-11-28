// A rule `at: run-start` with `skills:` (series 1.2.1's design of agents, item 5): at the start of
// every run of an agent it names (the lead, a sub-agent, a piece of `task`, a job's agent) its body
// and then each skill's whole text, laid out by the skills part's `loaded` block, go in with the
// agent's first call, after what starts it; the opening a provider's cache holds is untouched. Its
// `fact:` is tested as `turn-start`'s is. A skill that is `when` for the agent is not listed, and the
// rule is what puts it before the agent. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { RuleFiring } from "../../src/contract";
import { request, type Stage, stage, textOf, USER } from "./support";
import { jobOf } from "../jobs/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = '---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, task, skill_load]\nskills: { "*": when }\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n';
const GM = '---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [skill_load]\nskills: { "*": when }\n---\nFixture gm: rule on what you are asked.\n';
const TIDES = "---\nname: fixture-tides\ndescription: Fixture - load it when the tide matters.\n---\nFixture body of fixture-tides: high water comes twice a day.\n";
/** Puts the tides before the chief and the GM at each of their runs, with an empty body of its own. */
const AT_START = "---\ndescription: Fixture - the tides before every run of the chief and the GM.\nagents: [chief, gm]\nat: run-start\nskills: [fixture-tides]\n---\n";
const LAID = "## The skill fixture-tides\n\nFixture body of fixture-tides: high water comes twice a day.";

function firings(s: Stage): RuleFiring[] {
  return s.told.filter((told) => told.kind === "ruleFired").map((told) => told.payload as RuleFiring);
}

/** Every message of a request after its first, the opening: what the run was started with and what came after. */
const after = (sent: { messages: readonly Message[] }): string => sent.messages.slice(1).map((message) => textOf(message)).join("\n");

test("a run-start rule with skills gives the tides whole at the start of each run it names, the lead's, a sub-agent's and a piece of task of the lead's own definition, after what starts it and outside its opening", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".skills/fixture-tides/SKILL.md": TIDES, ".rules/tides-at-start.md": AT_START },
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Fixture brief: rule on the causeway." }, id: "d-1" }] },
      { pieces: [{ text: "The causeway is under water." }] },
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Fixture piece: the north shore." }] }, id: "t-1" }] },
      { pieces: [{ text: "North: dry." }] },
      { pieces: [{ text: "<reply>The causeway is under water; the north shore is dry.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const [lead, gm, , piece] = s.model.requests;
  // No opening holds a list (every skill is when) or the skill; each first call carries the skill after what started it.
  for (const [sent, start] of [
    [lead!, "## The prompt"],
    [gm!, "Fixture brief: rule on the causeway."],
    [piece!, "Fixture piece: the north shore."],
  ] as const) {
    expect(textOf(sent.messages[0]!)).not.toContain("fixture-tides");
    const rest = after(sent);
    expect(rest.split(LAID).length - 1).toBe(1);
    expect(rest.indexOf(start)).toBeGreaterThan(-1);
    expect(rest.indexOf(start)).toBeLessThan(rest.indexOf(LAID));
  }
  expect(firings(s).filter((firing) => firing.rule === "tides-at-start").map((firing) => [firing.moment, firing.agent.definition, firing.agent.parent !== undefined, firing.action])).toEqual([
    ["run-start", "chief", false, "remind"],
    ["run-start", "gm", true, "remind"],
    ["run-start", "chief", true, "remind"],
  ]);
});

test("a run-start rule with skills and a fact gives a job's agent the tides whole with its first call while the fact holds, and one whose fact does not hold gives nothing", async () => {
  const KEEPER = '---\nname: keeper\ndescription: Fixture keeper of the tower\'s records.\nmodel: default\ntools: [todo]\nskills: { "*": when }\n---\nFixture keeper: you count what you are asked to count.\n';
  const RULE = "---\ndescription: Fixture - the tides before a keeper's run while it has nothing open.\nagents: [keeper]\nat: run-start\nfact: todo.open < 1\nskills: [fixture-tides]\n---\nFixture rule: mind the tide while you count.\n";
  const UNHELD = "---\ndescription: Fixture - the knots before a keeper's run while it has something open.\nagents: [keeper]\nat: run-start\nfact: todo.open > 0\nskills: [fixture-knots]\n---\n";
  const KNOTS = "---\nname: fixture-knots\ndescription: Fixture - load it when a rope is tied.\n---\nFixture body of fixture-knots.\n";
  const s = (open = await stage({ files: { ".agents/keeper.md": KEEPER, ".skills/fixture-tides/SKILL.md": TIDES, ".skills/fixture-knots/SKILL.md": KNOTS, ".rules/keeper-tides.md": RULE, ".rules/keeper-knots.md": UNHELD }, answers: [{ pieces: [{ text: "Seven bells." }] }] }));

  const job = jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Count the bells." }));
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));

  expect(await s.harness.jobs.get(USER, job.id)).toMatchObject({ state: "done", report: "Seven bells." });
  const sent = s.model.requests[0]!;
  expect(textOf(sent.messages[0]!)).not.toContain("fixture-tides");
  expect(after(sent)).toContain(`Fixture rule: mind the tide while you count.\n\n${LAID}`);
  expect(after(sent)).not.toContain("fixture-knots");
  // A job's firings are in the trace: no turn tells the host of them.
  expect(s.trace.of("rule_fired").map((record) => [record.event.firing.rule, record.event.firing.moment, record.event.firing.agent.definition, record.event.firing.fact?.name])).toEqual([["keeper-tides", "run-start", "keeper", "todo.open"]]);
});
