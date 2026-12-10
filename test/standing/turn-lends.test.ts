// While a turn's run is open, it goes on giving each piece of a standing session's work tagged with it
// what it gave the pieces it ran as its guests (the patch's design, 4.44's rulings): one line and one
// version of each window of the chat, whichever run writes it, and its one reply draft through the
// window `reply`; the chat's thinking and progress lines, its team's and a request sent again smaller
// among them; its count of agents and its handles; its limits, across a continue too, and what is
// left under them; whether the chat is in play; its facts; a part of its draft by name, its views of
// the prompt once written, and its rules' memory; the session's cache, where lore a piece read whole
// and the scene's map it wrote are kept as the turn's work; its pause and its time, for a piece the
// user's words woke under it as well. After its run has ended, a piece tagged with it works on its
// own: what it says wakes another session, which works and ends; one that begins after a run that
// ended on a stop or on its time does not work where the turn's own work woke it, and works where the
// owner's words did; and nothing a piece of its writer that stands was laid reaches the turn. A write
// to its reply after the reply went out writes nothing, whoever makes it and whenever. The user's
// words into a window name the session and turn they are said in. Every name and text is invented.
import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FilesPort, PromptMessage, RawBlock, ThinkingPiece } from "../../src/contract";
import { keptLoreFile } from "../../src/helpers";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { LEDGER, LEDGER_PATH, PLACE, TOO_LONG } from "../harness/door-support";
import { CHARACTER, CHAT, type HostToolFixture, request, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { all, ended as toolEnds, until, whose } from "./support";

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
    durable: true,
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
    durable: true,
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
    durable: true,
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
    durable: true,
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
    durable: true,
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
    durable: true,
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
    durable: true,
    files: { ".agents/chief.md": chief(""), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({ chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the night is calm.</reply>" }] }], keeper: [{ pieces: [{ hold: held }, { call: "lamp_check", args: {}, id: "k-1" }] }, words("Fixture keeper: the lamp is trimmed.")] }, asked),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.")).toBe("woken");
  await calling(s, "keeper");
  const run = turnRun(s, "t1");
  expect(await s.harness.live.pause(USER, run)).toBe(true);

  held.open();
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "paused");
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(1);

  expect(await s.harness.live.letGo(USER, run)).toBe(true);
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  lead.open();
  expect((await turn).outcome.status).toBe("released");
});

test("while the turn's run is open, a piece the user's words woke under it counts toward the turn's limits and is stopped at them", async () => {
  const lead = gate();
  const s = await stage({
    durable: true,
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
    durable: true,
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
    durable: true,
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
    durable: true,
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

/** How `tool_use` answers a write to the reply after it went out: as `reply_edit` answers one (`second_reply` in `.prompts/tool-notices.md`). */
const SECOND_REPLY = "The reply for this turn has already gone out. Nothing more goes to the chat.";

/** What each call of `tool` by an agent of `definition` was answered, in order. */
function answered(s: Stage, definition: string, tool: string): string[] {
  return toolEnds(s, tool)
    .filter((one) => one.definition === definition)
    .map((one) => one.text);
}

/** The files of the turn's reply draft on disk, sorted; none where it has no folder. */
async function draftFiles(s: Stage): Promise<string[]> {
  return (await readdir(join(s.dir, "files", "chats", CHARACTER, CHAT, DRAFT)).catch(() => [])).sort();
}

test("while the turn's run is open, a write to the window reply after the reply went out, by its lead and by a piece tagged with it, is answered as reply_edit answers one, and nothing is written", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("window_write, say, reply_release"), ".agents/keeper.md": standing("keeper", "window_write, reply_edit") },
    answers: by({
      chief: [
        call("window_write", { window: "reply", part: "opening", text: "Fixture opening: the lamp is lit." }, "ww-1"),
        call("reply_release", {}, "r-1"),
        call("window_write", { window: "reply", part: "opening", text: "Fixture opening: never sent." }, "ww-2"),
        say("@keeper", "Fixture words: write the closing.", true, "s-1"),
        words("Fixture chief: done."),
      ],
      keeper: [call("window_write", { window: "reply", part: "closing", text: "Fixture closing: never sent." }, "ww-3"), words("Fixture keeper: the closing could not go.")],
    }),
  });

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Fixture opening: the lamp is lit." });
  expect(answered(s, "chief", "window_write").slice(1)).toEqual([SECOND_REPLY]);
  expect(answered(s, "keeper", "window_write")).toEqual([SECOND_REPLY]);
  // The draft in the turn's folder is the reply that went out.
  expect(await draftFiles(s)).toEqual(["01-opening.md"]);
  expect((await readFile(join(s.dir, "files", "chats", CHARACTER, CHAT, DRAFT, "01-opening.md"), "utf8")).trim()).toBe("Fixture opening: the lamp is lit.");
});

