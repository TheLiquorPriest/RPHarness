// An agent's window (series 1.2's plan, its section 7.2), on the scripted rig: what an agent asks of
// it in one call is put in place at its next request, in one step, through the run's point; a thing
// let go is a line where its text was, a result's call stays with its line, a stretch of work is one
// line, and what is brought back is whole again; a handoff leaves the opening block and one message;
// where nothing is asked the run's own point (compaction) is asked, and what it summarized is gone
// from the window; and what was let go is kept whole, so a window made again puts it back in place.
// The opening block is never touched. Every text is invented; the words are fixtures.
import type { Message } from "@earendil-works/pi-ai";
import { expect, test } from "bun:test";
import type { JsonObject } from "../../src/contract";
import { type LoopTool, RunTrace } from "../../src/loop";
import type { RequestPoint } from "../../src/loop/types";
import { type Asked, type KeptWindow, type LedgerRow, type PlacedThing, Window, type WindowAsk, type WindowWords } from "../../src/loop/window";
import { promptTokens } from "../../src/model/tokens";
import { type Answer, FakeClock, rigAgent, said, scope, terms, textOf, TraceRecorder, user } from "./support";

const agent = { id: "scout-1", definition: "scout" };
const OPENING = "Fixture opening: you read the harbour's records.";
const LORE = "The drowned bell lies under the harbour; it rings in storms.";
const MAP = "Fixture map: the quay, the lamp room and the stairs.";
const BRIEF = `Fixture brief: find out whether the supply boat came.\n\n${LORE}\n\n${MAP}`;
const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`;
const WEATHER = `Fixture weather: ${"a gale from the west, rain by night; ".repeat(12)}`;
const SOUNDING = "Fixture sounding: four fathoms at the bar.";
const FRAYED = "Fixture report: the lead line is frayed.";

/** The fixture's words: a thing let go is one bracketed line, a kept thing a heading over its text. */
const WORDS: WindowWords = {
  line: (name, fields) => (name === "line" ? `[let go: ${String(fields["name"])}, ${String(fields["tokens"])} tokens]` : name === "note_line" ? `[let go: ${String(fields["name"])}; note: ${String(fields["note"])}]` : undefined),
  kept: (fields) => {
    const things = Array.isArray(fields["things"]) ? (fields["things"] as JsonObject[]) : [];
    const note = typeof fields["note"] === "string" ? [`Note: ${fields["note"]}`] : [];
    return [...note, ...things.map((thing) => `## ${String(thing["name"])}\n\n${String(thing["text"])}`)].join("\n\n");
  },
};

/** Where `text` stands in the brief. */
function at(text: string): [number, number] {
  const start = BRIEF.indexOf(text);
  return [start, start + text.length];
}

interface Rig {
  run: Promise<unknown>;
  requests: readonly { messages: Message[] }[];
  recorder: TraceRecorder;
  window: Window;
  brief: Message;
  /** What each `window` call was answered, in order. */
  answers: Asked[];
  /** The ledger as each `window` call found it, before it asked anything. */
  ledgers: LedgerRow[][];
  /** What the window held to keep, taken as a seat's loop takes it (before each request, and at the run's end), latest last. */
  kept: KeptWindow[];
}

/**
 * The agent over its brief, with `look` and `weather` (each a long result), and `window`, which asks
 * the window what the call's arguments say; `inner` stands for compaction, `kept` for what a window
 * made before kept, `words` for the words other than the fixture's, `tools` for more of them.
 */
async function rig(answers: readonly Answer[], options: { inner?: RequestPoint; kept?: KeptWindow; start?: Message[]; things?: (brief: Message) => PlacedThing[]; words?: WindowWords; tools?: LoopTool[] } = {}): Promise<Rig> {
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, scope, "run-1", clock);
  const brief = { role: "user", content: BRIEF, timestamp: 0 } as Message;
  const kept: KeptWindow[] = [];
  const things: PlacedThing[] = options.things?.(brief) ?? [
    { name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [at(LORE)] }] },
    { name: "given:map", kind: "given", places: [{ message: brief, ranges: [at(MAP)] }], piece: { part: "given", name: "map" } },
  ];
  const words = options.words ?? WORDS;
  const window = new Window({ agent, trace, ratio: () => terms.charsPerToken, pictureTokens: () => terms.pictureTokens, weights: () => ({ cached: 0.1, write: 1.25 }), words: async () => words }, [{ message: brief, part: "brief" }], things, options.kept);
  const point = window.point(options.inner);
  const take = (): void => {
    const held = point.kept?.();
    if (held !== undefined) kept.push(held.state as unknown as KeptWindow);
  };
  const asked: Asked[] = [];
  const ledgers: LedgerRow[][] = [];
  const windowTool: LoopTool = {
    name: "window",
    description: "Fixture window.",
    parameters: { type: "object", properties: { letGo: { type: "array" }, bringBack: { type: "array" }, handoff: { type: "object" } } },
    run: async (args, ctx) => {
      ledgers.push(window.ledger().rows);
      const given = args as Partial<WindowAsk>;
      const outcome = await window.ask({ letGo: given.letGo ?? [], bringBack: given.bringBack ?? [], ...(given.handoff !== undefined ? { handoff: given.handoff } : {}) }, ctx.callId);
      asked.push(outcome);
      return said(JSON.stringify(outcome));
    },
  };
  const look: LoopTool = { name: "look", description: "Fixture look.", parameters: { type: "object", properties: {} }, run: async () => said(TIDES) };
  const weather: LoopTool = { name: "weather", description: "Fixture weather.", parameters: { type: "object", properties: {} }, run: async () => said(WEATHER) };
  // An answer with a report after it: the model reads two parts of text.
  const sound: LoopTool = { name: "sound", description: "Fixture sounding.", parameters: { type: "object", properties: {} }, run: async () => ({ ...said(SOUNDING), reports: [FRAYED] }) };
  const rigged = await rigAgent(agent, answers, { clock, recorder, trace, instructions: OPENING, context: [brief], tools: [look, weather, sound, windowTool, ...(options.tools ?? [])], point: { ...point, check: async (request) => {
    const spans = await point.check(request);
    take();
    return spans;
  } } });
  const run = clock.settle(rigged.runner.start({ messages: options.start ?? [user("Go.")] }).done).then((outcome) => {
    take();
    return outcome;
  });
  return { run, requests: rigged.scripted.requests, recorder, window, brief, answers: asked, ledgers, kept };
}

