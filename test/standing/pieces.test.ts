// What the coming change to how the harness runs a standing session can break, written before it (the
// patch's design, 4.01 sections 2.2 and 12.5; its means, sections 1.1, 1.2 and 5.8): the count of
// agents at work at once in a chat holds across every run of it, so pieces woken by a turn, a job and
// the user's own words take places in one line; the turn's reply is reached and released, once, from a
// piece of a standing session (a lead whose definition stands) and not from an agent of the turn's own
// run, and that session's next turn goes on from its work; and words said to one session while it is
// at work and after its piece ended are laid before it in the order they were said, its pieces one at
// a time; and the user's own words reach a session in a process that has played no turn, as they do
// after a restart. Every name and text is invented.
import { expect, test } from "bun:test";
import { type Gate, gate, type RecordedRequest } from "../../src/testing/rig";
import { CHAT, request, type Stage, stage, USER } from "../harness/support";
import { all, inboxHeadings, whose } from "./support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";

/** A standing definition of a fixture: its name, and the words its requests are known by. */
function standing(name: string): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: []\n---\nFixture ${name}: you keep your post.\n`;
}

/** Whether `s` has a session `key` at work (its piece begun, whether or not its agent has a place yet). */
async function atWork(s: Stage, key: string): Promise<boolean> {
  return (await s.harness.sessions.standing(USER, CHAT)).some((view) => view.key === key && view.state !== "idle");
}

test("the chat's count of agents at work at once holds across its runs: pieces woken by a turn, by a job and by the user's own words take places in one line, and the third waits until one of the first two ends", async () => {
  const held: Record<string, Gate> = { watch: gate(), keeper: gate(), scout: gate() };
  const asked: Record<string, number> = { watch: 0, keeper: 0, scout: 0 };
  let chief = 0;
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/watch.md": standing("watch"), ".agents/keeper.md": standing("keeper"), ".agents/scout.md": standing("scout"), "config.yml": "limits:\n  chat:\n    agentsAtOnce: 2\n" },
    answers: Array(12).fill((r: RecordedRequest) => {
      const system = whose(r);
      for (const name of ["watch", "keeper", "scout"]) {
        if (!system.includes(`Fixture ${name}:`)) continue;
        asked[name] = (asked[name] ?? 0) + 1;
        return { pieces: [{ hold: held[name]! }, { text: `Fixture ${name}: all is quiet.` }] };
      }
      chief += 1;
      return chief === 1 ? { pieces: [{ call: "say", args: { to: "@watch", text: "Fixture words: watch the shore." }, id: "s-1" }] } : { pieces: [{ text: "<reply>Fixture reply: the watch is set.</reply>" }] };
    }),
  });
  // A call reaches the model through pi-ai's models a few turns after it starts: the model has it once its script was asked.
  const reachedModel = async (name: string): Promise<void> => {
    await s.trace.seen((record) => record.agent?.key === name && record.event.kind === "call_started");
    await s.model.received((r) => whose(r).includes(`Fixture ${name}:`));
  };

  // A turn's lead wakes the watch and does not wait on it.
  const turn = s.turn(request("t1", { lead: "chief" }));
  await reachedModel("watch");
  // A job of the keeper, which stands, is the keeper's piece.
  const job = await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture brief: count the boats." });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  await reachedModel("keeper");
  // The user's own words wake the scout: its piece is begun, and waits for a place.
  expect(await s.harness.live.tell(USER, CHAT, "@scout", "Fixture words: walk the cliff path.")).toBe("woken");
  // Real time on purpose: that the scout's agent is not asked is shown by nothing it does, and a piece with a place reaches its model through the seat's disk in a few milliseconds.
  await Bun.sleep(50);
  expect(await atWork(s, "scout")).toBe(true);
  expect(asked).toEqual({ watch: 1, keeper: 1, scout: 0 });

  // The watch's piece ends, and its place goes to the scout.
  held["watch"]!.open();
  await reachedModel("scout");
  expect(asked).toEqual({ watch: 1, keeper: 1, scout: 1 });
  held["keeper"]!.open();
  held["scout"]!.open();
  await turn;
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "scout").length === 1);
});

test.failing("the turn's reply is reached and released, once, from a piece of a lead whose definition stands, not from an agent of the turn's own run; the lead's first request of the next turn holds its work of the first (fails today: a lead runs in the turn's own run, and no piece of its session begins)", async () => {
  const lead: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": "---\nname: chief\ndescription: Fixture lead that stands.\nmodel: default\nstanding: true\ntools: []\n---\nFixture chief: you run the turn.\n" },
    answers: Array(4).fill((r: RecordedRequest) => {
      lead.push(r);
      return lead.length === 1 ? { pieces: [{ text: "Fixture note: the lamp was lit at dusk.\n<reply>Fixture reply one.</reply>" }] } : { pieces: [{ text: "<reply>Fixture reply two.</reply>" }] };
    }),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Fixture reply one." });
  const began = s.trace.of("stretch_began");
  expect(began.map((record) => [record.event.stretch.key, record.event.stretch.turn])).toEqual([["chief", "t1"]]);
  const released = s.trace.of("released");
  expect(released).toHaveLength(1);
  expect(released[0]!.run).toBe(began[0]!.run);
  expect(released[0]!.agent).toMatchObject({ key: "chief" });
  const turnRuns = s.trace.of("run_started").flatMap((record) => (record.event.run === "turn" ? [record.run] : []));
  expect(turnRuns).not.toContain(released[0]!.run);
  expect(s.told.filter((told) => told.kind === "released")).toHaveLength(1);

  await s.turn(request("t2", { lead: "chief" }));
  expect(lead).toHaveLength(2);
  expect(all(lead[1]!)).toContain("Fixture note: the lamp was lit at dusk.");
});

const FIRST = "Fixture words one: light the lamp.";
const FIRST_DONE = "Fixture keeper: the lamp is lit.";

/**
 * A stage with the keeper, which stands, whose first piece holds at its model until the test opens
 * `held`; the keeper's requests are kept. The chat has played a turn (`t0`, the lead's reply alone),
 * as the user's words to a session need; in the next (`t1`) the lead says `lead` to the keeper,
 * without waiting, and replies.
 */
async function keeperAt(lead: { text: string; wake: boolean }) {
  const held = gate();
  const keeper: RecordedRequest[] = [];
  let chief = 0;
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": CHIEF, ".agents/keeper.md": standing("keeper") },
    answers: Array(8).fill((r: RecordedRequest) => {
      if (whose(r).includes("Fixture keeper:")) {
        keeper.push(r);
        return keeper.length === 1 ? { pieces: [{ hold: held }, { text: FIRST_DONE }] } : { pieces: [{ text: "Fixture keeper: done." }] };
      }
      chief += 1;
      return chief === 2 ? { pieces: [{ call: "say", args: { to: "@keeper", text: lead.text, wake: lead.wake }, id: "s-1" }] } : { pieces: [{ text: "<reply>Fixture reply.</reply>" }] };
    }),
  });
  expect((await s.turn(request("t0", { lead: "chief" }))).outcome).toMatchObject({ status: "released" });
  return { s, held, keeper };
}

/** Each of `texts` stands in `text` after the one before it, and each of `once` stands there once. */
function inOrder(text: string, texts: readonly string[], once: readonly string[]): void {
  let from = 0;
  for (const one of texts) {
    const at = text.indexOf(one, from);
    expect({ found: one, at: at >= 0 }).toEqual({ found: one, at: true });
    from = at + one.length;
  }
  expect(once.map((one) => text.split(one).length - 1)).toEqual(once.map(() => 1));
}

/** Each piece of `key` began after the one before it ended, by their places in the trace as it came (a record's `seq` counts within its run): no two of its pieces at work at once. */
function oneAtATime(s: Stage, key: string): void {
  const { records } = s.trace;
  const began = records.filter((record) => record.event.kind === "stretch_began" && record.event.stretch.key === key);
  for (let at = 1; at < began.length; at += 1) {
    const before = records.findIndex((record) => record.event.kind === "agent_ended" && record.agent?.id === began[at - 1]!.agent?.id);
    expect(before).toBeGreaterThanOrEqual(0);
    expect(records.indexOf(began[at]!)).toBeGreaterThan(before);
  }
}

/** The line of the inbox item that lays `words` in `text`: its heading, which says who said them and when. */
function headOf(text: string, words: string): string {
  return text.slice(0, text.indexOf(words)).trimEnd().split("\n").at(-1) ?? "";
}

test("words said to a session at work, and words said after its piece ended, are laid before it in its next piece after the work of the one before, each under its kind with the time it was said: the user's words wake it, a turn's lead leaves words that do not wake while it works, and the user's words after its piece ended wake the next", async () => {
  const second = "Fixture words two: the oil is in the shed.";
  const third = "Fixture words three: trim the wick.";
  const headings = await inboxHeadings();
  const { s, held, keeper } = await keeperAt({ text: second, wake: false });

  expect(await s.harness.live.tell(USER, CHAT, "@keeper", FIRST)).toBe("woken");
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "call_started");
  await s.turn(request("t1", { lead: "chief" }));
  held.open();
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length === 1);
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", third)).toBe("woken");
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length === 2);

  expect(s.trace.of("stretch_began").filter((record) => record.event.stretch.key === "keeper")).toHaveLength(2);
  expect(keeper).toHaveLength(2);
  expect(all(keeper[0]!)).not.toContain(second);
  // Piece 2: W1 and piece 1's work, then its inbox, W3 under the words that woke it and W2, laid once, under what reached it without waking.
  inOrder(all(keeper[1]!), [FIRST, FIRST_DONE, headings.words, third, headings.payloads, second], [FIRST, FIRST_DONE, second, third]);
  for (const words of [FIRST, second, third]) expect(headOf(all(keeper[1]!), words)).toMatch(/ at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  oneAtATime(s, "keeper");
});

test("two waking words said one after the other while a session works are laid before it in the order they were said once its piece ends, and no two of its pieces are ever at work at once", async () => {
  const second = "Fixture words two: the boat is late.";
  const third = "Fixture words three: light the second lamp.";
  const { s, held, keeper } = await keeperAt({ text: second, wake: true });

  expect(await s.harness.live.tell(USER, CHAT, "@keeper", FIRST)).toBe("woken");
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "call_started");
  // The turn's lead says the second words, waking, and does not wait; then the user says the third.
  const turn = s.turn(request("t1", { lead: "chief" }));
  await s.trace.seen((record) => record.event.kind === "tool_ended" && record.event.callId === "s-1");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", third)).toBe("inbox");
  held.open();
  await turn;
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length === 2);

  expect(keeper).toHaveLength(2);
  inOrder(all(keeper[1]!), [FIRST, FIRST_DONE, second, third], [FIRST, FIRST_DONE, second, third]);
  oneAtATime(s, "keeper");
});

test("the user's own words reach a standing session, and its piece runs to its end, in a process that has played no turn", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": standing("keeper") }, answers: [{ pieces: [{ text: FIRST_DONE }] }] });

  expect(await s.harness.live.tell(USER, CHAT, "@keeper", FIRST)).toBe("woken");
  await s.trace.seen((record) => record.event.kind === "agent_ended" && record.agent?.key === "keeper");

  expect(all(s.model.requests[0]!)).toContain(FIRST);
  expect((await s.harness.sessions.standing(USER, CHAT)).find((view) => view.key === "keeper")).toMatchObject({ state: "idle", stretches: 1, last: { status: "done", words: FIRST_DONE } });
});