test("after the turn's run has ended, a write to the window reply by a piece tagged with it is answered as reply_edit answers one after the reply went out, and nothing is written; so too after a restart", async () => {
  const held = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "window_write, reply_edit") },
    answers: by({
      chief: [say("@keeper", "Fixture words: write the closing.", false, "s-1"), reply("Fixture reply: the lamp is lit.")],
      keeper: [
        { pieces: [{ hold: held }, { call: "window_write", args: { window: "reply", part: "closing", text: "Fixture closing: never sent." } as never, id: "ww-1" }] },
        words("Fixture keeper: the closing could not go."),
        call("window_write", { window: "reply", part: "late", text: "Fixture late line: never sent." }, "ww-2"),
        words("Fixture keeper: nothing more goes."),
      ],
    }),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  held.open();
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  // A process that never held the turn's draft reads that its reply went out.
  const after = await s.restart(true);
  expect(await after.live.tell(USER, CHAT, "@keeper", "Fixture words: one more line.", { session: "s1", turn: "t1", wake: true })).toBe("woken");
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length >= 2);

  expect(answered(s, "keeper", "window_write")).toEqual([SECOND_REPLY, SECOND_REPLY]);
  expect(await draftFiles(s)).toEqual([]);
});

test("a piece at work across a continue of its turn: what it spends before the continue's run has read its limits counts toward them, and in what the turn writes as spent", async () => {
  const second = gate();
  // The continue's run is held as it reads the draft its earlier run left, before it reads its limits.
  const at = { armed: false, reached: gate(), go: gate() };
  const filesPort = (inner: FilesPort): FilesPort => ({
    // The keeper's piece is held as it first reads its own session's files, before it makes its call, until the continue has begun: a call it began between the turn's two runs would be its own alone.
    layers: async (scope) => {
      if ("session" in scope && scope.session !== "s1") await at.reached.opened;
      return inner.layers(scope);
    },
    readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
    places: (scope, agent) => inner.places(scope, agent),
    find: async (scope, query) => {
      if (at.armed && query.path?.endsWith("output/draft/") === true) {
        at.armed = false;
        at.reached.open();
        await at.go.opened;
      }
      return inner.find(scope, query);
    },
    read: (scope, path, range) => inner.read(scope, path, range),
    write: (scope, path, change, by) => inner.write(scope, path, change, by),
  });
  const s = await stage({
    durable: true,
    config: "limits:\n  turn:\n    calls: 2\n",
    filesPort,
    files: { ".agents/chief.md": chief("say, lamp_check"), ".agents/keeper.md": standing("keeper") },
    tools: TOOLS,
    answers: by({
      chief: [say("@keeper", "Fixture words: trim the lamp.", false, "s-1"), call("lamp_check", {}, "c-1"), reply("Fixture reply: never sent.")],
      keeper: [{ pieces: [{ hold: second }, { text: "Fixture keeper: the lamp is trimmed." }] }],
    }),
  });

  // The lead's two calls make the turn's two while the piece's first is under way: the run ends at the limit, the piece at work.
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "limit", limit: { limit: "calls", per: "turn", max: 2, value: 2 } });
  at.armed = true;
  const next = s.turn(request("t1", { lead: "chief", resume: { more: { calls: 1 } } }));
  await at.reached.opened;
  second.open();
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  at.go.open();

  // The two of the earlier run, and the piece's one made as the continue began, are the continue's three: its lead's next call is not made.
  expect((await next).outcome).toMatchObject({ status: "limit", limit: { limit: "calls", per: "turn", max: 3, value: 3 } });
  // What the continue wrote as spent holds the piece's call: a run that goes on from it starts at three.
  expect((await s.turn(request("t1", { lead: "chief", resume: { more: { calls: 1 } } }))).outcome).toMatchObject({ status: "limit", limit: { limit: "calls", per: "turn", max: 3, value: 3 } });
});