const call = (name: string, id: string, args: JsonObject = {}): Answer => ({ pieces: [{ call: name, args, id }] });
const done: Answer = { pieces: [{ text: "Done." }] };

/** Every message's text in a request, joined. */
function all(request: { messages: Message[] }): string {
  return request.messages.map((message) => textOf(message)).join("\n");
}

function result(request: { messages: Message[] }, id: string): Message | undefined {
  return request.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
}

test("what one call lets go is put in place together at the next request: a line where each thing's text was, a result's call kept with its line; the opening block stays byte for byte", async () => {
  const r = await rig([call("look", "c1"), call("window", "w1", { letGo: [{ name: "lore:bell" }, { name: "call:c1", note: "High water at six." }] }), done]);
  await r.run;
  const [first, second, third] = r.requests;
  expect(r.requests).toHaveLength(3);

  // The call that asked changed nothing of its own request; the next request holds the lines.
  expect(all(second!)).toContain(LORE);
  expect(textOf(result(second!, "c1")!)).toBe(TIDES);
  const brief = textOf(third!.messages[1]!);
  expect(brief).not.toContain(LORE);
  expect(brief).toContain("[let go: lore:bell, ");
  expect(brief).toContain(MAP);
  expect(textOf(result(third!, "c1")!)).toBe("[let go: call:c1; note: High water at six.]");
  expect(third!.messages.some((message) => message.role === "assistant" && message.content.some((part) => part.type === "toolCall" && part.id === "c1"))).toBe(true);
  expect(all(third!)).not.toContain(TIDES);
  // The opening block is the one every request began with.
  expect(third!.messages[0]).toEqual(first!.messages[0]!);
  expect(textOf(third!.messages[0]!)).toBe(textOf(first!.messages[0]!));

  // The answer said what each later call is spared and what the change costs once, at the weights.
  const [answer] = r.answers;
  expect(answer!.changes.map((change) => [change.op, change.name, change.ok])).toEqual([
    ["let_go", "lore:bell", true],
    ["let_go", "call:c1", true],
  ]);
  expect(answer!.spared).toBeGreaterThan(0);
  expect(answer!.saved).toBe(Math.round(answer!.spared * 0.1));
  expect(answer!.following).toBeGreaterThan(0);
  expect(answer!.cost).toBe(Math.round(answer!.following * 1.25));

  // The trace holds a record for each change; the cost is the step's, once.
  const records = r.recorder.of("window");
  expect(records.map((record) => [record.agent?.id, record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["scout-1", "let_go", ["lore:bell"]],
    ["scout-1", "note", ["call:c1"]],
  ]);
  expect(records.every((record) => record.event.sparedTokens > 0)).toBe(true);
  expect(records[0]!.event.costTokens).toBeGreaterThan(0);
  expect(records[1]!.event.costTokens).toBe(0);
});

test("brought back, a thing is whole again where its line stood, as it came into the window", async () => {
  const r = await rig([call("window", "w1", { letGo: [{ name: "lore:bell" }, { name: "given:map" }] }), call("window", "w2", { bringBack: ["lore:bell"] }), done]);
  await r.run;
  const [, second, third] = r.requests;
  expect(textOf(second!.messages[1]!)).not.toContain(LORE);
  expect(textOf(second!.messages[1]!)).not.toContain(MAP);
  const brief = textOf(third!.messages[1]!);
  expect(brief).toContain(LORE);
  expect(brief).not.toContain(MAP);
  expect(brief).toContain("[let go: given:map, ");
  expect(r.recorder.of("window").map((record) => record.event.action)).toEqual(["let_go", "let_go", "restore"]);
  expect(r.recorder.of("window").at(-1)!.event.sparedTokens).toBeLessThan(0);
});

test("a thing inside another goes with it, and comes back with it; a change the window cannot make says why and changes nothing", async () => {
  const r = await rig(
    [
      call("window", "w1", { letGo: [{ name: "given:brief" }, { name: "no-such-thing" }], bringBack: ["lore:bell"] }),
      call("window", "w2", { letGo: [{ name: "lore:bell" }], bringBack: ["given:brief"] }),
      call("window", "w3", { letGo: [{ name: "lore:bell" }, { name: "lore:bell" }] }),
      call("window", "w4", { letGo: [{ name: "work:w1..c9" }, { name: "work:w3..w1" }] }),
      done,
    ],
    {
      // The whole brief, and the entry that stands inside it.
      things: (brief) => [
        { name: "given:brief", kind: "given", places: [{ message: brief, ranges: [[0, BRIEF.length]] }] },
        { name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [at(LORE)] }] },
      ],
    },
  );
  await r.run;
  const outcomes = r.answers.map((answer) => answer.changes.map((change) => [change.op, change.name, change.ok ? "ok" : change.why]));
  // Each change is checked on the request as the changes before it in the step leave it: the entry stands inside the brief its call lets go first.
  expect(outcomes).toEqual([
    [
      ["let_go", "given:brief", "ok"],
      ["let_go", "no-such-thing", "unknown"],
      ["bring_back", "lore:bell", "inside"],
    ],
    [
      ["let_go", "lore:bell", "inside"],
      ["bring_back", "given:brief", "ok"],
    ],
    [
      ["let_go", "lore:bell", "ok"],
      ["let_go", "lore:bell", "twice"],
    ],
    [
      ["let_go", "work:w1..c9", "unknown"],
      ["let_go", "work:w3..w1", "reversed"],
    ],
  ]);
  expect(r.answers[0]!.changes[2]).toMatchObject({ within: "given:brief" });
  expect(r.answers[1]!.changes[0]).toMatchObject({ within: "given:brief" });
  expect(r.answers.map((answer) => answer.queued)).toEqual([true, true, true, false]);
  // The brief is one line while it is let go, the entry inside it with it; brought back, it is whole.
  const briefs = r.requests.map((request) => textOf(request.messages[1]!));
  expect(briefs[1]).toMatch(/^\[let go: given:brief, \d+ tokens\]$/);
  expect(briefs[2]).toBe(BRIEF);
  expect(briefs[3]).toContain("[let go: lore:bell, ");
  expect(briefs[3]).not.toContain(LORE);
  expect(briefs[4]).toBe(briefs[3]);
  expect(r.recorder.of("window").map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["let_go", ["given:brief"]],
    ["restore", ["given:brief"]],
    ["let_go", ["lore:bell"]],
  ]);
});

