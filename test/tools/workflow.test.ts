// The workflow tool (§ "A workflow, as a file"): an agent chooses a workflow by its name and marks
// each phase as it enters it; a phase gives its skills whole, each once a run, and `skill_load` then
// says the skill is before the agent; each choice and each phase is traced. A name not in force, a
// phase the workflow does not list, and a phase before any workflow is chosen are answered with the
// names there are, and nothing is traced. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { TraceEvent } from "../../src/contract";
import { request, type Stage, stage, textOf } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [workflow, skill_load]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n";
const TIDES_BODY = "Fixture body of fixture-tides: the spring tide runs high.";
const TIDES = `---\nname: fixture-tides\ndescription: Fixture - load it when the tide matters.\n---\n${TIDES_BODY}\n`;
const WATCH_BODY = "Fixture night watch: keep the lamp lit until dawn.";
const WATCH = `---\nwhen: the lamp is kept through a night of weather\nphases:\n  trim: Trim the wick and fill the oil.\n  watch: { line: Watch the harbor until dawn., skills: [fixture-tides] }\n  log: { line: Write the night into the log., skills: [fixture-tides] }\n---\n${WATCH_BODY}\n`;
const FILES = { ".agents/chief.md": CHIEF, ".skills/fixture-tides/SKILL.md": TIDES, ".workflows/night-watch.md": WATCH };
const RELEASE = { pieces: [{ text: "<reply>The lamp burns on.</reply>" }] };

/** The answer a call got, as the model read it in the request after it. */
function answerTo(s: Stage, callId: string): { text: string; error: boolean } {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined && found.role === "toolResult") return { text: textOf(found), error: found.isError };
  }
  return { text: "", error: false };
}

/** The workflow records of the trace, in order, without their kind. */
function traced(s: Stage): Omit<Extract<TraceEvent, { kind: "workflow" }>, "kind">[] {
  return s.trace.records.flatMap((record) => (record.event.kind === "workflow" ? [(({ kind: _, ...rest }) => rest)(record.event)] : []));
}

test("a lead chooses a workflow and enters its phases: the body and its phases, then each phase's line, a phase's skill given whole once and skill_load saying it is before the lead; each choice and phase traced", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      { pieces: [{ call: "workflow", args: { name: "night-watch" }, id: "w-1" }] },
      { pieces: [{ call: "workflow", args: { phase: "watch" }, id: "w-2" }] },
      { pieces: [{ call: "workflow", args: { phase: "log" }, id: "w-3" }] },
      { pieces: [{ call: "skill_load", args: { name: "fixture-tides" }, id: "w-4" }] },
      RELEASE,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");

  const loaded = answerTo(s, "w-1");
  expect(loaded.error).toBe(false);
  expect(loaded.text).toContain(WATCH_BODY);
  expect(loaded.text).not.toContain("when:");
  for (const line of ["Trim the wick and fill the oil.", "Watch the harbor until dawn.", "Write the night into the log."]) expect(loaded.text).toContain(line);
  expect(loaded.text).not.toContain(TIDES_BODY);

  const watch = answerTo(s, "w-2");
  expect(watch.text).toContain("Watch the harbor until dawn.");
  expect(watch.text.split(TIDES_BODY)).toHaveLength(2);
  // The same skill named by a later phase stands before the lead already, and is not given again.
  const log = answerTo(s, "w-3");
  expect(log.text).toContain("Write the night into the log.");
  expect(log.text).not.toContain(TIDES_BODY);
  expect(answerTo(s, "w-4").text).not.toContain(TIDES_BODY);

  expect(traced(s)).toEqual([{ workflow: "night-watch", by: "chosen" }, { workflow: "night-watch", by: "chosen", phase: "watch", skills: ["fixture-tides"] }, { workflow: "night-watch", by: "chosen", phase: "log" }]);
});

test("a name and a phase in one call choose the workflow and enter the phase; a workflow named again in the run is said to be before the lead, not given again", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [{ pieces: [{ call: "workflow", args: { name: "night-watch", phase: "trim" }, id: "w-1" }] }, { pieces: [{ call: "workflow", args: { name: "night-watch" }, id: "w-2" }] }, RELEASE],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const both = answerTo(s, "w-1").text;
  expect(both).toContain(WATCH_BODY);
  expect(both).toContain("Trim the wick and fill the oil.");
  expect(answerTo(s, "w-2").text).not.toContain(WATCH_BODY);
  expect(traced(s)).toEqual([{ workflow: "night-watch", by: "chosen" }, { workflow: "night-watch", by: "chosen", phase: "trim" }, { workflow: "night-watch", by: "chosen" }]);
});

test("a phase before any workflow is chosen, a name not in force and a phase the workflow does not list are answered with the names there are, and nothing is traced", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      { pieces: [{ call: "workflow", args: { phase: "watch" }, id: "w-1" }] },
      { pieces: [{ call: "workflow", args: { name: "day-watch" }, id: "w-2" }] },
      { pieces: [{ call: "workflow", args: { name: "night-watch", phase: "sleep" }, id: "w-3" }] },
      RELEASE,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  for (const id of ["w-1", "w-2"]) {
    const said = answerTo(s, id);
    expect(said.error).toBe(true);
    expect(said.text).toContain("night-watch");
  }
  const phase = answerTo(s, "w-3");
  expect(phase.error).toBe(true);
  expect(phase.text).toContain("trim, watch, log");
  expect(traced(s)).toEqual([]);
});