/** How long, in real time, the keeper is given to come to rest: its piece's end writes its records, which takes time no turn of the event loop counts. */
const AT_REST_MS = 5_000;

/** The keeper's pieces tagged with `turn`, each by its status, once the keeper is at rest (no piece at work, nothing of it held in this process); none where none began. */
async function piecesOf(s: Stage, turn: string): Promise<string[]> {
  const until = performance.now() + AT_REST_MS;
  for (;;) {
    await s.clock.idle();
    const keeper = (await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "keeper");
    const pieces = (await s.harness.sessions.stretches(USER, CHAT, turn)).map((one) => one.status);
    if (keeper !== undefined && keeper.state !== "working" && keeper.live === undefined && !pieces.includes("working")) return pieces;
    if (performance.now() > until) throw new Error(`The keeper did not come to rest within ${AT_REST_MS} ms: it is ${keeper?.state ?? "not listed"}${keeper?.live === true ? " and held" : ""}, its pieces under ${turn} ${JSON.stringify(pieces)}.`);
    // A real millisecond, not the rig's clock: what is left is the store's own writing, which no fake time moves on.
    await Bun.sleep(1);
  }
}

/** Ends t1's run as `end` says: stopped, at its time's limit (60 seconds), or with its reply released, its lead's held call let go. */
async function endT1(s: Stage, end: "stopped" | "limit" | "released", turn: Promise<{ outcome: { status: string } }>, stop: AbortController, lead: { open(): void }): Promise<void> {
  if (end === "stopped") stop.abort();
  if (end === "limit") {
    await s.clock.idle();
    s.clock.advance(60_000);
  }
  lead.open();
  expect((await turn).outcome.status).toBe(end);
}

