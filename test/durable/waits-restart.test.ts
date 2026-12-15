// A restart in the middle of each kind of wait, with every wait parked as a call in Pi's record
// (the patch's design, 4.01-pi.md section 6.2, E; task 4.89, its design's section 7). The process is
// killed while it waits (this file run again as that process, `WAITS_CHILD`, the case in
// `WAITS_CASE`); over the folder it left, each wait ends as it would have: a lead's `say` that waits
// is answered by the GM's piece, a wait into a window by every member it woke, a `task` by both its
// pieces with the one that had ended not run again, a person's question by the GM's words, the
// owner's approval asked again and the call run once, a `listen` by what it waited for, a paused
// session stays held, a piece waiting for a place takes its words at the next words to it, and a
// speaker stopped while waiting on a window receives each member's late answer as words before its
// next piece. A piece's helper cut by a restart is in `pieces-restart.test.ts`. Every name and text
// is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalAsk, ApprovalSettled, ApprovalsPort, TraceRecord } from "../../src/contract";
import { type Answer, gate, type RecordedRequest, type Reply } from "../../src/testing/rig";
import { CHAT, type HostToolFixture, request, type Stage, stage, stageAt, textOf, USER } from "../harness/support";
import { all, until, whose } from "../standing/support";

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say, listen, window, task, lamp_light]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: [say, window, lamp_check]\n---\nFixture GM: rule on what you are asked.\n";
const WATCH = "---\nname: watch\ndescription: Fixture watch.\nmodel: default\nstanding: true\ntools: [ask_author, lamp_check]\n---\nFixture watch: you watch the shore.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture keeper: you keep the lamp.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: [lamp_check]\n---\nFixture scribe: read what you are handed.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/watch.md": WATCH, ".agents/keeper.md": KEEPER, ".agents/scribe.md": SCRIBE };

const REPLY = "<reply>Fixture reply: the lamp is lit.</reply>";
const GO_ON = "Fixture words: go on.";
const GM_DONE = "Fixture GM: the light is sound.";
const WATCH_DONE = "Fixture watch: the shore is clear.";
const KEEPER_DONE = "Fixture keeper: the wick is trimmed.";
const SCRIBE_A = "Fixture scribe: the log is read.";
const SCRIBE_B = "Fixture scribe: the chart is read.";
const QUESTION = "Fixture question: may I leave the shore?";
const GM_ANSWER = "Fixture GM: stay until the tide turns.";
const LIT = "Fixture: the lamp is lit.";

/** Whose request it is, by its definition's words. */
type Whom = "chief" | "gm" | "watch" | "keeper" | "scribe";

function who(r: RecordedRequest): Whom {
  const system = whose(r);
  if (system.includes("Fixture GM:")) return "gm";
  if (system.includes("Fixture watch:")) return "watch";
  if (system.includes("Fixture keeper:")) return "keeper";
  if (system.includes("Fixture scribe:")) return "scribe";
  return "chief";
}

/** The answer a request gives the call `id`, as text; "" where it holds none. */
function resultOf(r: RecordedRequest, id: string): string {
  return r.messages
    .filter((message) => message.role === "toolResult" && message.toolCallId === id)
    .map((message) => textOf(message))
    .join("\n");
}

/** A host tool that never finishes. */
const HANGS: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: () => new Promise(() => undefined) };
/** The same tool after the restart: it answers. */
const CHECKS: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: LIT }] }) };

/** The cases that kill a process in the middle of a wait. */
type Case = "say" | "window" | "task" | "ask" | "approval" | "listen" | "paused" | "place";

/** Whether a trace record is `kind` of the session or agent `key`. */
function of(key: string, kind: TraceRecord["event"]["kind"]): (record: TraceRecord) => boolean {
  return (record) => record.event.kind === kind && (record.agent?.key === key || record.agent?.definition === key);
}

/** A tool call of `tool` began, by `key`. */
function calling(key: string, tool: string): (record: TraceRecord) => boolean {
  return (record) => record.event.kind === "tool_started" && record.event.tool === tool && (record.agent?.key === key || record.agent?.definition === key);
}