test("a stretch of work let go is one line in place of its calls and their results; what stood in it is inside it, and brought back it is as its things now stand", async () => {
  const r = await rig([
    call("look", "c1"),
    call("weather", "c2"),
    call("window", "w1", { letGo: [{ name: "call:c1" }] }),
    call("window", "w2", { letGo: [{ name: "work:c1..c2", note: "The tides and the weather, read." }] }),
    call("window", "w3", { bringBack: ["work:c1..c2"] }),
    done,
  ]);
  await r.run;
  const [, , , , fifth, sixth] = r.requests;
  // One line in place of both calls and their results; the calls after it as they were.
  const work = fifth!.messages.slice(2);
  expect(work.map((message) => message.role)).toEqual(["user", "user", "assistant", "toolResult", "assistant", "toolResult"]);
  expect(textOf(work[1]!)).toBe("[let go: work:c1..c2; note: The tides and the weather, read.]");
  expect(all(fifth!)).not.toContain(WEATHER);
  // The ledger then: the two results inside the stretch, the stretch let go with its note.
  const ledger = r.ledgers[2]!;
  expect(ledger.filter((row) => row.name.startsWith("call:c")).map((row) => [row.name, row.state, row.within])).toEqual([
    ["call:c1", "inside", "work:c1..c2"],
    ["call:c2", "inside", "work:c1..c2"],
  ]);
  expect(ledger.find((row) => row.name === "work:c1..c2")).toMatchObject({ kind: "work", state: "let_go", note: "The tides and the weather, read." });
  // Brought back: the first result is still let go, the second whole.
  expect(textOf(result(sixth!, "c1")!)).toMatch(/^\[let go: call:c1, \d+ tokens\]$/);
  expect(textOf(result(sixth!, "c2")!)).toBe(WEATHER);
  expect(sixth!.messages.filter((message) => message.role === "assistant")).toHaveLength(5);
  expect(r.recorder.of("window").map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["let_go", ["call:c1"]],
    ["note", ["work:c1..c2"]],
    ["restore", ["work:c1..c2"]],
  ]);
});

test("a handoff leaves the opening block and one message, its note and the things it keeps whole; a thing it left comes back after it", async () => {
  const note = "The boat is late; read the weather next.";
  const r = await rig([call("look", "c1"), call("weather", "c2"), call("window", "w1", { handoff: { note, keep: ["call:c1", "lore:bell"] } }), call("window", "w2", { bringBack: ["call:c2"] }), done]);
  await r.run;
  const [first, , , fourth, fifth] = r.requests;
  expect(fourth!.messages).toHaveLength(2);
  expect(fourth!.messages[0]).toEqual(first!.messages[0]!);
  expect(textOf(fourth!.messages[1]!)).toBe([`Note: ${note}`, `## call:c1\n\n${TIDES}`, `## lore:bell\n\n${LORE}`].join("\n\n"));
  expect(r.answers[0]!.handoff).toEqual({ keep: ["call:c1", "lore:bell"], unknown: [] });
  // Everything else left the window, and comes back after the work since.
  expect(r.ledgers[1]!.find((row) => row.name === "call:c2")).toMatchObject({ state: "gone", left: "handoff" });
  expect(fifth!.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "toolResult", "user"]);
  expect(textOf(fifth!.messages.at(-1)!)).toBe(`## call:c2\n\n${WEATHER}`);
  expect(r.answers[1]!.changes).toEqual([{ op: "bring_back", name: "call:c2", ok: true, tokens: expect.any(Number), spared: expect.any(Number), after: true }]);
  expect(r.recorder.of("window").map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["handoff", ["call:c1", "lore:bell"]],
    ["restore", ["call:c2"]],
  ]);
});