for (const end of ["stopped", "limit", "released"] as const) {
  test(`the owner's words said under a turn while its run is open, which wait for a busy session, wake a piece that works once that run has ended ${end === "stopped" ? "on a stop" : end === "limit" ? "on its time" : "with its reply released"}`, async () => {
    const first = gate();
    const lead = gate();
    const asked: RecordedRequest[] = [];
    const s = await stage({
      durable: true,
      ...(end === "limit" ? { config: "limits:\n  turn:\n    seconds: 60\n" } : {}),
      files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper") },
      answers: by(
        {
          chief: [say("@keeper", "Fixture words: trim the first lamp.", false, "s-0"), reply("Fixture reply: the first lamp."), { pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the second lamp.</reply>" }] }],
          keeper: [{ pieces: [{ hold: first }, { text: "Fixture keeper: the first lamp is trimmed." }] }, words("Fixture keeper: the second lamp is trimmed.")],
        },
        asked,
      ),
    });
    // The keeper's piece tagged with t0 is at work when t1 begins.
    expect((await s.turn(request("t0", { lead: "chief" }))).outcome.status).toBe("released");
    const stop = new AbortController();
    const turn = s.turn(request("t1", { lead: "chief" }), new WatchedSink(s.clock), stop.signal);
    await calling(s, "chief", 3);
    // The user's words under t1 wait for the keeper's next piece.
    expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the second lamp.")).toBe("inbox");
    await endT1(s, end, turn, stop, lead);

    first.open();
    expect(await piecesOf(s, "t1")).toEqual(["done"]);
    expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(2);
  });
}

for (const end of ["stopped", "limit"] as const) {
  test(`the owner's words said after a turn's run ended ${end === "stopped" ? "on a stop" : "on its time"}, under that turn, wake a session, and its piece works`, async () => {
    const lead = gate();
    const asked: RecordedRequest[] = [];
    const s = await stage({
      durable: true,
      ...(end === "limit" ? { config: "limits:\n  turn:\n    seconds: 60\n" } : {}),
      files: { ".agents/chief.md": chief(""), ".agents/keeper.md": standing("keeper") },
      answers: by({ chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: never sent.</reply>" }] }], keeper: [words("Fixture keeper: the door is barred.")] }, asked),
    });
    const stop = new AbortController();
    const turn = s.turn(request("t1", { lead: "chief" }), new WatchedSink(s.clock), stop.signal);
    await calling(s, "chief");
    await endT1(s, end, turn, stop, lead);

    // Between turns: the chat's newest turn is still t1, so the words are tagged with it.
    expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: bar the door now.")).toBe("woken");

    expect(await piecesOf(s, "t1")).toEqual(["done"]);
    expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(1);
    expect((await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "keeper")).toMatchObject({ waiting: { words: 0 } });
  });
}

for (const end of ["stopped", "limit"] as const) {
  test(`the words of a turn's own work, which wait for a busy session, are held to how its run ended ${end === "stopped" ? "on a stop: no piece takes them, and they wait" : "on its time: their piece ends at that limit with no request"}`, async () => {
    const first = gate();
    const lead = gate();
    const asked: RecordedRequest[] = [];
    const s = await stage({
      durable: true,
      ...(end === "limit" ? { config: "limits:\n  turn:\n    seconds: 60\n" } : {}),
      files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper") },
      answers: by(
        {
          chief: [say("@keeper", "Fixture words: trim the first lamp.", false, "s-0"), reply("Fixture reply: the first lamp."), say("@keeper", "Fixture words: trim the second lamp.", false, "s-1"), { pieces: [{ hold: lead }, { text: "<reply>Fixture reply: never sent.</reply>" }] }],
          keeper: [{ pieces: [{ hold: first }, { text: "Fixture keeper: the first lamp is trimmed." }] }, words("Fixture keeper: never said.")],
        },
        asked,
      ),
    });
    expect((await s.turn(request("t0", { lead: "chief" }))).outcome.status).toBe("released");
    const stop = new AbortController();
    const turn = s.turn(request("t1", { lead: "chief" }), new WatchedSink(s.clock), stop.signal);
    // t1's lead's words wait for the keeper, at work on t0's piece.
    await calling(s, "chief", 4);
    await endT1(s, end, turn, stop, lead);

    first.open();
    if (end === "stopped") {
      // No piece takes them: once t0's piece has ended, the keeper rests with the words waiting.
      await until(s, async () => {
        const keeper = (await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "keeper");
        const t0 = (await s.harness.sessions.stretches(USER, CHAT, "t0")).map((one) => one.status);
        return keeper?.state === "idle" && keeper.waiting?.words === 1 && t0.length > 0 && !t0.includes("working");
      });
      expect((await s.harness.sessions.stretches(USER, CHAT, "t1")).map((one) => one.status)).toEqual([]);
    } else expect(await piecesOf(s, "t1")).toEqual(["limit"]);
    expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(1);
    if (end === "stopped") expect((await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "keeper")).toMatchObject({ waiting: { words: 1 } });
  });
}

for (const end of ["stopped", "limit"] as const) {
  for (const first of ["owner", "lead"] as const) {
    test(`the owner's words beside the turn's own, both waiting for a busy session, wake a piece that works and takes both once the turn's run has ended ${end === "stopped" ? "on a stop" : "on its time"}: the owner's said ${first === "owner" ? "before" : "after"} the lead's`, async () => {
      const busy = gate();
      const saying = gate();
      const lead = gate();
      const asked: RecordedRequest[] = [];
      const s = await stage({
        durable: true,
        ...(end === "limit" ? { config: "limits:\n  turn:\n    seconds: 60\n" } : {}),
        files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper") },
        answers: by(
          {
            chief: [{ pieces: [{ hold: saying }, { call: "say", args: { to: "@keeper", text: "Fixture words: trim the lamp.", wait: false } as never, id: "s-1" }] }, { pieces: [{ hold: lead }, { text: "<reply>Fixture reply: never sent.</reply>" }] }],
            keeper: [{ pieces: [{ hold: busy }, { text: "Fixture keeper: the first watch is kept." }] }, words("Fixture keeper: the lamp is trimmed and the door barred.")],
          },
          asked,
        ),
      });
      // The keeper is busy with the owner's words said before any turn.
      expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: keep the first watch.")).toBe("woken");
      await calling(s, "keeper");
      const stop = new AbortController();
      const turn = s.turn(request("t1", { lead: "chief" }), new WatchedSink(s.clock), stop.signal);
      await calling(s, "chief");
      const owner = () => s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: bar the door.");
      if (first === "owner") expect(await owner()).toBe("inbox");
      saying.open();
      await calling(s, "chief", 2);
      if (first === "lead") expect(await owner()).toBe("inbox");
      await endT1(s, end, turn, stop, lead);

      busy.open();
      expect(await piecesOf(s, "t1")).toEqual(["done"]);
      const keeper = asked.filter((r) => whom(r) === "keeper");
      expect(keeper).toHaveLength(2);
      for (const text of ["Fixture words: trim the lamp.", "Fixture words: bar the door."]) expect(all(keeper[1]!)).toContain(text);
      expect((await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "keeper")).toMatchObject({ waiting: { words: 0 } });
    });
  }
}

test("once the turn's run has ended, nothing a piece of its writer that stands was laid reaches the turn: what it writes after shows nowhere, and no reply of the turn goes out", async () => {
  const lead = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
  const late = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": lead, ".agents/scribe.md": standing("scribe", "say") },
    answers: by({
      chief: [call("write_reply", { brief: "Fixture brief: the quay.", live: true }, "w-1"), words("Fixture chief: the scribe asks; the turn ends here.")],
      // The writer laid for the live part asks back; it is still at work, laid so, once the turn has ended with no reply.
      scribe: [say("@chief", "Fixture scribe: which quay?", true, "q-1"), { pieces: [{ hold: late }, { text: "Fixture scribe: the south quay." }] }],
    }),
  });
  const sink = new WatchedSink(s.clock);
  expect((await s.turn(request("t1", { lead: "chief" }), sink)).outcome.status).toBe("no-reply");
  const told = s.told.length;
  await calling(s, "scribe", 2);

  late.open();
  expect(await ended(s, "scribe")).toEqual({ status: "done" });
  await s.clock.idle();

  expect(sink.text).toBe("");
  expect(sink.finished).toEqual([]);
  expect(s.told.slice(told).map((one) => one.kind)).not.toContain("released");
  expect(await Bun.file(join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions/s1/turns/t1/output/reply.md")).exists()).toBe(false);
});

test("while the turn's run is open, what is left under its limits is in limits.left as a piece tagged with it reads it", async () => {
  const lead = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    config: "limits:\n  turn:\n    calls: 3\n",
    files: { ".agents/chief.md": chief(""), ".agents/keeper.md": standing("keeper", "lamp_check"), ".rules/last-call.md": "---\ndescription: Fixture - one call is left.\nagents: [keeper]\nfact: limits.left <= 1\nat: after-message\n---\nFixture rule: one call is left.\n" },
    tools: TOOLS,
    answers: by({ chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the night is calm.</reply>" }] }], keeper: [call("lamp_check", {}, "k-1"), words("Fixture keeper: the lamp is trimmed.")] }, asked),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief");
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the lamp.")).toBe("woken");

  // The lead's call under way and the piece's first leave one of the turn's three: the rule fires, and its words go with the piece's next request.
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  const keeper = asked.filter((r) => whom(r) === "keeper");
  expect(keeper.map((r) => all(r).includes("Fixture rule: one call is left."))).toEqual([false, true]);
  lead.open();
  expect((await turn).outcome.status).toBe("released");
});

test("while the turn's run is open, a piece tagged with it hands on a part of the turn's draft by name, reply:<part>, as it stands", async () => {
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("window_write, say"), ".agents/keeper.md": standing("keeper", "say"), ".agents/watch.md": standing("watch") },
    answers: by(
      {
        chief: [call("window_write", { window: "reply", part: "opening", text: "Fixture opening: the lamp is lit." }, "ww-1"), say("@keeper", "Fixture words: tell the watch.", true, "s-1"), reply("Fixture reply: the watch is told.")],
        keeper: [call("say", { to: "@watch", text: "Fixture words: read the opening.", attach: ["reply:opening"], wait: true }, "k-1"), words("Fixture keeper: the watch has it.")],
        watch: [words("Fixture watch: the lamp is lit.")],
      },
      asked,
    ),
  });

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");

  const watch = asked.filter((r) => whom(r) === "watch");
  expect(watch).toHaveLength(1);
  expect(all(watch[0]!)).toContain("Fixture opening: the lamp is lit.");
});

test("while the turn's run is open, a piece tagged with it that reads a view of the prompt being written waits for its write, and reads it whole", async () => {
  const persona = "Fixture persona: Mara is a salvage diver who will not go below the third rope.";
  const prompt: PromptMessage[] = [
    { role: "system", content: "Fixture preset: two paragraphs at most." },
    { role: "system", content: persona },
    { role: "user", content: "I check the rope before the dive." },
  ];
  const blocks: RawBlock[] = [{ name: "Persona", type: "persona_description", role: "system", text: persona, kind: "persona" }];
  const views = gate();
  /** What reached the files of the view, in order: its write once done, and the piece's read. */
  const order: string[] = [];
  const filesPort = (inner: FilesPort): FilesPort => ({
    layers: (scope) => inner.layers(scope),
    // A file is read by its bytes, whole: that read is the piece's.
    readBytes: (scope, path, span) => {
      if (path.endsWith("/persona.md") && span === undefined) order.push("read");
      return inner.readBytes(scope, path, span);
    },
    places: (scope, agent) => inner.places(scope, agent),
    find: (scope, query) => inner.find(scope, query),
    read: (scope, path, range) => inner.read(scope, path, range),
    write: async (scope, path, change, by) => {
      if (by !== "harness" || !path.endsWith("/persona.md")) return inner.write(scope, path, change, by);
      // The view's write waits until the piece's read of it has begun, and the event loop has turned.
      await views.opened;
      const done = await inner.write(scope, path, change, by);
      order.push("written");
      return done;
    },
  });
  const s = await stage({
    durable: true,
    filesPort,
    // The views are of the prompt as the lead is given it.
    files: { ".agents/chief.md": "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\ngiven:\n  - prompt:*\n---\nFixture chief: you run the turn.\n", ".agents/keeper.md": standing("keeper", "file_read") },
    answers: by({
      chief: [say("@keeper", "Fixture words: read who dives.", true, "s-1"), reply("Fixture reply: the diver is known.")],
      keeper: [call("file_read", { path: "sessions/s1/turns/t1/persona.md" }, "f-1"), words("Fixture keeper: she is a diver.")],
    }),
  });
  const req = request("t1", { lead: "chief", prompt });
  // The prompt with the chat application's block that marks the persona's slot: its view is persona.md.
  await s.host.givePrompt(req.scope, { messages: prompt, blocks });
  const turn = s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal);
  await s.trace.seen(() => s.trace.of("tool_started").some((record) => record.agent?.key === "keeper" && record.event.tool === "file_read"));
  await s.clock.idle();
  views.open();

  expect((await turn).status).toBe("released");
  expect(order).toEqual(["written", "read"]);
  expect(answered(s, "keeper", "file_read").join("\n")).toContain(persona);
});

test("while the turn's run is open, a rule's memory is the turn's in each piece tagged with it: a rule a piece fired, again only after two turns, does not fire in the next piece in that turn", async () => {
  const lead = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief(""), ".agents/keeper.md": standing("keeper"), ".rules/keeper-note.md": "---\ndescription: Fixture - a note for the keeper.\nagents: [keeper]\nat: run-start\nrepeat: after 2 turns\n---\nFixture rule: mind the tide.\n" },
    answers: by({ chief: [{ pieces: [{ hold: lead }, { text: "<reply>Fixture reply: the night is calm.</reply>" }] }], keeper: [words("Fixture keeper: the first lamp."), words("Fixture keeper: the second lamp.")] }, asked),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief");

  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the first lamp.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length >= 1);
  expect(await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the second lamp.")).toBe("woken");
  await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "keeper").length >= 2);

  // Each piece continues its session, so the second's request carries the first's; the rule fired once, in the first.
  expect(s.trace.of("rule_fired").filter((record) => record.event.firing.rule === "keeper-note").map((record) => record.event.firing.agent.key)).toEqual(["keeper"]);
  lead.open();
  expect((await turn).outcome.status).toBe("released");
});