/** The host's approvals port: every lane set to Confirm, each question kept (the owner's word comes through the harness), and what it was told; in the process that is killed, ready is said as a question is kept. */
function approvals(): ApprovalsPort & { told: ApprovalAsk[]; settledWith: [string, ApprovalSettled][] } {
  const told: ApprovalAsk[] = [];
  const settledWith: [string, ApprovalSettled][] = [];
  return {
    told,
    settledWith,
    permission: async () => "confirm",
    asked: async (_scope, ask) => {
      told.push(ask);
      if (process.env.WAITS_CHILD !== undefined) process.stdout.write("ready\n");
      return undefined;
    },
    settled: async (_scope, id, how) => void settledWith.push([id, how]),
  };
}

/** The process that is killed: it plays `name` until its wait stands, says `ready`, and waits to be killed. */
async function child(name: Case, dir: string): Promise<void> {
  const counts: Record<Whom, number> = { chief: 0, gm: 0, watch: 0, keeper: 0, scribe: 0 };
  const lamp_light: HostToolFixture = { tier: "write", lane: "lamp", description: "Fixture: lights the lamp.", run: async () => ({ content: [{ type: "text", text: LIT }] }) };
  const answer: Answer = (r) => {
    const whom = who(r);
    const n = (counts[whom] += 1);
    switch (name) {
      case "say":
        if (whom === "gm") return { pieces: [{ text: "Fixture GM: I look into it." }, { call: "lamp_check", args: {}, id: "l-gm" }] };
        return { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: is the light sound?", wait: true }, id: "s-1" }] };
      case "window":
        if (whom === "watch") return { pieces: [{ text: WATCH_DONE }] };
        if (whom === "keeper") return { pieces: [{ text: "Fixture keeper: I look to the wick." }, { call: "lamp_check", args: {}, id: "l-keeper" }] };
        if (n === 1) return { pieces: [{ call: "window", args: { make: { name: "lamp-room", life: "scene", members: [{ who: "@watch", as: "writer" }, { who: "@keeper", as: "writer" }] } }, id: "w-1" }] };
        return { pieces: [{ call: "say", args: { to: "lamp-room", text: "Fixture words: see to the lamp.", wait: true, wake: true }, id: "s-1" }] };
      case "task":
        if (whom === "scribe") return all(r).includes("Fixture brief: read the log.") ? { pieces: [{ text: SCRIBE_A }] } : { pieces: [{ text: "Fixture scribe: I look at the chart." }, { call: "lamp_check", args: {}, id: "l-scribe" }] };
        return { pieces: [{ call: "task", args: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the log." }, { brief: "Fixture brief: read the chart." }] }, id: "k-1" }] };
      case "ask":
        if (whom === "gm") return n === 1 ? { pieces: [{ call: "say", args: { to: "@watch", text: "Fixture GM: is the shore clear?", wait: true }, id: "g-1" }] } : { pieces: [{ call: "lamp_check", args: {}, id: "l-gm" }] };
        if (whom === "watch") return n === 1 ? { pieces: [{ call: "ask_author", args: { question: QUESTION, searched: "Fixture: the shore." }, id: "a-1" }] } : { pieces: [{ text: "Fixture watch: I wait." }] };
        return n === 1 ? { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: ask the watch." }, id: "s-1" }] } : { pieces: [{ text: REPLY }] };
      case "approval":
        return { pieces: [{ call: "lamp_light", args: {}, id: "w-1" }] };
      case "listen":
        if (whom === "watch") return { pieces: [{ text: "Fixture watch: I look out." }, { call: "lamp_check", args: {}, id: "l-watch" }] };
        return n === 1 ? { pieces: [{ call: "say", args: { to: "@watch", text: "Fixture words: watch the shore." }, id: "s-1" }] } : { pieces: [{ call: "listen", args: { until: ["@watch"] }, id: "h-1" }] };
      case "paused":
        return { pieces: [{ text: KEEPER_DONE }] };
      case "place":
        return { pieces: [{ text: "Fixture watch: I look out." }, { call: "lamp_check", args: {}, id: "l-watch" }] };
    }
  };
  const port = name === "approval" ? approvals() : undefined;
  const s = await stageAt(dir, { durable: true, files: FILES, ...(name === "place" ? { config: "limits:\n  chat:\n    agentsAtOnce: 1\n" } : {}), tools: { lamp_check: HANGS, lamp_light }, ...(port !== undefined ? { approvals: port } : {}), answers: Array(16).fill(answer) });
  const ready = (): void => void process.stdout.write("ready\n");
  switch (name) {
    case "say":
      void s.turn(request("t1", { lead: "chief" }));
      await s.trace.seen(calling("gm", "lamp_check"));
      return ready();
    case "window":
      void s.turn(request("t1", { lead: "chief" }));
      await s.trace.seen(of("watch", "agent_ended"));
      await s.trace.seen(calling("keeper", "lamp_check"));
      return ready();
    case "task":
      void s.turn(request("t1", { lead: "chief" }));
      await s.trace.seen((record) => record.event.kind === "agent_ended" && record.agent?.definition === "scribe");
      await s.trace.seen(calling("scribe", "lamp_check"));
      return ready();
    case "ask":
      void s.turn(request("t1", { lead: "chief" }));
      await s.trace.seen(calling("gm", "lamp_check"));
      return ready();
    case "approval":
      // Ready is said by the port, as the question is kept.
      void s.turn(request("t1", { lead: "chief" }));
      return;
    case "listen":
      void s.turn(request("t1", { lead: "chief" }));
      await s.trace.seen(calling("watch", "lamp_check"));
      await s.trace.seen(calling("chief", "listen"));
      return ready();
    case "paused":
      // Words that do not wake make the session known to the owner's hand; he holds it; his words then begin a piece, which waits before its first request.
      await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture note: the oil is low.", { wake: false });
      if (!(await s.harness.live.pauseSession(USER, CHAT, "keeper"))) throw new Error("The keeper could not be held.");
      await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words: trim the wick.");
      await s.trace.seen(of("keeper", "paused"));
      return ready();
    case "place":
      // One place in the chat: the watch holds it in a tool that never finishes, and the keeper's piece waits for it.
      await s.harness.live.tell(USER, CHAT, "@watch", "Fixture words: watch the shore.");
      await s.trace.seen(calling("watch", "lamp_check"));
      await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words before the restart: trim the wick.");
      // A piece's wait for a place is traced by nothing: its session's state is read until it shows at work. This is the process that is killed, so the poll costs the test nothing past it.
      while (!(await s.harness.sessions.standing(USER, CHAT)).some((view) => view.key === "keeper" && view.state !== "idle")) await Bun.sleep(5);
      return ready();
  }
}

if (process.env.WAITS_CHILD !== undefined) {
  await child(process.env.WAITS_CASE as Case, process.env.WAITS_CHILD);
} else {
  /** Runs `name` in a process of its own until its wait stands, then kills it, and gives the folder it left. */
  async function crashed(name: Case): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-waits-"));
    const process_ = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, WAITS_CHILD: dir, WAITS_CASE: name }, stdout: "pipe", stderr: "inherit" });
    const reader = process_.stdout.getReader();
    let heard = "";
    while (!heard.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    process_.kill(9);
    await process_.exited;
    expect(heard).toContain("ready");
    return dir;
  }

  /** The folder `name`'s crash left, as RPH started again finds it, with its requests kept by whom they are, each answered by `answers`. */
  async function after(name: Case, answers: (whom: Whom, n: number, r: RecordedRequest) => Reply, extra: { approvals?: ApprovalsPort; tools?: Record<string, HostToolFixture> } = {}): Promise<{ s: Stage; asked: Record<Whom, RecordedRequest[]> }> {
    const dir = await crashed(name);
    const asked: Record<Whom, RecordedRequest[]> = { chief: [], gm: [], watch: [], keeper: [], scribe: [] };
    const answer: Answer = (r) => {
      const whom = who(r);
      asked[whom].push(r);
      return answers(whom, asked[whom].length, r);
    };
    const s = await stageAt(dir, { durable: true, files: FILES, ...(name === "place" ? { config: "limits:\n  chat:\n    agentsAtOnce: 1\n" } : {}), tools: { lamp_check: CHECKS, ...extra.tools }, ...(extra.approvals !== undefined ? { approvals: extra.approvals } : {}), answers: Array(16).fill(answer) });
    return { s, asked };
  }

  /** The turn `t1` gone on with, as the host goes on with a turn a restart cut. */
  async function wentOn(s: Stage): Promise<void> {
    await s.turn(request("t1", { lead: "chief", resume: {} }));
  }

  /** The words a session is told after the restart, that the turn it was cut in goes on, and its piece's end. */
  async function told(s: Stage, key: string): Promise<void> {
    await s.harness.live.tell(USER, CHAT, `@${key}`, GO_ON, { session: "s1", turn: "t1" });
    await s.trace.seen(of(key, "agent_ended"));
  }

  test("a lead's say that waits on the GM, cut by a restart while the GM's piece works, is answered by the GM's piece once the GM is told the turn goes on and the turn is gone on with", async () => {
    const { s, asked } = await after("say", (whom) => ({ pieces: [{ text: whom === "gm" ? GM_DONE : REPLY }] }));
    try {
      await told(s, "gm");
      await wentOn(s);
      expect(asked.gm).toHaveLength(1);
      expect(s.trace.of("stretch_began").filter(r => r.event.stretch.key === "gm")).toHaveLength(0);
      for (const text of ["Fixture words: is the light sound?", GO_ON]) expect(all(asked.gm[0]!).split(text)).toHaveLength(2);
      expect((await s.harness.sessions.standing(USER, CHAT)).find(view => view.key === "gm")).toMatchObject({
        stretches: 1, waiting: { words: 0, payloads: 0 },
      });
      expect(asked.chief.length).toBeGreaterThan(0);
      expect(resultOf(asked.chief[0]!, "s-1")).toContain(GM_DONE);
    } finally {
      await s.close();
    }
  });

  test("a wait into a window with two members woken, cut by a restart after one answered, is answered by both once the other is told the turn goes on", async () => {
    const { s, asked } = await after("window", (whom) => ({ pieces: [{ text: whom === "keeper" ? KEEPER_DONE : whom === "watch" ? WATCH_DONE : REPLY }] }));
    try {
      await told(s, "keeper");
      await wentOn(s);
      // The watch had answered before the restart: it is not asked again.
      expect(asked.watch).toHaveLength(0);
      expect(resultOf(asked.chief[0]!, "s-1")).toContain(WATCH_DONE);
      expect(resultOf(asked.chief[0]!, "s-1")).toContain(KEEPER_DONE);
    } finally {
      await s.close();
    }
  });

  test("a task of two pieces, cut by a restart after one ended, is answered by both once the turn is gone on with, and the piece that had ended is not run again", async () => {
    const { s, asked } = await after("task", (whom) => ({ pieces: [{ text: whom === "scribe" ? SCRIBE_B : REPLY }] }));
    try {
      await wentOn(s);
      expect(asked.scribe.every((r) => !all(r).includes("Fixture brief: read the log."))).toBe(true);
      expect(resultOf(asked.chief[0]!, "k-1")).toContain(SCRIBE_A);
      expect(resultOf(asked.chief[0]!, "k-1")).toContain(SCRIBE_B);
    } finally {
      await s.close();
    }
  });

  test("a person's question to the GM that woke it and waits on it, cut by a restart before the GM answered, is answered by the GM's words once the GM goes on", async () => {
    const { s, asked } = await after("ask", (whom, n) => {
      if (whom === "gm") return n === 1 ? { pieces: [{ call: "say", args: { to: "@watch", text: GM_ANSWER }, id: "g-2" }] } : { pieces: [{ text: "Fixture GM: done." }] };
      return { pieces: [{ text: whom === "watch" ? WATCH_DONE : REPLY }] };
    });
    try {
      await s.harness.live.tell(USER, CHAT, "@gm", GO_ON, { session: "s1", turn: "t1" });
      await s.trace.seen(of("watch", "agent_ended"));
      expect(asked.watch.length).toBeGreaterThan(0);
      expect(resultOf(asked.watch[0]!, "a-1")).toContain(GM_ANSWER);
    } finally {
      await s.close();
    }
  });

  test("the owner's approval of a call in a turn, cut by a restart while it waited, stays kept: it is told again with the same question once the turn is gone on with, and on his yes the call runs once and the turn is answered", async () => {
    let ran = 0;
    const port = approvals();
    const lamp_light: HostToolFixture = {
      tier: "write",
      lane: "lamp",
      description: "Fixture: lights the lamp.",
      run: async () => {
        ran += 1;
        return { content: [{ type: "text", text: LIT }] };
      },
    };
    const { s, asked } = await after("approval", () => ({ pieces: [{ text: REPLY }] }), { approvals: port, tools: { lamp_light } });
    try {
      const going = s.turn(request("t1", { lead: "chief", resume: {} }));
      // The question is told to the host, not the trace: waited for as it comes.
      await until(s, () => port.told.length > 0);
      expect(port.told.map((one) => one.callId)).toEqual(["w-1"]);
      expect(await s.harness.approvals.answer(USER, port.told[0]!.id, { go: true })).toEqual({ answered: true });
      expect((await going).outcome.status).toBe("released");
      expect(ran).toBe(1);
      expect(resultOf(asked.chief[0]!, "w-1")).toContain(LIT);
      expect(port.settledWith).toEqual([[port.told[0]!.id, { answered: { go: true } }]]);
    } finally {
      await s.close();
    }
  });

  test("a lead's listen until the watch rests, cut by a restart while the watch's piece works, is answered with the watch's answer once the watch is told the turn goes on and the turn is gone on with", async () => {
    const { s, asked } = await after("listen", (whom) => ({ pieces: [{ text: whom === "watch" ? WATCH_DONE : REPLY }] }));
    try {
      await told(s, "watch");
      await wentOn(s);
      expect(resultOf(asked.chief[0]!, "h-1")).toContain(WATCH_DONE);
    } finally {
      await s.close();
    }
  });

  test("one selected session resumes among 43 resting standing sessions without waking its peers", async () => {
    const names = Array.from({ length: 43 }, (_, i) => `keeper${i}`);
    const files = Object.fromEntries(names.map(name => [`.agents/${name}.md`, KEEPER.replace("name: keeper", `name: ${name}`)]));
    const s = await stage({ durable: true, files, answers: [{ pieces: [{ text: KEEPER_DONE }] }] });
    const selected = names[37]!;
    try {
      for (const name of names) await s.harness.live.tell(USER, CHAT, `@${name}`, `note-for-${name}`, { wake: false });
      expect(await s.harness.live.pauseSession(USER, CHAT, selected)).toBe(true);
      await s.harness.live.tell(USER, CHAT, `@${selected}`, GO_ON);
      await s.trace.seen(of(selected, "paused"));
      expect(s.model.requests).toHaveLength(0);
      await s.restart(true);
      const sessions = await s.harness.sessions.standing(USER, CHAT);
      expect(new Set(sessions.map(session => session.key))).toEqual(new Set(names));
      const cut = s.trace.records.length;
      await s.harness.live.tell(USER, CHAT, `@${selected}`, GO_ON);
      await s.trace.seen(() => s.trace.records.slice(cut).some(of(selected, "paused")));
      expect(s.model.requests).toHaveLength(0);
      expect(await s.harness.live.letGoSession(USER, CHAT, selected)).toBe(true);
      await s.trace.seen(() => s.trace.records.slice(cut).some(of(selected, "agent_ended")));
      expect(s.model.requests).toHaveLength(1);
      expect(all(s.model.requests[0]!)).toContain(`note-for-${selected}`);
      expect(all(s.model.requests[0]!)).not.toContain(`note-for-${names[38]}`);
    } finally { await s.close(); }
  });

  test("a standing session the owner held is still held after a restart: words to it begin no request until he lets it go, and what waits shows its piece held by his pause", async () => {
    const { s, asked } = await after("paused", () => ({ pieces: [{ text: KEEPER_DONE }] }));
    try {
      await s.harness.live.tell(USER, CHAT, "@keeper", GO_ON);
      await s.trace.seen((record) => of("keeper", "paused")(record) || of("keeper", "agent_ended")(record));
      expect(asked.keeper).toHaveLength(0);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "stretch", agent: expect.objectContaining({ key: "keeper" }), wait: { on: "hold", reason: "paused" } })]);
      expect(await s.harness.live.letGoSession(USER, CHAT, "keeper")).toBe(true);
      await s.trace.seen(of("keeper", "agent_ended"));
      expect(asked.keeper).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  test("a piece that waited for a place among the chat's agents when a restart came takes the words that woke it at the next words to its session", async () => {
    const { s, asked } = await after("place", (whom) => ({ pieces: [{ text: whom === "keeper" ? KEEPER_DONE : WATCH_DONE }] }));
    try {
      const keeper = async () => (await s.harness.sessions.standing(USER, CHAT)).find(view => view.key === "keeper");
      expect(await keeper()).toMatchObject({ stretches: 1, waiting: { words: 1, payloads: 0 } });
      expect(asked.keeper).toHaveLength(0);
      await s.harness.live.tell(USER, CHAT, "@keeper", "Fixture words after the restart: light the lamp.");
      await s.trace.seen(() => asked.keeper.some((r) => all(r).includes("light the lamp")));
      await s.trace.seen(of("keeper", "agent_ended"));
      expect(asked.keeper).toHaveLength(1);
      const input = all(asked.keeper[0]!);
      const before = "Fixture words before the restart: trim the wick.";
      const after = "Fixture words after the restart: light the lamp.";
      expect(input.split(before)).toHaveLength(2);
      expect(input.split(after)).toHaveLength(2);
      expect(input.indexOf(before)).toBeLessThan(input.indexOf(after));
      expect(s.trace.of("stretch_began").filter(r => r.event.stretch.key === "keeper")).toHaveLength(1);
      expect(await keeper()).toMatchObject({ stretches: 2, waiting: { words: 0, payloads: 0 } });
    } finally {
      await s.close();
    }
  });

  test("a session stopped while it waits on a window's members is given each member's late answer as words, laid before its next piece", async () => {
    const held = { watch: gate(), keeper: gate() };
    const gm: RecordedRequest[] = [];
    const s = await stage({
      durable: true,
      files: FILES,
      answers: Array(12).fill((r: RecordedRequest) => {
        const whom = who(r);
        if (whom === "watch") return { pieces: [{ hold: held.watch }, { text: WATCH_DONE }] };
        if (whom === "keeper") return { pieces: [{ hold: held.keeper }, { text: KEEPER_DONE }] };
        gm.push(r);
        if (gm.length === 1) return { pieces: [{ call: "window", args: { make: { name: "lamp-room", life: "scene", members: [{ who: "@watch", as: "writer" }, { who: "@keeper", as: "writer" }] } }, id: "w-1" }] };
        if (gm.length === 2) return { pieces: [{ call: "say", args: { to: "lamp-room", text: "Fixture GM: see to the lamp.", wait: true, wake: true }, id: "g-1" }] };
        return { pieces: [{ text: GM_DONE }] };
      }),
    });
    expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: see that the lamp is kept.", { session: "s1" })).toBe("woken");
    await s.trace.seen(calling("gm", "say"));
    await s.trace.seen(of("watch", "call_started"));
    await s.trace.seen(of("keeper", "call_started"));
    expect(await s.harness.live.stopSession(USER, CHAT, "gm")).toBe(true);
    await s.trace.seen(of("gm", "agent_ended"));
    held.watch.open();
    held.keeper.open();
    await s.trace.seen(of("watch", "agent_ended"));
    await s.trace.seen(of("keeper", "agent_ended"));
    const before = gm.length;
    expect(await s.harness.live.tell(USER, CHAT, "@gm", "Fixture words: what came of it?", { session: "s1" })).toBe("woken");
    await s.trace.seen(() => s.trace.of("agent_ended").filter((record) => record.agent?.key === "gm").length === 2);
    expect(gm.length).toBeGreaterThan(before);
    expect(all(gm[before]!)).toContain(WATCH_DONE);
    expect(all(gm[before]!)).toContain(KEEPER_DONE);
  });
}