test("where nothing is asked the run's own point is asked; what it summarizes is gone from the window, and comes back after the work", async () => {
  const summary = { role: "user", content: "Fixture summary: the tides were read.", timestamp: 0 } as Message;
  // At the fourth request, the first call and its result (let go) become a summary, as compaction makes one.
  const inner: RequestPoint = {
    reserve: 0,
    resend: 0,
    check: (request) => (request.call === 4 ? [{ from: request.context.to + 1, to: request.context.to + 3, messages: [summary] }] : undefined),
  };
  const r = await rig([call("look", "c1"), call("window", "w1", { letGo: [{ name: "call:c1" }] }), call("weather", "c2"), call("window", "w2", { bringBack: ["call:c1"] }), done], { inner });
  await r.run;
  const [, , third, fourth, fifth] = r.requests;
  expect(textOf(result(third!, "c1")!)).toMatch(/^\[let go: call:c1, \d+ tokens\]$/);
  expect(all(fourth!)).toContain("Fixture summary: the tides were read.");
  expect(fourth!.messages.some((message) => message.role === "toolResult" && message.toolCallId === "c1")).toBe(false);
  expect(r.ledgers[1]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "gone", left: "summary" });
  expect(r.answers[1]!.changes[0]).toMatchObject({ op: "bring_back", name: "call:c1", ok: true, after: true });
  expect(textOf(fifth!.messages.at(-1)!)).toBe(`## call:c1\n\n${TIDES}`);
  expect(all(fifth!)).toContain("Fixture summary: the tides were read.");
});

test("what was let go is kept whole: a window made again from it puts the same changes in place at its first request, and the trace is not told again", async () => {
  const before = await rig([call("look", "c1"), call("window", "w1", { letGo: [{ name: "lore:bell" }, { name: "call:c1", note: "High water at six." }] }), done]);
  await before.run;
  const kept = before.kept.at(-1)!;
  expect(kept.things.map((thing) => [thing.name, thing.state, thing.note])).toEqual([
    ["lore:bell", "let_go", undefined],
    ["call:c1", "let_go", "High water at six."],
  ]);
  expect(kept.things.find((thing) => thing.name === "call:c1")?.text).toBe(TIDES);
  // The work as a session's file keeps it: every message as it came.
  const work = [...before.requests[1]!.messages.slice(2), ...before.requests[2]!.messages.slice(-2)] as Message[];
  expect(textOf(result({ messages: work as Message[] }, "c1")!)).toBe(TIDES);

  const after = await rig([done], { kept, start: work });
  await after.run;
  const [first] = after.requests;
  expect(textOf(first!.messages[1]!)).toContain("[let go: lore:bell, ");
  expect(textOf(first!.messages[1]!)).not.toContain(LORE);
  expect(textOf(result(first!, "c1")!)).toBe("[let go: call:c1; note: High water at six.]");
  expect(after.recorder.of("window")).toEqual([]);
});

test("a change and a compaction at one request go in one step: the run's own point is asked of the request as the change leaves it", async () => {
  const summary = { role: "user", content: "Fixture summary: the tides were read.", timestamp: 0 } as Message;
  let seen: string | undefined;
  const inner: RequestPoint = {
    reserve: 0,
    resend: 0,
    check: (request) => {
      if (request.call !== 4) return undefined;
      seen = textOf(request.messages[request.context.from]!);
      return [{ from: request.context.to + 1, to: request.context.to + 3, messages: [summary] }];
    },
  };
  const r = await rig([call("look", "c1"), call("weather", "c2"), call("window", "w1", { letGo: [{ name: "given:map" }] }), done], { inner });
  await r.run;
  const fourth = r.requests[3]!;
  expect(seen).toContain("[let go: given:map, ");
  expect(textOf(fourth.messages[1]!)).toContain("[let go: given:map, ");
  expect(all(fourth)).toContain("Fixture summary: the tides were read.");
  expect(all(fourth)).not.toContain(TIDES);
  expect(textOf(result(fourth, "c2")!)).toBe(WEATHER);
  expect(r.recorder.of("window").map((record) => record.event.action)).toEqual(["let_go"]);
});

test("a result's parts of text stand on lines of their own in its thing: an answer and its report do not run together when the result is handed by name or kept by a handoff", async () => {
  const note = "The bar is shallow.";
  const r = await rig([call("sound", "c1"), call("window", "w1", { handoff: { note, keep: ["call:c1"] } }), done]);
  await r.run;
  const [, second, third] = r.requests;
  // The model read the answer and its report as two parts.
  expect((result(second!, "c1") as { content: { text: string }[] }).content.map((part) => part.text)).toEqual([SOUNDING, FRAYED]);
  // By its name the result is both, one under the other; so it is where a handoff keeps it whole.
  expect(r.window.text("call:c1")).toBe(`${SOUNDING}\n${FRAYED}`);
  expect(textOf(third!.messages[1]!)).toBe([`Note: ${note}`, `## call:c1\n\n${SOUNDING}\n${FRAYED}`].join("\n\n"));
});