test("while the turn's run is open, a piece whose request is longer than its model takes is said in the turn's lines to be sent again smaller, as the turn's own agents are", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "file_read"), [`${PLACE}ledger.md`]: LEDGER },
    answers: by({
      chief: [say("@keeper", "Fixture words: read the harbor ledger.", true, "s-1"), reply("Fixture reply: the ledger is read.")],
      keeper: [call("file_read", { path: LEDGER_PATH, whole: true }, "k-1"), TOO_LONG(70_000), words("Fixture keeper: rope and tar.")],
    }),
  });
  const { outcome, sink } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");
  expect(sink.lines.map((line) => line.line).filter((line) => line.startsWith("A request of "))).toEqual(["A request of keeper was longer than its model takes. Making room in it and sending it again."]);
});

test("while the turn's run is open, a piece tagged with it is told the chat is in play where the turn began within the long lifetime of the session's turn before", async () => {
  const HOUR = 3_600_000;
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    cacheLong: HOUR,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({ chief: [reply("Fixture reply: the first lamp."), say("@keeper", "Fixture words: trim the lamp.", true, "s-1"), reply("Fixture reply: the second lamp.")], keeper: [words("Fixture keeper: the lamp is trimmed.")] }, asked),
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  s.clock.advance(HOUR - 1);
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome.status).toBe("released");
  expect(asked.filter((r) => whom(r) === "keeper").map((r) => r.options.cache?.inPlay)).toEqual([true]);
});

