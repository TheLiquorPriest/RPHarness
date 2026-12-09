// An orderly stop of RPH (its `close`, as an update of the application stops it) leaves the runs at
// work where they stand, as a restart does, never stopped (task 4.89, the lead's ruling): a turn's,
// a talk's and a standing session's piece's, each in the middle of a model call. The caller of a
// turn or a talk is told the application stopped (`closed`); the harness made again over the same
// folder finds each run parked, lists it as waiting to be taken up, offers a turn's to go on with as
// parked, and takes each up whole, the cut call made again. The owner's stop of a session reaches its
// piece parked so in a database no seat has open (`LiveApi.stopSession`, which answers once it has).
// A turn the owner stopped stays stopped. Every name and text is invented.
import { expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { gate, type RecordedRequest } from "../../src/testing/rig";
import { all } from "../standing/support";
import { CHAT, request, stage, USER, WatchedSink } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you keep the lamp.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: []\n---\nFixture watch: you watch the shore.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/watch.md": WATCH };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

test("a close leaves a turn's run parked in the middle of its model call: its caller is told the application stopped, and the harness made again lists it waiting, offers it parked, and takes it up whole on resume", async () => {
  const held = gate();
  const s = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ hold: held }, { text: "<reply>Fixture: never sent.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: the lamp is lit.</reply>" }] }] });
  try {
    const turn = s.turn(request("t1", { lead: "keeper" }));
    while (s.model.requests.length === 0) await Bun.sleep(5);
    await s.restart(true);
    const { outcome, sink } = await turn;
    expect(outcome).toMatchObject({ status: "failed", released: false, error: { code: "closed" } });
    expect(sink.errors.map((error) => error.code)).toEqual(["closed"]);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "turn", scope: expect.objectContaining({ session: "s1", turn: "t1" }), wait: { on: "taken-up" } })]);
    expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", whole: true, parked: true, lead: expect.objectContaining({ definition: "keeper" }) });
    const going = await s.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(going.outcome.status).toBe("released");
    expect(going.sink.text).toContain("Fixture: the lamp is lit.");
    // The cut call is made again from the work as it stood: the empty answer pi durable kept of the call the close stopped is no answer of the agent's, and is not sent.
    expect(s.model.requests).toHaveLength(2);
    expect(s.model.requests[1]!.messages.filter((message) => message.role === "assistant")).toEqual([]);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
  } finally {
    await s.close();
  }
});

test("a close leaves a talk's run parked in the middle of its model call: its message is told the application stopped, and the thread's next message on the harness made again takes the run up", async () => {
  const held = gate();
  const s = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ hold: held }, { text: "Fixture: never sent." }] }, { pieces: [{ text: "Fixture: lit since dusk." }] }] });
  try {
    const sink = new WatchedSink();
    const talk = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", sink);
    while (s.model.requests.length === 0) await Bun.sleep(5);
    await s.restart(true);
    await talk;
    expect(sink.errors.map((error) => error.code)).toEqual(["closed"]);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "talk", wait: { on: "taken-up" } })]);
    const next = new WatchedSink();
    await s.harness.talk!(THREAD, "keeper", "Fixture: and now?", next);
    expect(next.text).toBe("Fixture: lit since dusk.");
    // The thread shows the agent's one answer: the empty answer kept of the call the close stopped is none.
    expect((await s.harness.talks!.read(THREAD)).entries.filter((entry) => entry.kind === "agent").map((entry) => entry.text)).toEqual(["Fixture: lit since dusk."]);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
  } finally {
    await s.close();
  }
});

test("a close leaves a standing session's piece parked in the middle of its model call, and the harness made again lists it waiting and takes it up at the session's next words", async () => {
  const held = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: FILES,
    answers: [
      (r: RecordedRequest) => {
        asked.push(r);
        return { pieces: [{ hold: held }, { text: "Fixture: never sent." }] };
      },
      (r: RecordedRequest) => {
        asked.push(r);
        return { pieces: [{ text: "Fixture watch: the shore is clear." }] };
      },
    ],
  });
  try {
    expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words before the close: watch the shore.")).toBe("woken");
    while (asked.length === 0) await Bun.sleep(5);
    await s.restart(true);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "stretch", agent: expect.objectContaining({ key: "watch" }), wait: { on: "taken-up" } })]);
    expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words after the close: report.")).toBe("woken");
    // The first piece's agent ended at the close, its run left; the second piece's agent takes that run up and answers.
    await s.trace.seen(() => s.trace.records.filter((record) => record.event.kind === "agent_ended" && record.agent?.key === "watch").length === 2);
    expect(asked).toHaveLength(2);
    expect(all(asked[1]!)).toContain("Fixture words before the close: watch the shore.");
    expect(all(asked[1]!)).toContain("Fixture words after the close: report.");
  } finally {
    await s.close();
  }
});

test("the owner's stop of a session whose piece a close left parked reaches it in its database, which no seat of the harness made again had open, and nothing of it waits after", async () => {
  const held = gate();
  const s = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ hold: held }, { text: "Fixture: never sent." }] }] });
  try {
    expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words before the close: watch the shore.")).toBe("woken");
    while (s.model.requests.length === 0) await Bun.sleep(5);
    await s.restart(true);
    expect(await s.harness.live.stopSession(USER, CHAT, "watch")).toBe(true);
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    expect(await s.harness.live.stopSession(USER, CHAT, "watch")).toBe(false);
    expect(await s.harness.live.stopSession(USER, CHAT, "nobody")).toBe(false);
  } finally {
    await s.close();
  }
});

test("a turn the owner stopped stays stopped at a close: it is offered to go on with as it ended, not parked", async () => {
  const held = gate();
  const s = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ hold: held }, { text: "<reply>Fixture: never sent.</reply>" }] }] });
  try {
    const stop = new AbortController();
    const turn = s.turn(request("t1", { lead: "keeper" }), undefined, stop.signal);
    while (s.model.requests.length === 0) await Bun.sleep(5);
    stop.abort();
    expect((await turn).outcome.status).toBe("stopped");
    await s.restart(true);
    expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "stopped", parked: false });
    expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
  } finally {
    await s.close();
  }
});
