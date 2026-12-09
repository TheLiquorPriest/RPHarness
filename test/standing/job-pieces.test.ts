// A job and the pieces of standing sessions' work its words wake (the patch's design, 4.44's rulings):
// its first agent gives its place in the chat's line back once its work is over, while the job waits
// on what it woke; its time does not run while it waits in that line, for its own session's piece as
// for its first agent; and a piece its words woke is its work, held to its limits, its pause, its time
// and its stop, while the open turn that piece is tagged with does not count it. What the job reports
// it spent is its own agents' alone: the piece reports its own through its own run. What its limits
// counted is kept on its record as each call counted into them ends, the piece's too, and a job gone
// on with, after its limit or after a restart cut it off, counts its limits on from it. Every name and
// text is invented.
import { expect, test } from "bun:test";
import type { JobView } from "../../src/contract";
import { type Answer, gate, type RecordedRequest } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, request, type Stage, stage, USER } from "../harness/support";
import { userHarness } from "../jobs/support";
import { whose } from "./support";

function chief(tools: string): string {
  return `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\n---\nFixture chief: you run the turn.\n`;
}

function scout(tools: string): string {
  return `---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: [${tools}]\n---\nFixture scout: walk where you are sent.\n`;
}

/** A standing definition of a fixture: its name, the tools it holds, and the words its requests are known by. */
function standing(name: string, tools = ""): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\nstanding: true\ntools: [${tools}]\n---\nFixture ${name}: you keep your post.\n`;
}

const TOOLS: Record<string, HostToolFixture> = { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: the lamp is lit." }] }) } };
const NAMES = ["keeper", "watch", "scout", "chief"] as const;
type Name = (typeof NAMES)[number];
const SCOPE = request("t1").scope;
/** The states a job ends in. */
const OVER: Partial<Record<JobView["state"], true>> = { done: true, failed: true, cancelled: true, "off-path": true, interrupted: true };

const call = (tool: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call: tool, args: args as never, id }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });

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

/** Starts a job of the chat, under the turn t1. */
async function started(s: Stage, agent: string, brief: string, limits?: JobView["limits"]): Promise<string> {
  const job = await s.harness.jobs.start(SCOPE, { agent, brief, ...(limits !== undefined ? { limits } : {}) });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  return job.id;
}

/** Waits until the job has ended, and gives its view. */
async function over(s: Stage, id: string): Promise<JobView> {
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.id === id && OVER[record.event.job.state] === true);
  const view = await s.harness.jobs.get(USER, id);
  if (view === undefined) throw new Error(`The job ${id} is not found.`);
  return view;
}

/** Lets the event loop turn until `holds` does, the clock standing. */
async function until(s: Stage, holds: () => Promise<boolean> | boolean): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await holds()) return;
    await s.clock.idle();
  }
  throw new Error("What was waited for never came to pass.");
}

test("with one place in the chat's line, a job whose agent says to a session and ends gives its place back: the session's piece works, and the piece and the job both end", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper"), "config.yml": "limits:\n  chat:\n    agentsAtOnce: 1\n" },
    answers: by({ scout: [call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"), words("Fixture scout: word is sent.")], keeper: [words("Fixture keeper: the lamp is trimmed.")] }),
  });

  const id = await started(s, "scout", "Fixture brief: send word to the keeper.");

  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(await over(s, id)).toMatchObject({ state: "done" });
});

test("a job's time does not run while its agent waits in the chat's line: held there past its time, it works once the place is free and ends at no limit", async () => {
  const watch = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/watch.md": standing("watch"), ".agents/scout.md": scout(""), "config.yml": "limits:\n  chat:\n    agentsAtOnce: 1\n" },
    answers: by({ watch: [{ pieces: [{ hold: watch }, { text: "Fixture watch: all is quiet." }] }], scout: [words("Fixture scout: the path is clear.")] }),
  });
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.")).toBe("woken");
  await calling(s, "watch");
  const id = await started(s, "scout", "Fixture brief: walk the cliff path.", { time: 60 });
  await s.trace.seen((record) => record.event.kind === "run_started" && record.event.run === "job");
  await s.clock.idle();

  s.clock.advance(120_000);
  watch.open();

  const view = await over(s, id);
  expect(view.state).toBe("done");
  expect(view.limit).toBeUndefined();
});

test("a job's time does not run while the piece of its own session waits in the chat's line: held there past its time, it works once the place is free and the job ends at no limit", async () => {
  const watch = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/watch.md": standing("watch"), ".agents/keeper.md": standing("keeper"), "config.yml": "limits:\n  chat:\n    agentsAtOnce: 1\n" },
    answers: by({ watch: [{ pieces: [{ hold: watch }, { text: "Fixture watch: all is quiet." }] }], keeper: [words("Fixture keeper: the lamp is trimmed.")] }),
  });
  expect(await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.")).toBe("woken");
  await calling(s, "watch");
  const id = await started(s, "keeper", "Fixture brief: trim the lamp.", { time: 60 });
  // The job's agent stands: its session's piece is the job's work, waiting for the place the watch holds.
  await until(s, async () => (await s.harness.sessions.standing(USER, CHAT)).some((view) => view.key === "keeper" && view.state !== "idle"));
  await s.clock.idle();

  s.clock.advance(120_000);
  watch.open();

  const view = await over(s, id);
  expect(view.state).toBe("done");
  expect(view.limit).toBeUndefined();
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
});

test("a piece a job's words woke is the job's work: it counts toward the job's limits and ends at them, and the open turn it is tagged with does not count it", async () => {
  const lead = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": chief("lamp_check"), ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper", "lamp_check"), "config.yml": "limits:\n  turn:\n    calls: 2\n" },
    tools: TOOLS,
    answers: by({
      chief: [{ pieces: [{ hold: lead }, { call: "lamp_check", args: {}, id: "c-1" }] }, words("<reply>Fixture reply: the lamp is seen to.</reply>")],
      scout: [call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"), words("Fixture scout: word is sent.")],
      keeper: [call("lamp_check", {}, "k-1"), words("Fixture keeper: never said.")],
    }),
  });
  const turn = s.turn(request("t1", { lead: "chief" }));
  await calling(s, "chief");

  // The job's two calls and the piece's first make the job's three: the piece's next request is not made.
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.", { calls: 3 });
  expect(await ended(s, "keeper")).toEqual({ status: "limit", limit: expect.objectContaining({ limit: "calls", per: "job", max: 3 }) });
  await over(s, id);

  // The turn counted its lead's calls alone: its second is made.
  lead.open();
  expect((await turn).outcome).toMatchObject({ status: "released", usage: { calls: 2 } });
});

test("a piece a job's words woke is stopped by the job's stop", async () => {
  const held = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper") },
    answers: by({ scout: [call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"), words("Fixture scout: word is sent.")], keeper: [{ pieces: [{ hold: held }, { text: "Fixture keeper: never said." }] }] }),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.");
  await calling(s, "keeper");
  // The job's agent has ended: the job waits on the piece its words woke.
  await s.trace.seen((record) => record.agent?.definition === "scout" && record.event.kind === "agent_ended");

  await s.harness.jobs.cancel(USER, id);

  expect(await ended(s, "keeper")).toEqual({ status: "stopped" });
  expect(await over(s, id)).toMatchObject({ state: "cancelled" });
});

test("a job that woke a piece reports its own agents' calls alone: the piece's are reported by its own run", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({ scout: [call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"), words("Fixture scout: word is sent.")], keeper: [call("lamp_check", {}, "k-1"), words("Fixture keeper: the lamp is trimmed.")] }),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.");

  expect(await over(s, id)).toMatchObject({ state: "done", usage: { calls: 2 } });
  const piece = s.trace.of("run_started").find((record) => record.event.run === "stretch")?.run;
  expect(piece).toBeDefined();
  expect(s.trace.of("run_ended").find((record) => record.run === piece)?.event.outcome.usage).toMatchObject({ calls: 2 });
});

test("a job's pause holds a piece its words woke before its next request, and its letting go lets the piece go on", async () => {
  const held = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({ scout: [call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"), words("Fixture scout: word is sent.")], keeper: [{ pieces: [{ hold: held }, { call: "lamp_check", args: {}, id: "k-1" }] }, words("Fixture keeper: the lamp is trimmed.")] }, asked),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.");
  await calling(s, "keeper");
  expect(s.harness.live.pause(USER, id)).toBe(true);

  held.open();
  await s.trace.seen((record) => record.agent?.key === "keeper" && record.event.kind === "paused");
  expect(asked.filter((r) => whom(r) === "keeper")).toHaveLength(1);

  expect(s.harness.live.letGo(USER, id)).toBe(true);
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  expect(await over(s, id)).toMatchObject({ state: "done" });
});

test("a job's time running out reaches a piece its words woke while it is at work: it ends at that limit, and so does the job", async () => {
  const held = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper") },
    answers: by({ scout: [call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"), words("Fixture scout: word is sent.")], keeper: [{ pieces: [{ hold: held }, { text: "Fixture keeper: the lamp is trimmed." }] }] }),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.", { time: 60 });
  await calling(s, "keeper");
  // The job's agent has ended: the job waits on the piece its words woke, its clock running.
  await s.trace.seen((record) => record.agent?.definition === "scout" && record.event.kind === "agent_ended");
  await s.clock.idle();

  s.clock.advance(60_000);
  held.open();

  expect(await ended(s, "keeper")).toEqual({ status: "limit", limit: expect.objectContaining({ limit: "time", per: "job" }) });
  expect(await over(s, id)).toMatchObject({ limit: { limit: "time", per: "job" } });
});

test("a job whose piece spent most of its limit, carried on with one call more, is held to what is left: its limits go on from what they counted, its report from its own agents' spend", async () => {
  const round = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say, lamp_check"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by(
      {
        scout: [
          call("say", { to: "@keeper", text: "Fixture words: trim the lamp." }, "s-1"),
          { pieces: [{ hold: round }, { call: "lamp_check", args: {}, id: "c-1" }] },
          call("lamp_check", {}, "c-2"),
          call("lamp_check", {}, "c-3"),
          words("Fixture scout: never said."),
        ],
        keeper: [call("lamp_check", {}, "k-1"), words("Fixture keeper: the lamp is trimmed.")],
      },
      asked,
    ),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.", { calls: 4 });
  // The job's two calls and its piece's two make its four: its next is not made.
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  round.open();
  expect(await over(s, id)).toMatchObject({ limit: { limit: "calls", per: "job", max: 4, value: 4 }, usage: { calls: 2 }, counted: { calls: 4 } });

  const carried = await s.harness.jobs.carryOn(USER, id, { calls: 1 });
  expect(carried).toMatchObject({ id });
  await s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.id === id && record.event.job.state === "done").length >= 2);

  // One call more of its five: the next is not made.
  expect(await s.harness.jobs.get(USER, id)).toMatchObject({ state: "done", limit: { limit: "calls", per: "job", max: 5, value: 5 }, usage: { calls: 3 }, counted: { calls: 5 } });
  expect(asked.filter((r) => whom(r) === "scout")).toHaveLength(3);
});

test("a job that waits while a piece its words woke works, cut off by a restart after a call of the piece's ended, has that call in what its record says its limits counted", async () => {
  const held = gate();
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by({
      scout: [{ pieces: [{ call: "say", args: { to: "@keeper", text: "Fixture words: trim the lamp.", wait: true } as never, id: "s-1" }], usage: { input: 100, output: 10 } }, words("Fixture scout: the lamp is trimmed.")],
      keeper: [{ pieces: [{ call: "lamp_check", args: {} as never, id: "k-1" }], usage: { input: 200, output: 20 } }, { pieces: [{ hold: held }, { text: "Fixture keeper: the lamp is trimmed." }] }],
    }),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.");
  // The keeper's first call has ended and its second is under way, while the job's agent waits on its answer.
  await calling(s, "keeper", 2);
  await s.harness.jobs.list({ user: USER });

  const { harness } = userHarness(s, {});
  try {
    expect(await harness.jobs.get(USER, id)).toMatchObject({ state: "interrupted", usage: { calls: 1, input: 100, output: 10 }, counted: { calls: 2, input: 300, output: 30 } });
  } finally {
    held.open();
    await harness.close();
  }
});

test("a job a restart cut off after a piece its words woke had spent, gone on with after the restart, counts its limits on from what they had counted", async () => {
  const round = gate();
  const first = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/scout.md": scout("say, lamp_check"), ".agents/keeper.md": standing("keeper", "lamp_check") },
    tools: TOOLS,
    answers: by(
      {
        scout: [
          call("say", { to: "@keeper", text: "Fixture words: trim the lamp.", wait: false }, "s-1"),
          { pieces: [{ hold: round }, { text: "Fixture scout: never said." }] },
          call("lamp_check", {}, "c-1"),
          call("lamp_check", {}, "c-2"),
          call("lamp_check", {}, "c-3"),
          words("Fixture scout: never said."),
        ],
        keeper: [{ pieces: [{ hold: first }, { call: "lamp_check", args: {} as never, id: "k-1" }] }, words("Fixture keeper: the lamp is trimmed.")],
      },
      asked,
    ),
  });
  const id = await started(s, "scout", "Fixture brief: send word to the keeper.", { calls: 5 });
  // Its own second call is under way before its piece's calls end: its limits count its two and the piece's two.
  await s.trace.seen(() => s.trace.of("call_started").filter((record) => record.agent?.definition === "scout").length >= 2);
  first.open();
  expect(await ended(s, "keeper")).toEqual({ status: "done" });
  await s.harness.jobs.list({ user: USER });
  expect(await s.harness.jobs.get(USER, id)).toMatchObject({ state: "running", counted: { calls: 4 } });

  await s.restart(true);
  const before = asked.length;
  // The user's first call finds it under way in its database: it goes on, its limits from the four they had counted.
  await s.harness.jobs.list({ user: USER });
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === id && OVER[record.event.job.state] === true));

  expect(await s.harness.jobs.get(USER, id)).toMatchObject({ state: "done", limit: { limit: "calls", per: "job", max: 5, value: 5 } });
  expect(asked.slice(before).filter((r) => whom(r) === "scout")).toHaveLength(1);
});