test("while the turn's run is open, a piece tagged with it reads the turn's facts: a rule of its agent on the reply the turn still owes fires", async () => {
  const s = await stage({
    durable: true,
    files: {
      ".agents/chief.md": chief("say"),
      ".agents/keeper.md": standing("keeper"),
      ".rules/owed.md": "---\ndescription: Fixture - the player is still owed a reply.\nagents: [keeper]\nfact: reply.owed > 0\nat: run-start\n---\nFixture rule: the player still waits.\n",
    },
    answers: by({ chief: [say("@keeper", "Fixture words: trim the lamp.", true, "s-1"), reply("Fixture reply: the lamp is trimmed.")], keeper: [words("Fixture keeper: the lamp is trimmed.")] }),
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.trace.of("rule_fired").filter((record) => record.event.firing.rule === "owed").map((record) => [record.event.firing.agent.key, record.event.firing.fact])).toEqual([["keeper", { name: "reply.owed", value: { count: 1 } }]]);
});

test("while the turn's run is open, what a piece tagged with it has its helpers do is in the turn's progress lines", async () => {
  const progress = "---\ndescription: Fixture progress lines.\nformat: lines\n---\ndelegate: Asking {{name}}.\n";
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "delegate"), ".agents/scribe.md": SCRIBE, ".prompts/progress.md": progress },
    answers: by({
      chief: [say("@keeper", "Fixture words: count the lamps.", true, "s-1"), reply("Fixture reply: the lamps are counted.")],
      keeper: [call("delegate", { agent: "scribe", brief: "Fixture brief: count the lamps." }, "d-1"), words("Fixture keeper: three lamps.")],
      scribe: [words("Fixture scribe: three.")],
    }),
  });
  const { outcome, sink } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");
  expect(sink.lines.map((line) => line.line)).toEqual(["Asking scribe."]);
});