test("a call that names neither a workflow nor a phase does nothing and says so, whether a workflow was chosen before it or not", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      { pieces: [{ call: "workflow", args: {}, id: "w-1" }] },
      { pieces: [{ call: "workflow", args: { name: "night-watch" }, id: "w-2" }] },
      { pieces: [{ call: "workflow", args: {}, id: "w-3" }] },
      RELEASE,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const before = answerTo(s, "w-1");
  expect(before.error).toBe(true);
  expect(before.text).toStartWith("workflow did nothing: it was given neither a workflow's name nor a phase.");
  expect(before.text.split("The workflows in force: night-watch.")).toHaveLength(2);
  expect(answerTo(s, "w-3")).toEqual(before);
});

test("the sentence about a workflow's phases is said once in each answer that has it, whether the workflow has three phases or none, and not at all where it has none", async () => {
  const QUIET = WATCH.replace(/phases:[\s\S]*?---/, "---");
  const s = (open = await stage({
    files: { ...FILES, ".workflows/quiet-hour.md": QUIET },
    answers: [
      { pieces: [{ call: "workflow", args: { name: "night-watch" }, id: "w-1" }] },
      { pieces: [{ call: "workflow", args: { name: "night-watch" }, id: "w-2" }] },
      { pieces: [{ call: "workflow", args: { name: "night-watch", phase: "sleep" }, id: "w-3" }] },
      { pieces: [{ call: "workflow", args: { name: "quiet-hour" }, id: "w-4" }] },
      { pieces: [{ call: "workflow", args: { name: "quiet-hour" }, id: "w-5" }] },
      { pieces: [{ call: "workflow", args: { name: "quiet-hour", phase: "sleep" }, id: "w-6" }] },
      RELEASE,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const times = (id: string, said: string): number => answerTo(s, id).text.split(said).length - 1;

  const listed = "Its phases, in order, are listed after them; call workflow with phase as you enter each.";
  const names = "Its phases: trim, watch, log.";
  expect(times("w-1", listed)).toBe(1);
  expect(times("w-2", names)).toBe(1);
  expect(times("w-3", names)).toBe(1);

  expect(times("w-4", "Its phases")).toBe(0);
  expect(answerTo(s, "w-4").text).toContain(QUIET.split("---\n")[2]!.trim());
  expect(times("w-5", "Its phases")).toBe(0);
  expect(times("w-6", "Its phases")).toBe(0);
  expect(times("w-6", "It names no phases.")).toBe(1);
});

test("the workflows in force are named once in each answer that names them when three are in force, and not at all when none is", async () => {
  const CALLS = [
    { pieces: [{ call: "workflow", args: { phase: "watch" }, id: "w-1" }] },
    { pieces: [{ call: "workflow", args: {}, id: "w-2" }] },
    { pieces: [{ call: "workflow", args: { name: "day-watch" }, id: "w-3" }] },
    RELEASE,
  ];
  const three = (open = await stage({ files: { ...FILES, ".workflows/quiet-hour.md": WATCH, ".workflows/dawn-call.md": WATCH }, answers: CALLS }));
  expect((await three.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const sentence = /The workflows in force: ([^.]*)\./g;
  for (const id of ["w-1", "w-2", "w-3"]) {
    const found = [...answerTo(three, id).text.matchAll(sentence)];
    expect(found).toHaveLength(1);
    expect(found[0]![1]!.split(", ").sort()).toEqual(["dawn-call", "night-watch", "quiet-hour"]);
  }
  expect(answerTo(three, "w-3").text).not.toContain("No workflow is in force.");
  await three.close();

  const none = (open = await stage({ files: { ".agents/chief.md": CHIEF }, answers: CALLS }));
  expect((await none.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  for (const id of ["w-1", "w-2", "w-3"]) expect(answerTo(none, id).text).not.toContain("The workflows in force");
  expect(answerTo(none, "w-3").text.split("No workflow is in force.")).toHaveLength(2);
});

test("the skills a phase gives, and those of it that stand before the lead already, are named once each in the lines that say so, with three of them, and not at all for a phase that names none", async () => {
  const skill = (name: string) => TIDES.replaceAll("fixture-tides", name);
  const round = WATCH.replaceAll("[fixture-tides]", "[fixture-tides, fixture-moons, fixture-winds]");
  const s = (open = await stage({
    files: { ...FILES, ".skills/fixture-moons/SKILL.md": skill("fixture-moons"), ".skills/fixture-winds/SKILL.md": skill("fixture-winds"), ".workflows/harbour-round.md": round },
    answers: [
      { pieces: [{ call: "workflow", args: { name: "harbour-round" }, id: "w-1" }] },
      { pieces: [{ call: "workflow", args: { phase: "watch" }, id: "w-2" }] },
      { pieces: [{ call: "workflow", args: { phase: "log" }, id: "w-3" }] },
      { pieces: [{ call: "workflow", args: { phase: "trim" }, id: "w-4" }] },
      RELEASE,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const three = "fixture-tides, fixture-moons, fixture-winds";
  const lines = (id: string): string[] => answerTo(s, id).text.split("\n");

  expect(lines("w-1").filter((line) => line.startsWith("- "))).toEqual(["- trim: Trim the wick and fill the oil.", `- watch: Watch the harbor until dawn. (it gives you the skills ${three} whole)`, `- log: Write the night into the log. (it gives you the skills ${three} whole)`]);
  expect(lines("w-2")).toContain(`You are in the phase watch of the workflow harbour-round: Watch the harbor until dawn. It gives you the skills ${three} whole; they follow.`);
  expect(lines("w-3")).toContain(`You are in the phase log of the workflow harbour-round: Write the night into the log. The skills ${three} are already before you.`);
  expect(lines("w-4")).toContain("You are in the phase trim of the workflow harbour-round: Trim the wick and fill the oil.");
  for (const id of ["w-3", "w-4"]) expect(answerTo(s, id).text).not.toContain("It gives you the skills");
  expect(answerTo(s, "w-4").text).not.toContain("are already before you");
});
