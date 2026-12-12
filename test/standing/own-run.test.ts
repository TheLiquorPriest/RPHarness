// A session's piece of work is a run of its own (the patch's design, 4.01 section 2.2; its means,
// section 1.1), whoever woke it: it works on after the call that woke it and the turn's run have
// ended, with the helpers it starts; it is tagged with the turn its words were said under, and that
// turn's stop, pause and limits reach it while the turn's run is open, and not after; one piece's
// stop leaves another; the user's words name the session and turn they are said in, in a process
// that has played no turn; and every job of the chat, and every piece, takes a place in the chat's
// line, given back while it waits on a helper. Every name and text is invented.
import { expect, test } from "bun:test";
import { type Answer, type Gate, gate, type RecordedRequest } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, request, type Stage, stage, USER } from "../harness/support";
import { all, whose } from "./support";

function chief(tools: string): string {
  return `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\n---\nFixture chief: you run the turn.\n`;
}

/** A standing definition of a fixture: its name, the tools it holds, and the words its requests are known by. */
function standing(name: string, tools = ""): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: [${tools}]\n---\nFixture ${name}: you keep your post.\n`;
}

const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: []\n---\nFixture scout: walk where you are sent.\n";
const TOOLS: Record<string, HostToolFixture> = { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: the lamp is lit." }] }) } };
const NAMES = ["keeper", "watch", "scribe", "scout", "chief"] as const;
type Name = (typeof NAMES)[number];

/** Each fixture's answers in turn, by the words its definition opens with: the stage's model asked in any order. */
function by(scripts: Partial<Record<Name, Answer[]>>, asked: RecordedRequest[] = []): Answer[] {
  const next: Partial<Record<Name, number>> = {};
  const answer: Answer = (r) => {
    asked.push(r);
    const name = whom(r);
    const at = next[name] ?? 0;
    next[name] = at + 1;
    const script = scripts[name]?.[at];
    if (script === undefined) throw new Error(`Fixture ${name} was asked more than its script holds.`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

function whom(r: RecordedRequest): Name {
  const system = whose(r);
  return NAMES.find((name) => system.includes(`Fixture ${name}:`)) ?? "chief";
}

/** Waits until `key`'s agent has called its model `n` times. */
function calling(s: Stage, key: string, n = 1): Promise<unknown> {
  return s.trace.seen(() => s.trace.of("call_started").filter((record) => record.agent?.key === key).length >= n);
}

/** Waits until `key`'s agent has ended `n` times, and gives how the last ended. */
async function ended(s: Stage, key: string, n = 1): Promise<{ status: string; limit?: unknown }> {
  const of = () => s.trace.of("agent_ended").filter((record) => record.agent?.key === key);
  await s.trace.seen(() => of().length >= n);
  const last = of().at(-1)!.event;
  return { status: last.status, ...(last.limit !== undefined ? { limit: last.limit } : {}) };
}

async function atWork(s: Stage, key: string): Promise<boolean> {
  return (await s.harness.sessions.standing(USER, CHAT)).some((view) => view.key === key && view.state !== "idle");
}

function turnRun(s: Stage, turn: string): string {
  const run = s.trace.of("run_started").find((record) => record.event.run === "turn" && record.scope.turn === turn)?.run;
  if (run === undefined) throw new Error(`No run of the turn ${turn} began.`);
  return run;
}

test("a piece woken by a say that did not wait is at work after the speaker's call and the turn's run have ended, in a run of its own, and the helper it starts works and answers it", async () => {
  const held = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "delegate"), ".agents/scribe.md": SCRIBE },
    answers: by(
      {
        chief: [{ pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: trim the lamp." }, id: "s-1" }] }, { pieces: [{ text: "<reply>Fixture reply: the lamp is seen to.</reply>" }] }],
        keeper: [{ pieces: [{ hold: held }, { call: "delegate", args: { agent: "scribe", brief: "Fixture brief: light the lamp." }, id: "d-1" }] }, { pieces: [{ text: "Fixture keeper: the lamp is trimmed." }] }],
        scribe: [{ pieces: [{ text: "Fixture scribe: the lamp burns." }] }],
      },
      asked,
    ),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Fixture reply: the lamp is seen to." });
  expect(s.trace.of("tool_ended").some((record) => record.event.callId === "s-1")).toBe(true);
  await calling(s, "keeper");
  expect(await atWork(s, "keeper")).toBe(true);

  held.open();
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(asked.filter((r) => whom(r) === "scribe")).toHaveLength(1);
  expect(all(asked.filter((r) => whom(r) === "keeper")[1]!)).toContain("Fixture scribe: the lamp burns.");
  // Its run is its own, tagged with the turn, and not the turn's.
  const [began] = s.trace.of("stretch_began");
  expect(began?.event.stretch.turn).toBe("t1");
  expect(began?.run).not.toBe(turnRun(s, "t1"));
  expect(s.trace.of("run_started").filter((record) => record.event.run === "stretch").map((record) => record.run)).toEqual([began!.run]);
});

test("the turn's stop reaches a piece that the user's words woke under it, and the stop of one piece leaves another at work", async () => {
  const lead = gate();
  const held: Record<string, Gate> = { watch: gate(), keeper: gate() };
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/watch.md": standing("watch"), ".agents/keeper.md": standing("keeper") },
    answers: by({
      chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: never sent.</reply>" }] }],
      watch: [{ pieces: [{ hold: held["watch"]! }, { text: "Fixture watch: never said." }] }],
      keeper: [{ pieces: [{ hold: held["keeper"]! }, { text: "Fixture keeper: never said." }] }],
    }),
  });
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "chief" }), undefined, stop.signal);
  await calling(s, "chief");
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.")).toBe("woken");
  await calling(s, "watch");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.")).toBe("woken");
  await calling(s, "keeper");

  expect(await s.harness.live.stopSession(USER, CHAT, "keeper")).toBe(true);
  expect(await ended(s, "keeper")).toEqual({ status: "stopped" });
  expect(await atWork(s, "watch")).toBe(true);
  expect(s.trace.of("agent_ended").some((record) => record.agent?.key === "watch")).toBe(false);

  stop.abort();
  expect(await ended(s, "watch")).toEqual({ status: "stopped" });
  expect((await turn).outcome.status).toBe("stopped");
  expect(s.trace.of("stretch_began").map((record) => [record.agent?.key, record.event.stretch.turn, record.event.stretch.cause])).toEqual([
    ["watch", "t1", { owner: true }],
    ["keeper", "t1", { owner: true }],
  ]);
});

test("the turn's pause holds a piece tagged with it before its next request, and its letting go lets the piece go on", async () => {
  const lead = gate();
  const held = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by(
      {
        chief: [{ pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: trim the lamp." }, id: "s-1" }] }, { pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the lamp is seen to.</reply>" }] }],
        keeper: [{ pieces: [{ hold: held }, { call: "lamp_check", args: {}, id: "k-1" }] }, { pieces: [{ text: "Fixture keeper: the lamp is trimmed." }] }],
      },
      asked,
    ),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "keeper");
  const run = turnRun(s, "t1");
  expect(await s.harness.live.pause(USER, run)).toBe(true);

  held.open();
  // Held before its second request: the request is not made.
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "paused");
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(1);

  expect(await s.harness.live.letGo(USER, run)).toBe(true);
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(2);
  lead.open();
  expect((await turn).outcome.status).toBe("released");
});

test("while the turn's run is open, a piece tagged with it counts toward the turn's limits and is stopped at them; the turn reports only its own agents' spend", async () => {
  const lead = gate();
  const held = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "lamp_check"), "config.yml": "limits:\n  turn:\n    calls: 3\n" },
    tools: TOOLS,
    answers: by({
      chief: [{ pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: trim the lamp." }, id: "s-1" }] }, { pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the lamp is seen to.</reply>" }] }],
      keeper: [{ pieces: [{ hold: held }, { call: "lamp_check", args: {}, id: "k-1" }] }, { pieces: [{ text: "Fixture keeper: never said." }] }],
    }),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief", 2);
  await calling(s, "keeper");

  // The lead's two calls and the piece's first make the turn's three: the piece's next request is not made.
  held.open();
  expect(await ended(s, "keeper")).toEqual({ status: "limit", limit: expect.objectContaining({ limit: "calls", per: "turn", max: 3 }) });
  lead.open();
  const { outcome } = await turn;
  expect(outcome.status).toBe("released");
  expect(outcome.usage.calls).toBe(2);
});

test("a piece tagged with the turn that is at work after the turn's run has ended is held to its own limits alone, not the turn's", async () => {
  const watch = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/watch.md": standing("watch"), ".agents/keeper.md": standing("keeper", "lamp_check"), "config.yml": "limits:\n  turn:\n    calls: 2\n  chat:\n    agentsAtOnce: 1\n" },
    tools: TOOLS,
    answers: by(
      {
        chief: [{ pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: trim the lamp." }, id: "s-1" }] }, { pieces: [{ text: "<reply>Fixture reply: the lamp is seen to.</reply>" }] }],
        watch: [{ pieces: [{ hold: watch }, { text: "Fixture watch: all is quiet." }] }],
        keeper: [{ pieces: [{ call: "lamp_check", args: {}, id: "k-1" }] }, { pieces: [{ call: "lamp_check", args: {}, id: "k-2" }] }, { pieces: [{ text: "Fixture keeper: the lamp is trimmed." }] }],
      },
      asked,
    ),
  });
  // The watch holds the chat's one place, so the keeper's piece the turn wakes waits for it past the turn's end.
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.")).toBe("woken");
  await calling(s, "watch");
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", usage: { calls: 2 } });
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(0);

  watch.open();
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(3);
  expect(s.trace.of("stretch_began").find((record) => record.agent?.key === "keeper")?.event.stretch.turn).toBe("t1");
});

test("a piece is tagged with the turn its waking words were said under, though a later turn is at the chat's head when it begins", async () => {
  const first = gate();
  const later = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper") },
    answers: by({
      chief: [{ pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: the second task." }, id: "s-1" }] }, { pieces: [{ text: "<reply>Fixture reply: one.</reply>" }] }, { pieces: [{ hold: later }, { text: "<reply>Fixture reply: two.</reply>" }] }],
      keeper: [{ pieces: [{ hold: first }, { text: "Fixture keeper: the first is done." }] }, { pieces: [{ text: "Fixture keeper: the second is done." }] }],
    }),
  });
  // The keeper works on the user's words while the first turn's lead says more to it.
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: the first task.")).toBe("woken");
  await calling(s, "keeper");
  await s.turn(request("t1", { lead: "chief" }));
  const second = s.turn(request("t2", { lead: "chief", parent: "t1" }));
  await calling(s, "chief", 3);

  first.open();
  await ended(s, "keeper", 2);
  expect(s.trace.of("stretch_began").at(-1)?.event.stretch.turn).toBe("t1");
  later.open();
  await second;
});

test("the user's words said with a session and a turn, in a process that has played no turn, wake a piece tagged with that turn", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": standing("keeper") }, answers: by({ keeper: [{ pieces: [{ text: "Fixture keeper: the lamp is trimmed." }] }] }) });
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.", { session: "s1", turn: "t7" })).toBe("woken");
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(s.trace.of("stretch_began").map((record) => [record.event.stretch.turn, record.scope.turn])).toEqual([["t7", "t7"]]);
});

test("a job of the chat takes a place in the chat's line for its agent: with one place, held by a piece, the job's agent waits for it", async () => {
  const watch = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/watch.md": standing("watch"), ".agents/scout.md": SCOUT, "config.yml": "limits:\n  chat:\n    agentsAtOnce: 1\n" },
    answers: by({ watch: [{ pieces: [{ hold: watch }, { text: "Fixture watch: all is quiet." }] }], scout: [{ pieces: [{ text: "Fixture scout: the path is clear." }] }] }, asked),
  });
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.")).toBe("woken");
  await calling(s, "watch");
  const job = await s.harness.jobs.start(request("t1").scope, { agent: "scout", brief: "Fixture brief: walk the cliff path." });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  // The job's run is under way, its agent in the line: the event loop turns, the clock stands, and it is not asked.
  await s.trace.seen((record) => record.event.kind === "run_started" && record.event.run === "job");
  for (let turns = 0; turns < 10; turns += 1) await s.clock.idle();
  expect(asked.filter((r) => whom(r) === "scout")).toHaveLength(0);

  watch.open();
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");
  // Its agent was first asked once the piece that held the one place had ended.
  const order = s.trace.records.flatMap((record) => (record.agent?.key === "watch" && record.event.kind === "agent_ended" ? ["watch ended"] : record.agent?.definition === "scout" && record.event.kind === "call_started" ? ["scout asked"] : []));
  expect(order).toEqual(["watch ended", "scout asked"]);
});

test("a piece that waits on a helper it started gives back its place in the chat's line: with one place, the helper works and the piece ends", async () => {
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/keeper.md": standing("keeper", "delegate"), ".agents/scribe.md": SCRIBE, "config.yml": "limits:\n  chat:\n    agentsAtOnce: 1\n" },
    answers: by(
      {
        keeper: [{ pieces: [{ call: "delegate", args: { agent: "scribe", brief: "Fixture brief: light the lamp." }, id: "d-1" }] }, { pieces: [{ text: "Fixture keeper: the lamp is trimmed." }] }],
        scribe: [{ pieces: [{ text: "Fixture scribe: the lamp burns." }] }],
      },
      asked,
    ),
  });
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.")).toBe("woken");
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(all(asked.filter((r) => whom(r) === "keeper")[1]!)).toContain("Fixture scribe: the lamp burns.");
});