test("a stretch let go inside a stretch let go is followed through a compaction: what stood in the inner one is gone with the outer one's line, and comes back after the work", async () => {
  const summary = { role: "user", content: "Fixture summary: the tides and the weather were read.", timestamp: 0 } as Message;
  // At the seventh request the outer stretch's line, and the message before it, become a summary.
  const inner: RequestPoint = {
    reserve: 0,
    resend: 0,
    check: (request) => (request.call === 7 ? [{ from: request.context.to, to: request.context.to + 2, messages: [summary] }] : undefined),
  };
  const r = await rig(
    [
      call("look", "c0"),
      call("weather", "c1"),
      call("look", "c2"),
      call("window", "w1", { letGo: [{ name: "work:c1..c1" }] }),
      call("window", "w2", { letGo: [{ name: "work:c0..c2" }] }),
      call("sound", "c3"),
      call("window", "w3", { letGo: [{ name: "call:c1" }] }),
      call("window", "w4", { bringBack: ["call:c1"] }),
      done,
    ],
    { inner },
  );
  await r.run;
  const [, , , , , sixth, seventh, , ninth] = r.requests;
  // Before the compaction: one line for the outer stretch, the inner one's line inside it.
  expect(sixth!.messages.slice(2).map((message) => message.role)).toEqual(["user", "user", "assistant", "toolResult", "assistant", "toolResult"]);
  expect(textOf(sixth!.messages[3]!)).toMatch(/^\[let go: work:c0\.\.c2, \d+ tokens\]$/);
  expect(all(seventh!)).toContain("Fixture summary: the tides and the weather were read.");
  expect(all(seventh!)).not.toContain("[let go: work:c0..c2, ");
  // After it nothing of either stretch is in the window, the inner one's result among it.
  const ledger = r.ledgers[2]!;
  expect(ledger.filter((row) => /^(call:c[012]|work:)/.test(row.name)).map((row) => [row.name, row.state, row.left])).toEqual([
    ["call:c0", "gone", "summary"],
    ["call:c1", "gone", "summary"],
    ["call:c2", "gone", "summary"],
    ["work:c1..c1", "gone", "summary"],
    ["work:c0..c2", "gone", "summary"],
  ]);
  // So it cannot be let go, and it comes back after the work.
  expect(r.answers[2]!.changes).toEqual([{ op: "let_go", name: "call:c1", ok: false, why: "unknown" }]);
  expect(r.answers[3]!.changes).toEqual([{ op: "bring_back", name: "call:c1", ok: true, tokens: expect.any(Number), spared: expect.any(Number), after: true }]);
  expect(textOf(ninth!.messages.at(-1)!)).toBe(`## call:c1\n\n${WEATHER}`);
});

test("the ledger lists a thing inside a text thing let go as inside it, not as carried: the request holds neither it nor its line", async () => {
  // A thing inside another, in one message: the outer let go, the inner is inside it.
  const nested = await rig([call("window", "w1", { letGo: [{ name: "given:brief" }] }), call("window", "w2"), done], {
    things: (brief) => [
      { name: "given:brief", kind: "given", places: [{ message: brief, ranges: [[0, BRIEF.length]] }] },
      { name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [at(LORE)] }] },
    ],
  });
  await nested.run;
  expect(all(nested.requests[2]!)).not.toContain(LORE);
  expect(nested.ledgers[1]!.map((row) => [row.name, row.state, row.within])).toEqual([
    ["given:brief", "let_go", undefined],
    ["lore:bell", "inside", "given:brief"],
    ["call:w1", "carried", undefined],
  ]);
});

test("the ledger lists a stretch of work the window holds as text: one kept by a handoff, and one brought back after its line was summarized", async () => {
  // A stretch kept by a handoff is a thing of the fresh window, whole in its message.
  const kept = await rig([call("look", "c1"), call("weather", "c2"), call("window", "w1", { handoff: { note: "Both read.", keep: ["work:c1..c2"] } }), call("window", "w2"), done]);
  await kept.run;
  expect(all(kept.requests[3]!)).toContain(TIDES.trim());
  expect(kept.ledgers[1]!.filter((row) => row.state === "carried").map((row) => [row.name, row.kind])).toEqual([["work:c1..c2", "work"]]);

  // A stretch whose line a compaction summarized, brought back, stands after the work as itself.
  const summary = { role: "user", content: "Fixture summary: the tides were read.", timestamp: 0 } as Message;
  const inner: RequestPoint = { reserve: 0, resend: 0, check: (request) => (request.call === 4 ? [{ from: request.context.to, to: request.context.to + 2, messages: [summary] }] : undefined) };
  const back = await rig([call("look", "c1"), call("window", "w1", { letGo: [{ name: "work:c1..c1" }] }), call("weather", "c2"), call("window", "w2", { bringBack: ["work:c1..c1"] }), call("window", "w3"), done], { inner });
  await back.run;
  expect(back.ledgers[1]!.find((row) => row.name === "work:c1..c1")).toMatchObject({ state: "gone", left: "summary" });
  expect(all(back.requests[5]!)).toContain(TIDES.trim());
  expect(back.ledgers[2]!.find((row) => row.name === "work:c1..c1")).toMatchObject({ kind: "work", state: "carried" });
});

