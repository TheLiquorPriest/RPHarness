// The lead's call at the moment before compaction (§11: "the Author gets one call with the rule's
// text", so it can save what it wants kept, "before anything is summarized"). It comes only when a
// summary can follow. The turn's one reply goes out from the turn's own work (§10.7), never from that
// call: its reply tools are answered with a line of `tool-notices.md`, and what it writes is shown
// nowhere, in the tag form and the two-step form alike. It is one model call, as the user's setting
// says, so it cannot spend the turn.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { TurnOutcome } from "../../src/contract";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import type { Answer } from "../../src/testing/rig";
import { type RecordedRequest, type Stage, stage, textOf, USER } from "../harness/support";
import { play, played, S1, SAVE, SAVE_RULE, SAVE_TEXT, said, TIDE, turn } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEP_TWO = "compaction:\n  keepTurns: 2\n";
const READ_TIDE = { pieces: [{ call: "file_read", args: { path: "persistent-workspace/tide.md" } }] };

/** RPH's own tool notices with the line a reply tool called before the turn's own work was once answered with, in fixture words: the code no longer asks for it, so no answer may carry it. */
async function notices(): Promise<string> {
  const shipped = await Bun.file(join(SHIPPED_GUIDANCE, ".prompts", "tool-notices.md")).text();
  return `${shipped.trimEnd()}\nnot_now: Fixture: {{tool}} waits for the turn's own work.\n`;
}

/** What the reply tools answered in a turn, in order: the tool, its text, whether it failed. */
function replyTools(s: Stage, turnId: string): [string, string, boolean][] {
  return s.trace
    .of("tool_ended")
    .filter((record) => record.scope.turn === turnId && (record.event.tool === "write_reply" || record.event.tool === "reply_release"))
    .map((record) => [record.event.tool, record.event.result.content.map((part) => (part.type === "text" ? part.text : "")).join(""), record.event.result.error === true]);
}

test("in the tag form, both reply tools run in the call before compaction as in any call: the file it releases is the turn's one reply, the reply it writes in tags is shown nowhere, and the turn goes on", async () => {
  const s = (open = await stage({
    config: KEEP_TWO,
    files: { [SAVE_RULE]: SAVE, [TIDE]: "High water at nine.\n", ".prompts/tool-notices.md": await notices() },
    answers: [
      played(1),
      played(2),
      played(3),
      { pieces: [{ text: "<reply>Fixture: a reply written before compaction.</reply>" }, { call: "write_reply", args: { brief: "Fixture brief." } }, { call: "reply_release", args: { path: "persistent-workspace/tide.md" } }] },
      said("Fixture summary."),
      played(4),
      said("Fixture: the reply went out already."),
    ],
  }));
  await play(s, ["t1", "t2", "t3"]);
  await s.harness.sessions!.compact(S1);
  const { outcome, sink } = await s.turn(turn("t4", { parent: "t3" }));

  expect(outcome).toMatchObject({ status: "released", form: "file", reply: "High water at nine.\n" });
  expect(sink.text).toBe("High water at nine.\n");
  // Both ran, neither answered with the line for a call before the turn's own work; the stage has no writer, which write_reply says.
  const ran = replyTools(s, "t4").sort(([a], [b]) => a.localeCompare(b));
  expect(ran.map(([tool, , failed]) => [tool, failed])).toEqual([
    ["reply_release", false],
    ["write_reply", true],
  ]);
  expect(ran.some(([, text]) => text.includes("waits for the turn's own work"))).toBe(false);
  // One release in the turn, in the call before compaction; the turn's own work goes on after the compaction.
  const kinds = s.trace.records.filter((record) => record.scope.turn === "t4").map((record) => record.event.kind);
  expect(kinds.filter((kind) => kind === "released")).toHaveLength(1);
  expect(kinds.indexOf("released")).toBeLessThan(kinds.indexOf("compacted"));
  expect(kinds.indexOf("compacted")).toBeLessThan(kinds.lastIndexOf("call_started"));
});

