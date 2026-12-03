// A talk with an agent on the seat (build 2's design, §8 S8): the user's message runs the agent in
// its thread, its answer reaching the sink as it is written; a message while it works goes into its
// work at its next call; the next message goes on from the thread's work, after a restart too; each
// message is a run of the live view's and the trace's as a talk, and the thread a talk session that
// stays open. A host with no place for databases has no talk. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { CHAT, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you answer the user about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

test("a talk runs the agent in its thread: its answer streams to the sink, a message while it works joins its work, and the next message goes on from the thread, after a restart too", async () => {
  let s: Stage;
  let steered: Promise<void> | undefined;
  const late = new WatchedSink();
  s = open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    modelAsked: async (asked) => {
      // While its first call is out, the user writes again.
      if (asked === 1) steered = s.harness.talk!(THREAD, "keeper", "Fixture: and the fog bell?", late);
    },
    answers: [
      { pieces: [{ text: "Checking the log." }, { call: "todo", args: { items: [{ text: "read the lamp log" }] } }] },
      { pieces: [{ text: "The lamp was lit at dusk; the fog bell rang twice." }] },
      { pieces: [{ text: "Yes, the keeper wrote it down." }] },
      { pieces: [{ text: "Three nights, all logged." }] },
    ],
  });
  expect(s.harness.talk).toBeDefined();

  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit last night?", first);
  await steered;
  expect(first.text).toBe("Checking the log.The lamp was lit at dusk; the fog bell rang twice.");
  expect(first.finished).toHaveLength(1);
  expect(late.text).toBe("");
  // The second request carried the message written while the first call was out.
  expect(JSON.stringify(s.model.requests[1]!.messages)).toContain("Fixture: and the fog bell?");

  const second = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: did anyone see it?", second);
  expect(second.text).toBe("Yes, the keeper wrote it down.");
  const carried = JSON.stringify(s.model.requests[2]!.messages);
  expect(carried).toContain("Fixture: was the lamp lit last night?");
  expect(carried).toContain("The lamp was lit at dusk; the fog bell rang twice.");
  expect(carried).toContain("Fixture: did anyone see it?");

  // Each message was a run of its own, a talk's, in the live view and the trace.
  const runs = s.trace.records.filter((record) => record.event.kind === "run_started");
  expect(runs.map((record) => (record.event.kind === "run_started" ? record.event.run : undefined))).toEqual(["talk", "talk"]);
  // And each ended, as a turn's run does: with no reply, its answer having ended.
  const ended = s.trace.records.flatMap((record) => (record.event.kind === "run_ended" ? [[record.run, record.event.outcome.status]] : []));
  expect(ended).toEqual(runs.map((record) => [record.run, "no-reply"]));
  const view = await s.harness.sessions.get(THREAD);
  expect(view).toMatchObject({ kind: "talk", state: "open", turns: 2 });

  // Started again, the thread goes on from its work.
  await s.restart(true);
  const third = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many nights?", third);
  expect(third.text).toBe("Three nights, all logged.");
  const after = JSON.stringify(s.model.requests[3]!.messages);
  expect(after).toContain("Fixture: was the lamp lit last night?");
  expect(after).toContain("Yes, the keeper wrote it down.");
  expect(after).toContain("Fixture: how many nights?");
});

test("a host with no place for databases has no talk", async () => {
  const s = (open = await stage({ durable: false, answers: [] }));
  expect(s.harness.talk).toBeUndefined();
});