test("after a restart the handoff the window kept goes in place of the work up to its own call alone: a result that came after it stands as it stood, one let go after it its line, and the ledger and the window's changes find it so", async () => {
  const note = "The tides are read; the weather is next.";
  const before = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: [] } }), call("weather", "c2"), call("window", "w2", { letGo: [{ name: "call:c2" }] }), done]);
  await before.run;
  const kept = before.kept.at(-1)!;
  expect(kept.handoff).toEqual({ note, keep: [], after: "w1" });
  expect(kept.things.find((thing) => thing.name === "call:c2")).toMatchObject({ state: "let_go" });
  // The work as the session's file keeps it: each message as it came, the call that asked the handoff and its answer among them, none of the window's own.
  const [, second, , fourth, fifth] = before.requests;
  const [go, looked, tides] = second!.messages.slice(2) as Message[];
  const handing = { ...looked!, content: [{ type: "toolCall", id: "w1", name: "window", arguments: { handoff: { note, keep: [] } } }] } as Message;
  const handed = { ...tides!, toolCallId: "w1", toolName: "window", content: [{ type: "text", text: "Fixture answer: handed off." }] } as Message;
  const work = [go!, looked!, tides!, handing, handed, ...(fourth!.messages.slice(2) as Message[]), ...(fifth!.messages.slice(-2) as Message[])];
  expect(textOf(result({ messages: work as Message[] }, "c2")!)).toBe(WEATHER);

  const after = await rig([call("window", "w3"), call("window", "w4", { letGo: [{ name: "call:c2" }] }), done], { kept, start: work });
  await after.run;
  const [first] = after.requests;
  // The fresh window, then the work after the handoff's call: the result that came after it is its line.
  expect(first!.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "toolResult", "assistant", "toolResult"]);
  expect(textOf(first!.messages[1]!)).toBe(`Note: ${note}`);
  expect(textOf(result(first!, "c2")!)).toMatch(/^\[let go: call:c2, \d+ tokens\]$/);
  expect(all(first!)).not.toContain(WEATHER);
  expect(all(first!)).not.toContain(TIDES);
  expect(after.ledgers[0]!.map((row) => [row.name, row.state, row.left])).toEqual([
    ["lore:bell", "gone", "handoff"],
    ["given:map", "gone", "handoff"],
    ["call:c1", "gone", "handoff"],
    ["call:w1", "gone", "handoff"],
    ["call:c2", "let_go", undefined],
    ["call:w2", "carried", undefined],
  ]);
  expect(after.answers[1]!.changes).toEqual([{ op: "let_go", name: "call:c2", ok: false, why: "already" }]);
  expect(after.recorder.of("window")).toEqual([]);
});

test("what a change spares, and what a thing comes back as, are what the request holds of it: a thing let go around one let go already spares what is left of it, the size the trace's record gives; brought back, it says what inside it stays a line", async () => {
  const nested = (brief: Message): PlacedThing[] => [
    { name: "given:brief", kind: "given", places: [{ message: brief, ranges: [[0, BRIEF.length]] }] },
    { name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [at(LORE)] }] },
  ];
  // A call each: the entry, then the brief that holds it, then the brief back.
  const apart = await rig([call("window", "w1", { letGo: [{ name: "lore:bell" }] }), call("window", "w2", { letGo: [{ name: "given:brief" }] }), call("window", "w3", { bringBack: ["given:brief"] }), done], { things: nested });
  await apart.run;
  const records = apart.recorder.of("window");
  expect(records.map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["let_go", ["lore:bell"]],
    ["let_go", ["given:brief"]],
    ["restore", ["given:brief"]],
  ]);
  const changes = apart.answers.map((answer) => answer.changes[0]!);
  expect(changes.map((change) => (change.ok ? change.spared : undefined))).toEqual(records.map((record) => record.event.sparedTokens));
  expect(apart.answers.map((answer) => answer.spared)).toEqual(records.map((record) => record.event.sparedTokens));
  // The brief as the request held it, the entry's line in it, is less than the brief whole.
  const whole = apart.ledgers[1]!.find((row) => row.name === "given:brief")!.tokens;
  const [, letGo, back] = changes;
  expect(letGo).toMatchObject({ op: "let_go", name: "given:brief", ok: true });
  expect(letGo!.ok ? letGo!.tokens : whole).toBeLessThan(whole);
  // Brought back, it is the brief with the entry still its line, and the answer says so.
  expect(back).toEqual({ op: "bring_back", name: "given:brief", ok: true, tokens: expect.any(Number), spared: records[2]!.event.sparedTokens, still: ["lore:bell"] });
  const brief = textOf(apart.requests[3]!.messages[1]!);
  expect(brief).toContain("[let go: lore:bell, ");
  expect(brief).toContain(MAP);
  expect(brief).not.toContain(LORE);

  // Both in one call: each spares what the one before it leaves.
  const together = await rig([call("window", "w1", { letGo: [{ name: "lore:bell" }, { name: "given:brief" }] }), done], { things: nested });
  await together.run;
  const both = together.recorder.of("window").map((record) => record.event.sparedTokens);
  expect(together.answers[0]!.changes.map((change) => (change.ok ? change.spared : undefined))).toEqual(both);
  expect(together.answers[0]!.spared).toBe(both[0]! + both[1]!);
  expect(textOf(together.requests[1]!.messages[1]!)).toMatch(/^\[let go: given:brief, \d+ tokens\]$/);
});

test("a handoff keeps only what the window can give whole: a stretch named by calls its work does not hold is said not kept, and the fresh window holds what is", async () => {
  const note = "The tides are read.";
  const r = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: ["work:nope1..nope2", "call:c1"] } }), call("window", "w2"), done]);
  await r.run;
  expect(r.answers[0]!.handoff).toEqual({ keep: ["call:c1"], unknown: ["work:nope1..nope2"] });
  expect(textOf(r.requests[2]!.messages[1]!)).toBe([`Note: ${note}`, `## call:c1\n\n${TIDES}`].join("\n\n"));
  expect(r.ledgers[1]!.some((row) => row.name.startsWith("work:"))).toBe(false);
  expect(r.ledgers[1]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "carried" });
  expect(r.recorder.of("window").map((record) => record.event.items.map((item) => item.id))).toEqual([["call:c1"]]);
});