test("while the turn's run is open, a lore entry a piece tagged with it reads whole is kept in the session's cache as the turn's work", async () => {
  const BELL = "Fixture lore: the drowned bell lies under the harbour and rings in storms.";
  const writes: string[] = [];
  const s = await stage({
    durable: true,
    filesPort: (inner) => ({
      layers: (scope) => inner.layers(scope),
      readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
      places: (scope, agent) => inner.places(scope, agent),
      find: (scope, query) => inner.find(scope, query),
      read: (scope, path, range) => inner.read(scope, path, range),
      write: (scope, path, op, by) => {
        if (path.startsWith("sessions/s1/cache/lore-")) writes.push(path);
        return inner.write(scope, path, op, by);
      },
    }),
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "lore_read") },
    answers: by({
      chief: [say("@keeper", "Fixture words: read of the bell.", true, "s-1"), reply("Fixture reply: the bell is known.")],
      keeper: [call("lore_read", { ids: ["bell"] }, "l-1"), words("Fixture keeper: it rings in storms.")],
    }),
  });
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: BELL }));

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(answered(s, "keeper", "lore_read").join("\n")).toContain(BELL);
  expect(writes).toEqual([`sessions/s1/cache/${keptLoreFile("bell", BELL)}`]);
});

test("while the turn's run is open, the map of the prompt a piece tagged with it writes is kept as the scene's copy in the session's cache, as the turn's work", async () => {
  const persona = "Fixture persona: Mara is a salvage diver who will not go below the third rope.";
  const prompt: PromptMessage[] = [
    { role: "system", content: "Fixture preset: two paragraphs at most." },
    { role: "system", content: persona },
    { role: "user", content: "I check the rope before the dive." },
  ];
  const blocks: RawBlock[] = [{ name: "Persona", type: "persona_description", role: "system", text: persona, kind: "persona" }];
  const writes: string[] = [];
  const s = await stage({
    durable: true,
    filesPort: (inner) => ({
      layers: (scope) => inner.layers(scope),
      readBytes: (scope, path, span) => inner.readBytes(scope, path, span),
      places: (scope, agent) => inner.places(scope, agent),
      find: (scope, query) => inner.find(scope, query),
      read: (scope, path, range) => inner.read(scope, path, range),
      write: (scope, path, op, by) => {
        if (path.startsWith("sessions/s1/cache/")) writes.push(path);
        return inner.write(scope, path, op, by);
      },
    }),
    files: { ".agents/chief.md": chief("say"), ".agents/keeper.md": standing("keeper", "prompt_map_write") },
    answers: by({
      chief: [say("@keeper", "Fixture words: map the prompt.", true, "s-1"), reply("Fixture reply: the prompt is mapped.")],
      keeper: [call("prompt_map_write", { slices: [{ marker: "persona", kind: "persona", line: "Who the player's character is.", behaviour: "fixed", parts: ["Persona"] }] }, "m-1"), words("Fixture keeper: mapped.")],
    }),
  });
  const req = request("t1", { lead: "chief", prompt });
  await s.host.givePrompt(req.scope, { messages: prompt, blocks });
  expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
  expect(s.trace.of("tool_ended").filter((record) => record.agent?.key === "keeper" && record.event.tool === "prompt_map_write").map((record) => record.event.result.error === true)).toEqual([false]);
  expect(writes.filter((path) => path.startsWith("sessions/s1/cache/prompt-map"))).toHaveLength(1);
});