test("in the two-step form, what the lead writes in the call before compaction is shown nowhere, and the turn's own work gives the reply", async () => {
  const s = (open = await stage({
    config: `reply:\n  form: two-step\n${KEEP_TWO}`,
    files: { [SAVE_RULE]: SAVE, [TIDE]: "High water at nine.\n" },
    answers: [READ_TIDE, said("Reply 1."), READ_TIDE, said("Reply 2."), READ_TIDE, said("Reply 3."), said("Fixture: the saving call's own words."), said("Fixture summary."), said("Reply 4.")],
  }));
  await play(s, ["t1", "t2", "t3"]);
  await s.harness.sessions!.compact(S1);
  const { outcome, sink } = await s.turn(turn("t4", { parent: "t3" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Reply 4." });
  expect(sink.text).toBe("Reply 4.");
  expect(s.trace.of("compacted").map((record) => record.scope.turn)).toEqual(["t4"]);
});

/**
 * t1 to t3, then t4 after a compaction the host asked for, under `config` (which keeps two turns),
 * every request answered by what it is: the call before compaction calls a tool every time it is
 * asked; the summary call (the one with no tools) summarizes; the lead's own work plays its turn.
 */
async function saving(config: string): Promise<{ s: Stage; outcome: TurnOutcome; saves: number }> {
  let lead = 0;
  const saves = (req: RecordedRequest): boolean => req.messages.some((message) => textOf(message).includes(SAVE_TEXT));
  const respond = (req: RecordedRequest) => (saves(req) ? READ_TIDE : req.tools.length === 0 ? said("Fixture summary.") : played((lead += 1)));
  const s = (open = await stage({ config, files: { [SAVE_RULE]: SAVE, [TIDE]: "High water at nine.\n" }, answers: Array.from({ length: 16 }, () => respond) }));
  await play(s, ["t1", "t2", "t3"]);
  await s.harness.sessions!.compact(S1);
  const { outcome } = await s.turn(turn("t4", { parent: "t3" }));
  return { s, outcome, saves: s.model.requests.filter(saves).length };
}

test("the call before compaction is one model call, whose tools run: it cannot spend the turn's calls, and the turn still answers", async () => {
  const { s, outcome, saves } = await saving(`limits:\n  turn:\n    calls: 4\n${KEEP_TWO}`);
  expect(outcome).toMatchObject({ status: "released", reply: "Reply 4." });
  expect(saves).toBe(1);
  expect(s.trace.of("tool_ended").filter((record) => record.scope.turn === "t4" && record.event.tool === "file_read")).toHaveLength(1);
  expect(s.trace.of("compacted").map((record) => record.scope.turn)).toEqual(["t4"]);
});

test("the user's setting gives the call before compaction more model calls", async () => {
  const { outcome, saves } = await saving("compaction:\n  keepTurns: 2\n  saveCalls: 3\n");
  expect(outcome).toMatchObject({ status: "released", reply: "Reply 4." });
  expect(saves).toBe(3);
});

/** Every first call is past the reserve (the scripted model's window is 64,000 tokens). */
const TIGHT = "compaction:\n  reserveTokens: 63999\n  keepTurns: 2\n";

/** Plays t1 to t5 under the save rule; each turn's whole work is one model call, none of them a call before compaction. */
async function noCallBeforeCompaction(files: Record<string, string>, answer: (n: number) => Answer): Promise<void> {
  const s = (open = await stage({ config: TIGHT, files: { [SAVE_RULE]: SAVE, ...files }, answers: [1, 2, 3, 4, 5].map(answer) }));
  await play(s, ["t1", "t2", "t3", "t4", "t5"]);
  expect(s.model.requests).toHaveLength(5);
  expect(s.model.requests.filter((req) => req.messages.some((message) => textOf(message).includes(SAVE_TEXT)))).toEqual([]);
  expect(s.trace.of("rule_fired").filter((record) => record.event.firing.action === "call")).toEqual([]);
  expect(s.trace.of("compacted")).toEqual([]);
}

test("with the compaction part emptied, no summary can follow, and the moment before compaction never comes", async () => {
  await noCallBeforeCompaction({ ".prompts/compaction.md": "---\ndescription: Fixture - emptied.\n---\n" }, played);
});

test("with nothing carried from the turns a compaction would summarize, the moment before compaction never comes", async () => {
  await noCallBeforeCompaction({}, (n) => said(`<reply>Reply ${n}.</reply>`));
});

test("a call before compaction in the middle of the lead's work counts as the save's alone: the lead's own calls count once in the day and in the lead's operation", async () => {
  const s = (open = await stage({
    config: TIGHT,
    files: { [SAVE_RULE]: SAVE, [TIDE]: "Fixture tide: high water at six." },
    answers: [
      { ...READ_TIDE, usage: { input: 1_000, output: 10 } },
      { ...READ_TIDE, usage: { input: 1_200, output: 10 } },
      { pieces: [{ text: "Saved." }], usage: { input: 200, output: 5 } },
      { pieces: [{ text: "Fixture summary: the tide was read." }], usage: { input: 300, output: 20 } },
      { pieces: [{ text: "<reply>High water at six.</reply>" }], usage: { input: 400, output: 30 } },
    ],
  }));

  const { outcome } = await s.turn(turn("t1"));

  expect(outcome).toMatchObject({ status: "released", reply: "High water at six." });
  // The save ran in the middle of the lead's work, under the lead's own handle.
  const lead = s.trace.of("agent_started").filter((record) => record.event.operation === "lead")[0]!.agent!.id;
  expect(s.trace.records.filter((record) => record.agent?.id === lead && (record.event.kind === "agent_started" || record.event.kind === "agent_ended")).map((record) => (record.event.kind === "agent_started" ? `started:${record.event.operation}` : "ended"))).toEqual(["started:lead", "started:save", "ended", "ended"]);
  const used = (input: number, output: number, calls = 1) => ({ calls, input, cacheRead: 0, cacheWrite: 0, output });
  const run = await s.harness.usage.run(USER, s.trace.of("run_started")[0]!.run);
  expect(Object.fromEntries((run?.operations ?? []).map(({ operation, usage }) => [operation, usage]))).toEqual({ lead: used(2_600, 50, 3), save: used(200, 5), compaction: used(300, 20) });
  expect(await s.harness.usage.day(USER)).toEqual(used(3_100, 75, 5));
});