test("a message the window made is none a compaction may make afresh: after a handoff that keeps what the session carries, no message holds it as itself, and a compaction of earlier turns leaves the note and what else is kept", async () => {
  const carry = (brief: Message): PlacedThing[] => [{ name: "carry", kind: "carry", places: [{ message: brief, ranges: [[0, BRIEF.length]] }] }];
  const untouched = await rig([done], { things: carry });
  await untouched.run;
  expect(untouched.window.carried("carry")).toBe(untouched.brief);

  const note = "Fixture note: what the session carries, kept.";
  const afresh = { role: "user", content: "Fixture carry, made afresh.", timestamp: 0 } as Message;
  let made: Rig | undefined;
  // As the lead's compaction of earlier turns does: a fresh block in place of the message that holds what the session carries as itself.
  const inner: RequestPoint = {
    reserve: 0,
    resend: 0,
    check: (request) => {
      const replaces = made?.window.carried("carry");
      const at = replaces === undefined ? -1 : request.messages.indexOf(replaces);
      return request.call === 3 && at >= request.context.from && at < request.context.to ? [{ from: at, to: at + 1, messages: [afresh] }] : undefined;
    },
  };
  made = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: ["carry", "call:c1"] } }), done], { things: carry, inner });
  await made.run;
  expect(textOf(made.requests[2]!.messages[1]!)).toBe([`Note: ${note}`, `## carry\n\n${BRIEF}`, `## call:c1\n\n${TIDES}`].join("\n\n"));
  expect(all(made.requests[2]!)).not.toContain("Fixture carry, made afresh.");
  expect(made.window.carried("carry")).toBeUndefined();
});

test("a handoff keeps what it names whatever its layout: with none (window-kept.md switched off) the fresh window holds the note and each thing kept, whole and one after another, with no words of the window's own; a layout that leaves a text out has it after what it lays out", async () => {
  const note = "The tides are read; the weather is next.";
  const bare: WindowWords = { line: WORDS.line, kept: () => undefined };
  const r = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: ["call:c1"] } }), call("window", "w2", { bringBack: ["lore:bell"] }), call("window", "w3"), done], { words: bare });
  await r.run;
  expect(textOf(r.requests[2]!.messages[1]!)).toBe(`${note}\n\n${TIDES.trim()}`);
  expect(r.answers[0]!.handoff).toEqual({ keep: ["call:c1"], unknown: [] });
  expect(r.ledgers[1]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "carried" });
  // A thing brought back after the work is its text alone.
  expect(textOf(r.requests[3]!.messages.at(-1)!)).toBe(LORE);
  expect(r.ledgers[2]!.find((row) => row.name === "lore:bell")).toMatchObject({ state: "carried" });
  expect(r.recorder.of("window").map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["handoff", ["call:c1"]],
    ["restore", ["lore:bell"]],
  ]);

  // A layout of names alone: each text follows it.
  const names: WindowWords = {
    line: WORDS.line,
    kept: (fields) => [`Note: ${String(fields["note"])}`, ...(Array.isArray(fields["things"]) ? (fields["things"] as JsonObject[]).map((thing) => `Kept: ${String(thing["name"])}`) : [])].join("\n"),
  };
  const named = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: ["call:c1"] } }), call("window", "w2"), done], { words: names });
  await named.run;
  expect(textOf(named.requests[2]!.messages[1]!)).toBe(`Note: ${note}\nKept: call:c1\n\n${TIDES.trim()}`);
  expect(named.ledgers[1]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "carried" });
});

test("after a restart a thing brought back after the work stands where it stood, carried: one whose place a handoff left, and one whose place a compaction summarized", async () => {
  const note = "The tides are read.";
  const handed = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: [] } }), call("window", "w2", { bringBack: ["call:c1"] }), call("weather", "c2"), done]);
  await handed.run;
  const [, second, , fourth, fifth] = handed.requests;
  expect(handed.kept.at(-1)!.things.find((thing) => thing.name === "call:c1")).toEqual({ name: "call:c1", kind: "call", what: { tool: "look" }, text: TIDES, tokens: expect.any(Number), since: 1, state: "carried", back: { after: "w2" }, at: expect.any(Object) });
  const [go, looked, tides] = second!.messages.slice(2) as Message[];
  const handing = { ...looked!, content: [{ type: "toolCall", id: "w1", name: "window", arguments: { handoff: { note, keep: [] } } }] } as Message;
  const answered = { ...tides!, toolCallId: "w1", toolName: "window", content: [{ type: "text", text: "Fixture answer: handed off." }] } as Message;
  // The session's file keeps each message as it came, and none of the window's own.
  const work = [go!, looked!, tides!, handing, answered, ...(fourth!.messages.slice(2, 4) as Message[]), ...(fifth!.messages.slice(-2) as Message[])];
  const again = await rig([call("window", "w3"), done], { kept: handed.kept.at(-1)!, start: work });
  await again.run;
  expect(again.requests[0]!.messages.map((message) => textOf(message))).toEqual(fifth!.messages.map((message) => textOf(message)));
  expect(again.ledgers[0]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "carried" });
  expect(again.recorder.of("window")).toEqual([]);

  // A compaction summarized its place; the session's file then keeps the work from the summary on.
  const summary = { role: "user", content: "Fixture summary: the tides were read.", timestamp: 0 } as Message;
  const inner: RequestPoint = { reserve: 0, resend: 0, check: (request) => (request.call === 3 ? [{ from: request.context.to, to: request.context.to + 3, messages: [summary] }] : undefined) };
  const summarized = await rig([call("look", "c1"), call("weather", "c2"), call("window", "w1", { bringBack: ["call:c1"] }), done], { inner });
  await summarized.run;
  const last = summarized.requests[3]!;
  expect(textOf(last.messages.at(-1)!)).toBe(`## call:c1\n\n${TIDES}`);
  const resumed = await rig([call("window", "w2"), done], { kept: summarized.kept.at(-1)!, start: [summary, ...(last.messages.slice(3, -1) as Message[])] });
  await resumed.run;
  expect(resumed.requests[0]!.messages.map((message) => textOf(message))).toEqual(last.messages.map((message) => textOf(message)));
  expect(resumed.ledgers[0]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "carried" });
});

