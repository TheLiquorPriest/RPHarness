// While a turn's run is open, it goes on giving each piece of a standing session's work tagged with it
// what it gave the pieces it ran as its guests (the patch's design, 4.44's rulings): one line and one
// version of each window of the chat, whichever run writes it, and its one reply draft through the
// window `reply`; the chat's thinking and progress lines; its count of agents and its handles; its
// limits, across a continue too; its pause and its time, for a piece the user's words woke under it
// as well. After its run has ended, a piece tagged with it works on its own: what it says wakes
// another session, which works and ends. The user's words into a window name the session and turn
// they are said in. Every name and text is invented.
import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ThinkingPiece } from "../../src/contract";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { CHARACTER, CHAT, type HostToolFixture, request, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { whose } from "./support";

function chief(tools: string): string {
  return `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\n---\nFixture chief: you run the turn.\n`;
}

/** A standing definition of a fixture: its name, the tools it holds, and the words its requests are known by. */
function standing(name: string, tools = ""): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: [${tools}]\n---\nFixture ${name}: you keep your post.\n`;
}

const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: []\n---\nFixture scribe: read what you are handed.\n";
const TOOLS: Record<string, HostToolFixture> = { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: the lamp is lit." }] }) } };
const NAMES = ["keeper", "watch", "scribe", "chief"] as const;
type Name = (typeof NAMES)[number];
const RESET = "The connection was closed or reset: The socket connection was closed unexpectedly.";
/** The turn's reply draft in its folder, on disk. */
const DRAFT = "sessions/s1/turns/t1/output/draft/";

const call = (tool: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const say = (to: string, text: string, wait: boolean, id: string): Answer => call("say", { to, text, wait }, id);
const words = (text: string): Answer => ({ pieces: [{ text }] });
const reply = (text: string): Answer => words(`<reply>${text}</reply>`);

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

/** Waits until `key`'s agent has ended, and gives how it ended. */
async function ended(s: Stage, key: string): Promise<{ status: string; limit?: unknown }> {
  const of = () => s.trace.of("agent_ended").filter((record) => record.agent?.key === key);
  await s.trace.seen(() => of().length > 0);
  const last = of().at(-1)!.event;
  return { status: last.status, ...(last.limit !== undefined ? { limit: last.limit } : {}) };
}

function turnRun(s: Stage, turn: string): string {
  const run = s.trace.of("run_started").find((record) => record.event.run === "turn" && record.scope.turn === turn)?.run;
  if (run === undefined) throw new Error(`No run of the turn ${turn} began.`);
  return run;
}

/** A sink that takes thinking, keeping each piece it is given. */
class ThinkingSink extends WatchedSink {
  readonly thoughts: ThinkingPiece[] = [];

  thinking(piece: ThinkingPiece): void {
    this.thoughts.push(piece);
  }
}

test("two pieces of two sessions saying into one window and writing one part of it at once: every line of the window is numbered once, and the part's versions are 1 and 2", async () => {
  const lines = (who: string) => [1, 2, 3, 4].map((n) => ({ call: "say", args: { to: "camp", text: `Fixture ${who} line ${n}.`, wake: false } as never, id: `${who}-s${n}` }));
  const s = await stage({
    files: { ".agents/chief.md": chief("window, say"), ".agents/watch.md": standing("watch", "say, window_write"), ".agents/keeper.md": standing("keeper", "say, window_write") },
    answers: by({
      chief: [
        call("window", { make: { name: "camp", life: "turn", members: [{ who: "@watch", as: "writer" }, { who: "@keeper", as: "writer" }] } }, "w-1"),
        { pieces: [{ call: "say", args: { to: "@watch", text: "Fixture words: keep the fire." }, id: "s-1" }, { call: "say", args: { to: "@keeper", text: "Fixture words: keep the fire too." }, id: "s-2" }] },
        reply("Fixture reply: the fire is kept."),
      ],
      watch: [{ pieces: [{ call: "window_write", args: { window: "camp", part: "fire", text: "Fixture fire: the watch's." }, id: "watch-w" }, ...lines("watch")] }, words("Fixture watch: done.")],
      keeper: [{ pieces: [{ call: "window_write", args: { window: "camp", part: "fire", text: "Fixture fire: the keeper's." }, id: "keeper-w" }, ...lines("keeper")] }, words("Fixture keeper: done.")],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(await ended(s, "watch")).toEqual({ status: "done" });
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  const folder = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions/s1/turns/t1/windows/camp/");
  const read = async (file: string) =>
    (await readFile(join(folder, file), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { n: number; part?: string; version?: number });
  const [records, versions, said] = await Promise.all([read("record.jsonl"), read("versions.jsonl"), read("said.jsonl")]);
  expect(said).toHaveLength(8);
  const numbers = [...records, ...versions, ...said].map((line) => line.n).sort((a, b) => a - b);
  expect(numbers).toEqual(numbers.map((_, at) => at + 1));
  expect(versions.filter((line) => line.part === "fire").map((line) => line.version)).toEqual([1, 2]);
});

test("a piece tagged with the open turn writes its part into the turn's one draft through the window reply, and the turn releases it after its own part: each part kept once, in its place", async () => {
  const s = await stage({
    files: { ".agents/chief.md": chief("window_write, say, reply_release"), ".agents/keeper.md": standing("keeper", "window_write, reply_edit") },
    answers: by({
      chief: [
        call("window_write", { window: "reply", part: "opening", text: "Fixture opening: the lamp is lit." }, "ww-1"),
        say("@keeper", "Fixture words: write the closing.", true, "s-1"),
        call("reply_release", {}, "r-1"),
        words("Fixture chief: done."),
      ],
      keeper: [call("window_write", { window: "reply", part: "closing", text: "Fixture closing: the night is calm." }, "ww-2"), words("Fixture keeper: the closing stands.")],
    }),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Fixture opening: the lamp is lit.\n\nFixture closing: the night is calm." });
  expect((await readdir(join(s.dir, "files", "chats", CHARACTER, CHAT, DRAFT))).sort()).toEqual(["01-opening.md", "02-closing.md"]);
});

test("while the turn's run is open, a piece tagged with it shows the chat its thinking under its agent's name, and that its call is made again", async () => {
  const s = await stage({
    config: "progress:\n  thinking: all\ncalls:\n  retryWaitSeconds: 0\n",
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper") },
    answers: by({
      chief: [say("@keeper", "Fixture words: trim the lamp.", true, "s-1"), reply("Fixture reply: the lamp is seen to.")],
      keeper: [{ pieces: [{ text: "Fixture keeper: the wick" }], end: { error: RESET } }, { pieces: [{ thinking: "Fixture keeper weighs the wick." }, { text: "Fixture keeper: the lamp is trimmed." }] }],
    }),
  });
  const sink = new ThinkingSink(s.clock);

  expect((await s.turn(request("t1", { lead: "chief" }), sink)).outcome.status).toBe("released");

  expect(sink.thoughts.map((piece) => [piece.agent.definition, piece.text])).toEqual([["keeper", "Fixture keeper weighs the wick."]]);
  expect(sink.lines.map((line) => line.line)).toContain("A call to the model failed (the connection was lost). Trying again at once, try 2 of 3.");
});

test("while the turn's run is open, the helpers a piece tagged with it starts count toward the turn's limits.turn.agents with the turn's own", async () => {
  const asked: RecordedRequest[] = [];
  const brief = (n: number) => ({ call: "delegate", args: { agent: "scribe", brief: `Fixture brief ${n}: count the lamps.` } as never, id: `d-k${n}` });
  const s = await stage({
    files: { ".agents/chief.md": chief("delegate, say"), ".agents/keeper.md": standing("keeper", "delegate"), ".agents/scribe.md": SCRIBE, "config.yml": "limits:\n  turn:\n    agents: 3\n" },
    answers: by(
      {
        chief: [call("delegate", { agent: "scribe", brief: "Fixture brief: count the boats." }, "d-1"), say("@keeper", "Fixture words: count the lamps.", true, "s-1"), reply("Fixture reply: all is counted.")],
        keeper: [{ pieces: [brief(1), brief(2), brief(3)] }, words("Fixture keeper: counted.")],
        scribe: [words("Fixture scribe: three."), words("Fixture scribe: four."), words("Fixture scribe: five.")],
      },
      asked,
    ),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");

  // The lead's one and the piece's first two make the turn's three: the piece's third is not started.
  expect(asked.filter((r) => whom(r) === "scribe")).toHaveLength(3);
  expect(s.trace.of("tool_ended").filter((record) => record.agent?.key === "keeper" && record.event.tool === "delegate" && record.event.result.error === true)).toHaveLength(1);
});

test("while the turn's run is open, its lead finds what a piece tagged with it took, and its drop of that session drops what the piece wrote", async () => {
  const s = await stage({
    files: { ".agents/chief.md": chief("say, agent_drop"), ".agents/keeper.md": standing("keeper", "file_write") },
    answers: by({
      chief: [say("@keeper", "Fixture words: log the storm.", true, "s-1"), call("agent_drop", { agent: "@keeper" }, "x-1"), reply("Fixture reply: the log stays blank.")],
      keeper: [call("file_write", { path: "persistent-workspace/log.md", op: "write", text: "Fixture log: the storm broke at nine.\n" }, "f-1"), words("Fixture keeper: logged.")],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");

  const piece = s.trace.of("stretch_began").find((record) => record.agent?.key === "keeper")?.agent?.id;
  expect(piece).toBeDefined();
  expect(s.told.filter((told) => told.kind === "dropStaged").map((told) => told.payload)).toEqual([expect.objectContaining({ id: piece })]);
  expect(await s.env.files.read(request("t1").scope, "persistent-workspace/log.md")).toMatchObject({ status: "missing" });
});

test("across a continue, the turn's limits go on from what the pieces tagged with it spent in its earlier runs; what it reports counts its own agents alone", async () => {
  const s = await stage({
    config: "limits:\n  turn:\n    calls: 3\n",
    files: { ".agents/chief.md": chief("say, lamp_check"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({
      chief: [say("@keeper", "Fixture words: trim the lamp.", true, "s-1"), call("lamp_check", {}, "c-1"), reply("Fixture reply: never sent.")],
      keeper: [call("lamp_check", {}, "k-1"), words("Fixture keeper: the lamp is trimmed.")],
    }),
  });

  // The lead's call and the piece's two make the turn's three: the lead's next call is not made. What the run reports is its lead's one call.
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "limit", usage: { calls: 1 } });
  // Given one call more, the run that goes on makes one, the turn's fourth, and is at the limit again; it reports its lead's one call.
  expect((await s.turn(request("t1", { lead: "chief", resume: { more: { calls: 1 } } }))).outcome).toMatchObject({ status: "limit", limit: { limit: "calls", per: "turn", max: 4, value: 4 }, usage: { calls: 1 } });
});

test("while the turn's run is open, a piece the user's words woke under it is held by the turn's pause before its next request", async () => {
  const lead = gate();
  const held = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    files: { ".agents/chief.md": chief(""), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({ chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the night is calm.</reply>" }] }], keeper: [{ pieces: [{ hold: held }, { call: "lamp_check", args: {}, id: "k-1" }] }, words("Fixture keeper: the lamp is trimmed.")] }, asked),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.")).toBe("woken");
  await calling(s, "keeper");
  const run = turnRun(s, "t1");
  expect(s.harness.live.pause(USER, run)).toBe(true);

  held.open();
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "paused");
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(1);

  expect(s.harness.live.letGo(USER, run)).toBe(true);
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  lead.open();
  expect((await turn).outcome.status).toBe("released");
});

test("while the turn's run is open, a piece the user's words woke under it counts toward the turn's limits and is stopped at them", async () => {
  const lead = gate();
  const s = await stage({
    config: "limits:\n  turn:\n    calls: 2\n",
    files: { ".agents/chief.md": chief(""), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({ chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the night is calm.</reply>" }] }], keeper: [call("lamp_check", {}, "k-1"), words("Fixture keeper: never said.")] }),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.")).toBe("woken");

  // The lead's call and the piece's first make the turn's two: the piece's next request is not made.
  expect(await ended(s, "keeper")).toEqual({ status: "limit", limit: expect.objectContaining({ limit: "calls", per: "turn", max: 2 }) });
  lead.open();
  expect((await turn).outcome).toMatchObject({ status: "released", usage: { calls: 1 } });
});

test("the turn's time running out reaches a piece tagged with it at work while the turn's run is open: it ends at that limit", async () => {
  const lead = gate();
  const held = gate();
  const s = await stage({
    config: "limits:\n  turn:\n    seconds: 60\n",
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper") },
    answers: by({ chief: [say("@keeper", "Fixture words: trim the lamp.", false, "s-1"), { pieces: [{ hold: lead }, { text: "<reply>Fixture reply: never sent.</reply>" }] }], keeper: [{ pieces: [{ hold: held }, { text: "Fixture keeper: the lamp is trimmed." }] }] }),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "keeper");
  await calling(s, "chief", 2);
  await s.clock.idle();

  s.clock.advance(60_000);
  held.open();
  lead.open();

  expect(await ended(s, "keeper")).toEqual({ status: "limit", limit: expect.objectContaining({ limit: "time", per: "turn" }) });
  expect((await turn).outcome.status).toBe("limit");
});

test("a piece tagged with the turn says to another session after the turn's run has ended: that session wakes, works and ends", async () => {
  const held = gate();
  const s = await stage({
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "say"), ".agents/watch.md": standing("watch") },
    answers: by({
      chief: [say("@keeper", "Fixture words: tell the watch.", false, "s-1"), reply("Fixture reply: word goes out.")],
      keeper: [{ pieces: [{ hold: held }, { call: "say", args: { to: "@watch", text: "Fixture words: watch the shore." }, id: "k-1" }] }, words("Fixture keeper: said.")],
      watch: [words("Fixture watch: all is quiet.")],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const run = turnRun(s, "t1");
  expect(s.trace.of("run_ended").some((record) => record.run === run)).toBe(true);
  held.open();

  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(await ended(s, "watch")).toEqual({ status: "done" });
  expect(s.trace.of("stretch_began").find((record) => record.agent?.key === "watch")?.event.stretch).toMatchObject({ turn: "t1", cause: { run, turn: "t1" } });
});

test("the user's words into a window, said with a session and a turn in a process that has played no turn, wake its member in a piece tagged with that turn, at work in that session", async () => {
  const s = await stage({
    files: { ".agents/chief.md": chief("window"), ".agents/keeper.md": standing("keeper") },
    answers: by({ chief: [call("window", { make: { name: "camp", life: "scene", members: [{ who: "@keeper", as: "writer" }] } }, "w-1"), reply("Fixture reply: the camp is made.")], keeper: [words("Fixture keeper: the tide is heard.")] }),
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const after = await s.restart(true);

  expect(await after.live.tell(USER, CHAT, "camp", "Fixture words: the tide turns.", { session: "s1", turn: "t7", wake: true })).toBe("window");

  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(s.trace.of("stretch_began").map((record) => [record.event.stretch.turn, record.scope.session, record.scope.turn])).toEqual([["t7", "s1", "t7"]]);
});

test("the turn ends while a piece of its writer that stands is at work: the writer's session with the model layer is not ended under that piece, but as it ends", async () => {
  const lead = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
  const ends = gate();
  const second = gate();
  const letGo: { session: string; at: number }[] = [];
  const at = { records: () => 0 };
  const s = await stage({
    files: { ".agents/chief.md": lead, ".agents/scribe.md": standing("scribe") },
    ended: (session) => letGo.push({ session, at: at.records() }),
    answers: by({
      chief: [call("write_reply", { brief: "Fixture brief: the quay." }, "w-1"), { pieces: [{ hold: ends }, { text: "<reply>Fixture reply: the north quay.</reply>" }] }],
      scribe: [words("Fixture scribe: the north quay."), { pieces: [{ hold: second }, { text: "Fixture scribe: the tide is noted." }] }],
    }),
  });
  at.records = () => s.trace.records.length;
  const turn = s.turn(request("t1", { lead: "chief" }));
  // The writer's piece the turn laid has written its part; the user's words wake its next piece, at work as the turn ends.
  await calling(s, "chief", 2);
  expect(await s.harness.live.tell(USER, CHAT, "@scribe", "Fixture words: note the tide.")).toBe("woken");
  await calling(s, "scribe", 2);
  ends.open();
  expect((await turn).outcome.status).toBe("released");

  second.open();
  await s.trace.seen(() => s.trace.of("run_ended").filter((record) => record.agent?.key === "scribe").length === 2);
  const session = s.trace.of("agent_started").find((record) => record.agent?.key === "scribe")?.event.session;
  expect(session).toBeDefined();
  const pieceEnded = s.trace.records.findLastIndex((record) => record.event.kind === "agent_ended" && record.agent?.key === "scribe");
  const of = letGo.filter((one) => one.session === session);
  expect(of.length).toBeGreaterThan(0);
  expect(of.every((one) => one.at > pieceEnded)).toBe(true);
});
