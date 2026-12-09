// An agent's window on the seat (build 2's design, §8 S6): a run that let go of a result, brought it
// back and handed
// off is killed while its next request is out, its work empty (the handoff's window stands in place
// of all of it); opened again, with what its window kept read back from its conversation's record as
// a job carried on reads it, the run goes on and makes that request again as it was cut off: the
// opening block, the handoff's note and what it kept whole, and nothing else of the work before. The
// process killed is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonObject } from "../../src/contract";
import { WINDOW } from "../../src/durable/edits";
import { Seat } from "../../src/durable/seat";
import { entriesOf } from "../../src/durable/view";
import { type WorkMaker, type LoopTool, RunTrace } from "../../src/loop";
import { type KeptWindow, Window, type WindowAsk, type WindowWords } from "../../src/loop/window";
import { type Answer, FakeClock, rigAgent, said, scope, terms, textOf, TraceRecorder, user } from "../loop/support";

const agent = { id: "scout-1", definition: "scout" };
const OPENING = "Fixture opening: you read the harbour's records.";
const LORE = "The drowned bell lies under the harbour; it rings in storms.";
const BRIEF = `Fixture brief: find out whether the supply boat came.\n\n${LORE}`;
const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`;
const WEATHER = `Fixture weather: ${"a gale from the west, rain by night; ".repeat(12)}`;
const NOTE = "Fixture note: the tides are kept; the weather can go.";

/** The fixture's words: a thing let go is one bracketed line, a kept thing a heading over its text. */
const WORDS: WindowWords = {
  line: (name, fields) => (name === "line" ? `[let go: ${String(fields["name"])}, ${String(fields["tokens"])} tokens]` : name === "note_line" ? `[let go: ${String(fields["name"])}; note: ${String(fields["note"])}]` : undefined),
  kept: (fields) => {
    const things = Array.isArray(fields["things"]) ? (fields["things"] as JsonObject[]) : [];
    const note = typeof fields["note"] === "string" ? [`Note: ${fields["note"]}`] : [];
    return [...note, ...things.map((thing) => `## ${String(thing["name"])}\n\n${String(thing["text"])}`)].join("\n\n");
  },
};

const call = (name: string, id: string, args: JsonObject = {}): Answer => ({ pieces: [{ call: name, args, id }] });

function open(file: string): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
}

/** The scout on a seat's loop, over its brief, with `look`, `weather` and `window`; `kept`, what its window kept before. */
async function scout(loop: WorkMaker, answers: readonly Answer[], kept: KeptWindow | undefined) {
  const brief = { role: "user", content: BRIEF, timestamp: 0 } as Message;
  const start = BRIEF.indexOf(LORE);
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, scope, "run-1", clock);
  const window = new Window(
    { agent, trace, ratio: () => terms.charsPerToken, pictureTokens: () => terms.pictureTokens, weights: () => ({ cached: 0.1, write: 1.25 }), words: async () => WORDS },
    [{ message: brief, part: "brief" }],
    [{ name: "lore:bell", kind: "lore", what: { title: "The drowned bell" }, places: [{ message: brief, ranges: [[start, start + LORE.length]] }] }],
    kept,
  );
  const windowTool: LoopTool = {
    name: "window",
    description: "Fixture window.",
    parameters: { type: "object", properties: { letGo: { type: "array" }, bringBack: { type: "array" }, handoff: { type: "object" } } },
    run: async (args, ctx) => {
      const given = args as Partial<WindowAsk>;
      const outcome = await window.ask({ letGo: given.letGo ?? [], bringBack: given.bringBack ?? [], ...(given.handoff !== undefined ? { handoff: given.handoff } : {}) }, ctx.callId);
      // A handoff is Pi's own, as the harness's `window` gives it: the fresh window's text.
      const handed = outcome.handoff !== undefined ? window.handedText() : undefined;
      return { ...said(JSON.stringify(outcome)), ...(handed !== undefined ? { handoff: handed } : {}) };
    },
  };
  const look: LoopTool = { name: "look", description: "Fixture look.", parameters: { type: "object", properties: {} }, run: async () => said(TIDES) };
  const weather: LoopTool = { name: "weather", description: "Fixture weather.", parameters: { type: "object", properties: {} }, run: async () => said(WEATHER) };
  return await rigAgent(agent, answers, { clock, recorder, trace, instructions: OPENING, context: [brief], tools: [look, weather, windowTool], point: window.point(), loop });
}

