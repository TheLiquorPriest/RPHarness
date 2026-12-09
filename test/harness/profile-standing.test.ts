// A standing session's own profile and a job's first agent's (release 1.2.2's design, sections 4
// and 7), as the agents' own files hold them (`4.01-definitions.md`, section 8.1): a piece of a
// standing session runs in its session's section (`session.<key>.profile`, in `_all/config.yml` or the
// agent's own folder), a job's first agent in its `as.job` section, each profile a folder under
// `.profiles/`. Through a whole turn and a job on the folder host: the piece, and the job's first
// agent, run on the connection their profile names; the lead, in the general run, on its own. How the
// one order resolves each field is `runs-on.test.ts`'s. Every name and text is invented.
import { afterEach, expect, test } from "bun:test";
import { request, type Stage, stage } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const SEER = "---\nname: seer\ndescription: Fixture seer.\nmodel: default\nstanding: true\ntools: []\n---\nFixture seer: answer what you are asked.\n";
const COUNTER = "---\nname: counter\ndescription: Fixture counter.\nmodel: default\ntools: []\n---\nFixture counter: count what you are asked to.\n";
/** The three agents, and two profiles: `lamplight` puts every agent on lamp-line, `ledger` the counter on ledger-line. */
const FILES = {
  ".agents/chief.md": CHIEF,
  ".agents/seer.md": SEER,
  ".agents/counter.md": COUNTER,
  ".profiles/lamplight/profile.yml": 'name: "lamplight"\n',
  ".profiles/lamplight/_all/config.yml": 'connection: "lamp-line"\n',
  ".profiles/ledger/profile.yml": 'name: "ledger"\n',
  ".profiles/ledger/counter/config.yml": 'connection: "ledger-line"\n',
};
/** The seer on a connection of its own, and its session on `lamplight`. */
const SEER_ON_LAMPLIGHT = { ".agents/seer/config.yml": 'connection: "own-line"\n', ".agents/_all/config.yml": 'session:\n  seer:\n    profile: "lamplight"\n' };

/** The connection each agent of a definition started on, as the trace names it, in order. */
function startedOn(s: Stage, definition: string): string[] {
  return s.trace.of("agent_started").flatMap((record) => (record.event.definition === definition ? [record.event.connection] : []));
}

test("a standing session's piece runs on the connection its session's profile names, over the agent's own; the lead, in the general run, as before", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ...FILES, ...SEER_ON_LAMPLIGHT },
    answers: [{ pieces: [{ call: "say", args: { to: "@seer", text: "Fixture words: what does the lamp show?", wait: true }, id: "s-1" }] }, { pieces: [{ text: "The lamp shows the harbour." }] }, { pieces: [{ text: "<reply>The lamp shows the harbour.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(startedOn(s, "seer")).toEqual(["lamp-line"]);
  expect(startedOn(s, "chief")).toEqual(["default"]);
});

test("a job's first agent runs on the profile its `as.job` section names, and the job is counted on that connection", async () => {
  const s = (open = await stage({
    config: ["connections:", "  ledger-line:", "    jobs: { perDay: 5 }", ""].join("\n"),
    files: { ...FILES, ".agents/counter/config.yml": 'as:\n  job:\n    profile: "ledger"\n' },
    answers: [{ pieces: [{ text: "Seven bells." }] }],
  }));

  const started = await s.harness.jobs.start(request("t1").scope, { agent: "counter", brief: "Fixture brief: count the bells." });
  if ("refused" in started) throw new Error(`The job was refused: ${started.refused}`);
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");

  expect(startedOn(s, "counter")).toEqual(["ledger-line"]);
  expect(await s.harness.jobs.dayCount({ user: started.scope.user }, "ledger-line")).toMatchObject({ count: 1, max: 5 });
});

test("a stream rule that interrupts a standing session's piece reads the connection of its session's profile: set there to remind, it reminds", async () => {
  const rule = "---\ndescription: Fixture lamp-talk.\nagents: [seer]\nscope: [text]\ncondition: 'lamp shows'\n---\nFixture: say what the lamp lights.\n";
  const s = (open = await stage({
    durable: true,
    config: ["connections:", "  lamp-line:", "    rules: { interrupt: remind }", ""].join("\n"),
    files: { ...FILES, ...SEER_ON_LAMPLIGHT, ".rules/lamp-talk.md": rule },
    answers: [{ pieces: [{ call: "say", args: { to: "@seer", text: "Fixture words: what does the lamp show?", wait: true }, id: "s-1" }] }, { pieces: [{ text: "The lamp shows the harbour." }] }, { pieces: [{ text: "It lights the quay." }] }, { pieces: [{ text: "<reply>The lamp shows the harbour.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(startedOn(s, "seer")).toEqual(["lamp-line"]);
  expect(s.trace.of("rule_fired").map((record) => `${record.event.firing.rule} ${record.event.firing.action}`)).toEqual(["lamp-talk remind"]);
});

test("the lead, whose key is its definition's name, runs in the general run, on no session's profile, and a rule's stop check reads the connection it runs on", async () => {
  const rule = "---\ndescription: Fixture chief-talk.\nagents: [chief]\nscope: [text]\ncondition: 'harbour lies'\n---\nFixture: say where the harbour lies.\n";
  const s = (open = await stage({
    config: ["connections:", "  lamp-line:", "    rules: { interrupt: remind }", ""].join("\n"),
    files: { ...FILES, ".agents/_all/config.yml": 'session:\n  chief:\n    profile: "lamplight"\n', ".rules/chief-talk.md": rule },
    answers: [{ pieces: [{ text: "The harbour lies east." }] }, { pieces: [{ text: "<reply>East of the point.</reply>" }] }],
  }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(startedOn(s, "chief")).toEqual(["default"]);
  // On its own connection a rule that interrupts stops the call; the session's profile, which it does not run on, would remind.
  expect(s.trace.of("rule_fired").map((record) => `${record.event.firing.rule} ${record.event.firing.action}`)).toEqual(["chief-talk cut"]);
});