test("after a restart a handoff keeps what it kept though the work the restart goes on from no longer holds it: a result kept whole, its call summarized since", async () => {
  const note = "The tides are read; the weather is next.";
  const summary = { role: "user", content: "Fixture summary: the weather was read.", timestamp: 0 } as Message;
  // At the fifth request the first call after the handoff, and its result, become a summary.
  const inner: RequestPoint = { reserve: 0, resend: 0, check: (request) => (request.call === 5 ? [{ from: request.context.to, to: request.context.to + 2, messages: [summary] }] : undefined) };
  const before = await rig([call("look", "c1"), call("window", "w1", { handoff: { note, keep: ["call:c1"] } }), call("weather", "c2"), call("sound", "c3"), done], { inner });
  await before.run;
  const fifth = before.requests[4]!;
  expect(fifth.messages.slice(1).map((message) => textOf(message))).toEqual([`Note: ${note}\n\n## call:c1\n\n${TIDES}`, "Fixture summary: the weather was read.", "", `${SOUNDING}${FRAYED}`]);
  // The session's file keeps the work from the summary on: the call kept is no longer in it.
  const after = await rig([call("window", "w2"), done], { kept: before.kept.at(-1)!, start: [summary, ...(fifth.messages.slice(3) as Message[])] });
  await after.run;
  expect(after.requests[0]!.messages.map((message) => textOf(message))).toEqual(fifth.messages.map((message) => textOf(message)));
  expect(after.ledgers[0]!.find((row) => row.name === "call:c1")).toMatchObject({ state: "carried" });
});

test("a thing whose kept text cannot be read back stays listed at its size, and bring_back says it cannot be brought back, changing nothing", async () => {
  const before = await rig([call("look", "c1"), call("window", "w1", { letGo: [{ name: "call:c1" }] }), done]);
  await before.run;
  const saved = before.kept.at(-1)!;
  const tokens = saved.things.find((thing) => thing.name === "call:c1")!.tokens;
  // A damaged store: the text of what was let go is not there to read.
  const kept: KeptWindow = { ...saved, things: saved.things.map(({ text: _text, ...thing }) => ({ ...thing, unreadable: true as const })) };
  // The work as the session's record keeps it: the result's line in its place.
  const work = before.requests[2]!.messages.slice(2) as Message[];
  const after = await rig([call("window", "w2", {}), call("window", "w3", { bringBack: ["call:c1"] }), done], { kept, start: work });
  await after.run;
  expect(after.ledgers[0]?.find((row) => row.name === "call:c1")).toMatchObject({ tokens, state: "let_go" });
  expect(after.answers[1]?.changes).toEqual([{ op: "bring_back", name: "call:c1", ok: false, why: "unreadable" }]);
  expect(textOf(result(after.requests[2]!, "c1")!)).toContain("[let go: call:c1, ");
});

test("an answer's size in the list is what the request counts for it, a picture at tokens.pictureTokens, and so the line it is let go as says", async () => {
  const PICTURE = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
  const picture: LoopTool = { name: "picture", description: "Fixture picture.", parameters: { type: "object", properties: {} }, run: async () => ({ content: [PICTURE] }) };
  const chart: LoopTool = { name: "chart", description: "Fixture chart.", parameters: { type: "object", properties: {} }, run: async () => ({ content: [{ type: "text", text: TIDES }, PICTURE, PICTURE] }) };
  const r = await rig([call("picture", "p1"), call("chart", "c1"), call("window", "w1"), call("window", "w2", { letGo: [{ name: "call:p1" }, { name: "call:c1" }] }), done], { tools: [picture, chart] });
  await r.run;
  const counted = (id: string): number => promptTokens([result(r.requests[2]!, id)!], terms.charsPerToken, terms.pictureTokens);
  expect(counted("p1")).toBe(terms.pictureTokens);
  expect(counted("c1")).toBe(promptTokens([user(TIDES) as Message], terms.charsPerToken, terms.pictureTokens) + 2 * terms.pictureTokens);
  const listed = Object.fromEntries(r.ledgers[0]!.filter((row) => row.name.startsWith("call:")).map((row) => [row.name, row.tokens]));
  expect(listed).toEqual({ "call:p1": counted("p1"), "call:c1": counted("c1") });
  const last = r.requests.at(-1)!;
  expect(textOf(result(last, "p1")!)).toBe(`[let go: call:p1, ${counted("p1")} tokens]`);
  expect(textOf(result(last, "c1")!)).toBe(`[let go: call:c1, ${counted("c1")} tokens]`);
});
