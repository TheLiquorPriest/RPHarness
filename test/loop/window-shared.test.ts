// A shared window in an agent's own window (release 1.2.2's design, section 6), on the scripted rig:
// opened, it is laid out after the agent's work at its next request, one thing with a thing for each
// part, by the role the run's windows give the agent; what others change in it after reaches the
// agent at its next request, once, and what it does itself not at all; a part is let go as any thing
// is; and a window made again from what was kept opens it again as it stands, showing only what
// changed after what the agent had seen. Every text is invented; the words are fixtures.
import type { Message } from "@earendil-works/pi-ai";
import { expect, test } from "bun:test";
import type { JsonObject } from "../../src/contract";
import { movesOf } from "../../src/files/moved";
import { type LoopTool, RunTrace } from "../../src/loop";
import { type KeptWindow, Window, type WindowWords } from "../../src/loop/window";
import type { SharedWindows } from "../../src/windows/api";
import { folder, GM, LAYOUT, windows } from "../windows/support";
import { type Answer, FakeClock, rigAgent, said, terms, textOf, TraceRecorder, user } from "./support";

const SCOUT = { id: "scout-1", definition: "scout" };

const WORDS: WindowWords = {
  line: (name, fields) => (name === "line" ? `[let go: ${String(fields["name"])}]` : undefined),
  kept: (fields) => LAYOUT(fields),
  changed: (fields) =>
    (fields["windows"] as { name: string; changes: JsonObject[] }[])
      .map((window) => `Changed in ${window.name}: ${window.changes.map((change) => `${String(change["by"])} ${change["said"] !== undefined ? `said ${(change["said"] as { text: string }[]).map((line) => line.text).join(" ")}` : `wrote ${String(change["part"])} as ${String(change["text"] ?? JSON.stringify(change["edits"]))}`}`).join("; ")}`)
      .join("\n"),
};

const call = (name: string, id: string, args: JsonObject = {}): Answer => ({ pieces: [{ call: name, args, id }] });
const done: Answer = { pieces: [{ text: "Done." }] };
const all = (request: { messages: Message[] }): string => request.messages.map((message) => textOf(message)).join("\n");

/** The scout over a brief, with `open` (opens a shared window), `wait` (while others change things: `between`), `speak` (says into the window) and `drop` (lets a thing go); `words`, what its window lays things out by. */
async function rig(shared: SharedWindows, answers: readonly Answer[], between: (() => Promise<void>)[], kept?: KeptWindow, words: WindowWords = WORDS): Promise<{ run: Promise<unknown>; requests: readonly { messages: Message[] }[]; kept: KeptWindow[]; recorder: TraceRecorder }> {
  const clock = new FakeClock();
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, { user: "u1", chat: "c1", session: "s1", turn: "t1" }, "run-1", clock);
  // What the window held to keep, taken as a seat's loop takes it: before each request, and at the run's end.
  const keptAll: KeptWindow[] = [];
  const window = new Window({ agent: SCOUT, trace, ratio: () => terms.charsPerToken, pictureTokens: () => terms.pictureTokens, weights: () => ({ cached: 0.1, write: 1.25 }), words: async () => words, shared }, [], [], kept);
  const point = window.point();
  const take = (): void => {
    const held = point.kept?.();
    if (held !== undefined) keptAll.push(held.state as unknown as KeptWindow);
  };
  const tools: LoopTool[] = [
    { name: "open", description: "Fixture open.", parameters: { type: "object", properties: {} }, run: async (args) => said(JSON.stringify(await window.open(String((args as JsonObject)["name"]))).slice(0, 20)) },
    { name: "wait", description: "Fixture wait.", parameters: { type: "object", properties: {} }, run: async () => (await between.shift()?.(), said("Waited.")) },
    { name: "speak", description: "Fixture speak.", parameters: { type: "object", properties: {} }, run: async () => (await shared.say(SCOUT, "camp", "I see smoke."), said("Said.")) },
    { name: "drop", description: "Fixture drop.", parameters: { type: "object", properties: {} }, run: async (args, ctx) => (await window.ask({ letGo: [{ name: String((args as JsonObject)["name"]) }], bringBack: [] }, ctx.callId), said("Dropped.")) },
  ];
  const rigged = await rigAgent(SCOUT, answers, { clock, recorder, trace, instructions: "Fixture opening.", context: [], tools, point: { ...point, check: async (request) => {
    const spans = await point.check(request);
    take();
    return spans;
  } } });
  const run = clock.settle(rigged.runner.start({ messages: [user("Go.")] }).done).then((outcome) => {
    take();
    return outcome;
  });
  return { run, requests: rigged.scripted.requests, kept: keptAll, recorder };
}