/** A host's sink that breaks at the first progress line it is given. */
class BrokenSink extends WatchedSink {
  override progress(_line: string): void {
    throw new Error("Fixture: the host's sink broke.");
  }
}

test("a run of a turn that breaks before it has read its limits marks what the turn spent with its earlier runs' counts in it: the turn's next run counts on from all of it", async () => {
  const s = await stage({
    config: "limits:\n  turn:\n    calls: 3\n",
    files: { ".agents/chief.md": chief("lamp_check") },
    tools: TOOLS,
    answers: by({ chief: [call("lamp_check", {}, "c-1"), reply("Fixture reply: the first lamp."), call("lamp_check", {}, "c-2"), call("lamp_check", {}, "c-3"), reply("Fixture reply: never sent.")] }),
  });
  // Its first run makes two calls.
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome).toMatchObject({ status: "released", usage: { calls: 2 } });
  // A continue whose host's sink breaks at its first line, before the run has read its limits.
  expect((await s.turn(request("t1", { lead: "chief", kind: "continue" }), new BrokenSink(s.clock))).outcome.status).toBe("failed");
  // The next continue counts on from the turn's two calls: it makes one, the turn's third, and is at its limit.
  expect((await s.turn(request("t1", { lead: "chief", kind: "continue" }))).outcome).toMatchObject({ status: "limit", limit: { limit: "calls", per: "turn", max: 3, value: 3 } });
});