/** Each message of a request as role and text. */
function shown(request: { messages: Message[] }): [string, string][] {
  return request.messages.map((message) => [message.role, textOf(message)]);
}

if (process.env.WINDOW_CHILD !== undefined) {
  // The process that is killed: it lets go of the weather, brings it back, hands off keeping the tides, and waits in the request after, having written that request.
  const file = process.env.WINDOW_CHILD;
  const seat = await open(file);
  const loop = await seat.loop(await seat.conversation(agent.id, BACKGROUND_CONTEXT), { fresh: true }, BACKGROUND_CONTEXT);
  const rig = await scout(
    loop,
    [
      call("look", "c1"),
      call("weather", "c2"),
      call("window", "w1", { letGo: [{ name: "call:c2" }] }),
      call("window", "w2", { bringBack: ["call:c2"] }),
      call("window", "w3", { handoff: { note: NOTE, keep: ["call:c1"] } }),
      async (request) => {
        await writeFile(`${file}.request.json`, JSON.stringify(shown(request)));
        process.stdout.write("asked\n");
        return new Promise(() => undefined);
      },
    ],
    undefined,
  );
  void rig.runner.start({ messages: [user("Go.")] });
} else {
  let seat: Seat | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    await seat?.close();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    seat = undefined;
    dir = undefined;
  });

  test("a run killed after a let-go, a bring-back and a handoff goes on when its database is opened again, its next request the one cut off: the opening, the note and what it kept, and nothing else of the work; its record holds the let-go and the bring-back as edits of the answer's entry", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-window-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, WINDOW_CHILD: file }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("asked")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("asked");
    const cutOff = JSON.parse(await readFile(`${file}.request.json`, "utf8")) as [string, string][];
    expect(cutOff.map(([, text]) => text).join("\n")).not.toContain(WEATHER);
    expect(cutOff.some(([, text]) => text.includes(NOTE) && text.includes(TIDES))).toBe(true);

    seat = await open(file);
    const conversation = await seat.conversation(agent.id, BACKGROUND_CONTEXT);
    const kept = await seat.windowKept(conversation, undefined, BACKGROUND_CONTEXT);
    // The weather's answer let go, then brought back: its entry's first two changes in the record, the first its line, the second the answer whole.
    const handle = await seat.harness.conversation(conversation, BACKGROUND_CONTEXT);
    const entries = await entriesOf(handle!, BACKGROUND_CONTEXT);
    const answer = entries.find((entry) => entry.kind === "pi.tool-result" && entry.model?.[0]?.role === "toolResult" && entry.model[0].toolCallId === "c2");
    const changes = entries.flatMap((entry) => (entry.kind === WINDOW ? (entry.edits ?? []) : [])).filter((edit) => edit.target === answer?.id);
    expect(changes.slice(0, 2).map((edit) => (edit.action === "replace" ? edit.messages.map(textOf).join("").includes(WEATHER) : "omit"))).toEqual([false, true]);
    const rig = await scout(await seat.loop(conversation, { fresh: false }, BACKGROUND_CONTEXT), [{ pieces: [{ text: "The boat came at six." }] }], kept);
    const outcome = await rig.runner.start({ resume: true }).done;

    expect(outcome).toMatchObject({ status: "done", text: "The boat came at six." });
    const [again] = rig.scripted.requests;
    expect(shown(again!)).toEqual(cutOff);
  });
}