test("an opened window is laid out after the work at the next request; what others change reaches the agent at its next request once, what it says itself never; a part lets go as any thing", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  await shared.make(GM, "camp", { life: "turn", members: [{ who: "scout", as: "reader" }], parts: [{ name: "fire", text: "The fire is low." }, { name: "watch", text: "Mara watches." }] });
  const r = await rig(
    shared,
    [call("open", "c1", { name: "camp" }), call("wait", "c2"), call("speak", "c3"), call("drop", "c4", { name: "window:camp/watch" }), done],
    [
      async () => {
        await shared.write(GM, "camp", "fire", { text: "The fire is out." });
        await shared.say(GM, "camp", "Douse it.");
      },
    ],
  );
  await r.run;
  const [, second, third, fourth, fifth] = r.requests;
  // Opened: one message after the work, the window as it stood.
  expect(textOf(second!.messages.at(-1)!)).toBe("# camp\n\n## fire\n\nThe fire is low.\n\n## watch\n\nMara watches.");
  // What the owner changed while the scout waited reaches it once, after its work.
  expect(textOf(third!.messages.at(-1)!)).toBe("Changed in camp: gm wrote fire as The fire is out.; gm said Douse it.");
  expect(all(fourth!).split("Changed in camp").length).toBe(2);
  // Its own words are seen, and not shown.
  expect(all(fifth!)).not.toContain("scout-1 said");
  expect(all(fifth!).split("Changed in camp").length).toBe(2);
  // A part let go is its line inside the window's message.
  expect(all(fifth!)).not.toContain("Mara watches.");
  expect(all(fifth!)).toContain("[let go: window:camp/watch]");
  expect(all(fifth!)).toContain("## fire\n\nThe fire is low.");
  expect(r.recorder.records.filter((record) => record.event.kind === "window_changed").map((record) => record.event.kind === "window_changed" && [record.agent?.id, record.event.op])).toEqual([["scout-1", "opened"]]);
  const last = r.kept.at(-1)!;
  expect(last.opened).toEqual([{ name: "camp", seen: Math.max(...(await shared.since("camp", 0)).map((change) => change.to)) }]);
  expect(last.things.map((thing) => [thing.name, thing.state])).toEqual([["window:camp/watch", "let_go"]]);
});

test("a window made again from what was kept opens what it held open as it stands, with what it let go let go, and shows only what changed after what it had seen", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  await shared.make(GM, "camp", { life: "turn", members: [{ who: "scout", as: "reader" }], parts: [{ name: "fire", text: "The fire is low." }, { name: "watch", text: "Mara watches." }] });
  const first = await rig(shared, [call("open", "c1", { name: "camp" }), call("drop", "c2", { name: "window:camp/watch" }), done], []);
  await first.run;
  const kept = first.kept.at(-1)!;
  // A build before kept no `opened`: such a window holds none open.
  expect(JSON.parse(JSON.stringify(kept))).toEqual(kept);

  await shared.say(GM, "camp", "Douse it.");
  await shared.write(GM, "camp", "fire", { text: "The fire is out." });
  const again = await rig(shared, [done], [], kept);
  await again.run;
  const [request] = again.requests;
  const sent = all(request!);
  expect(sent).toContain("## fire\n\nThe fire is out.");
  expect(sent).toContain("[let go: window:camp/watch]");
  expect(sent).not.toContain("Mara watches.");
  expect(textOf(request!.messages.at(-1)!)).toBe("Changed in camp: gm said Douse it.; gm wrote fire as The fire is out.");
  // Made again quietly: the trace is told nothing of opening it.
  expect(again.recorder.records.some((record) => record.event.kind === "window_changed")).toBe(false);

  const old = await rig(shared, [done], [], { things: kept.things.filter((thing) => thing.name !== "window:camp/watch") });
  await old.run;
  expect(all(old.requests[0]!)).not.toContain("# camp");
});

test("an opened window is laid out by the role the run's windows give the agent: a member written by a name that moved is the agent of the new name", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"], { moves: movesOf({ definitions: { pathfinder: "scout" } }) });
  await shared.make(GM, "camp", { life: "turn", members: [{ who: "pathfinder", as: "writer" }], parts: [{ name: "fire", text: "The fire is low." }] });
  const roled: WindowWords = { ...WORDS, kept: (fields) => `${LAYOUT(fields) ?? ""}\n\nrole: ${String((fields["window"] as JsonObject)["role"])}` };
  const r = await rig(shared, [call("open", "c1", { name: "camp" }), done], [], undefined, roled);
  await r.run;
  expect(textOf(r.requests[1]!.messages.at(-1)!)).toBe("# camp\n\n## fire\n\nThe fire is low.\n\nrole: writer");
});
