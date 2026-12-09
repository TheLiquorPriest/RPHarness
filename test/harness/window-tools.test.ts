// The tools `tool_search` loaded, as things of the agent's window (4.84): listed as `tool:<name>`,
// let go of (no longer offered to its model, the change taken away after its work, its note
// standing there where it gave one) and brought back (declared again), each change from its next
// request; what the change spares and costs said by how its model takes it; and kept by a handoff,
// which names them. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { JsonValue } from "../../src/contract";
import { LEAD_FILE } from "../lead-file";
import { type RecordedRequest, request, said, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** The shipped lead, holding window too. */
const LEAD = LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, window]");
/** Models that take tools added mid-conversation: in place, folded into the opening list when taken away (`additions`); or natively, each change a block in its place (`native`). */
const ADDITIONS = { api: "openai-completions" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true } };
const NATIVE = { api: "anthropic-messages" as const, compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true } };

function weatherSet(ran: JsonValue[]) {
  return {
    tier: "read" as const,
    family: "weather",
    description: "Fixture: sets the weather over a region.",
    parameters: { properties: { region: { type: "string" }, state: { type: "string" } }, required: ["region", "state"] },
    run: async (args: JsonValue) => {
      ran.push(args);
      return said(`Weather set: ${JSON.stringify(args)}`);
    },
  };
}

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, callId: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

/** A call's answer as its call ended, on the trace: one a handoff took out of the work too. */
function ended(s: Stage, callId: string): string {
  return JSON.stringify(s.trace.of("tool_ended").find((record) => record.event.callId === callId)?.event.result ?? null);
}

/** The request that first carries the answer to `callId`. */
function after(s: Stage, callId: string): RecordedRequest {
  const found = s.model.requests.find((req) => req.messages.some((message) => message.role === "toolResult" && message.toolCallId === callId));
  if (found === undefined) throw new Error(`No request carries ${callId}'s answer.`);
  return found;
}

/** What the system messages after a request's opening add (`+name`) and take away (`-name`), with their text, in order. */
function changes(req: RecordedRequest): string[] {
  return req.messages.slice(1).flatMap((message) => (message.role === "system" && (message.toolsAdded !== undefined || message.toolsRemoved !== undefined) ? [[...(message.toolsAdded ?? []).map((tool) => `+${tool.name}`), ...(message.toolsRemoved ?? []).map((tool) => `-${tool.name}`), ...(textOf(message) !== "" ? [textOf(message)] : [])].join(" ")] : []));
}

test("on a model that takes added tools in place, a loaded tool is listed, let go of and brought back, with or without a note, each change saying what it spares or adds; a handoff keeps it and names it", async () => {
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    speaks: ADDITIONS,
    files: { ".agents/lead.md": LEAD },
    tools: { weather_set: weatherSet(ran) },
    answers: [
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }] },
      { pieces: [{ call: "window", args: {}, id: "w-1" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "tool:weather_set" }] }, id: "w-2" }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "fog" }, id: "own-1" }] },
      { pieces: [{ call: "window", args: { bring_back: ["tool:weather_set"] }, id: "w-3" }] },
      { pieces: [{ call: "weather_set", args: { region: "Gannet Rock", state: "gale" }, id: "own-2" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "tool:weather_set", note: "Fixture note: the gale is set." }] }, id: "w-4" }] },
      { pieces: [{ call: "window", args: { bring_back: ["tool:weather_set"], handoff: { note: "Fixture note: the rock.", keep: [] } }, id: "w-5" }] },
      { pieces: [{ text: "<reply>The gale comes on.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

  // The window's description names the tools of the lead's own list as those that always stay, and the loaded ones among its things.
  const opening = s.model.requests[0]!.messages[0];
  const described = (opening?.role === "system" ? (opening.toolsAdded ?? []) : []).find((tool) => tool.name === "window")?.description ?? "";
  expect(described).toContain("after your opening instructions and the tools of your own list, which always stay");
  expect(described).toContain("call:<id> for the result of one of your calls, tool:<name> for a tool that tool_search loaded, work:<first call id>");
  // Listed after the rest, as a tool tool_search loaded, carried.
  const listed = answerTo(s, "w-1").split("\n").find((line) => line.startsWith("tool:weather_set: "));
  expect(listed).toStartWith("tool:weather_set: a tool that tool_search loaded");
  const tokens = Number(/^tool:weather_set, a tool of (\d+) tokens/.exec(answerTo(s, "w-2"))?.[1]);
  expect(tokens).toBeGreaterThan(0);
  expect(listed).toContain(`${tokens} tokens`);

  // Let go: no longer offered, taken away after the work; what each later call is spared said as for every change.
  const [letGo, spared] = answerTo(s, "w-2").split("\n");
  expect(letGo).toBe(`tool:weather_set, a tool of ${tokens} tokens, is let go from your next call: it is no longer offered to you, and tool_search with its name loads it again.`);
  expect(spared).toStartWith(`From your next call each call is spared ${tokens} tokens`);
  expect(changes(after(s, "w-2"))).toEqual(["+weather_set", "-weather_set"]);
  expect(answerTo(s, "own-1")).toBe("weather_set is not in your own list of tools, but it is within your reach: tool_search with its name loads it, and you then call it by that name.");

  // Brought back: declared again after the work, called by its own name.
  const [back, added] = answerTo(s, "w-3").split("\n");
  expect(back).toBe(`tool:weather_set, a tool of ${tokens} tokens, is offered to you again from your next call, called by its own name.`);
  expect(added).toStartWith(`From your next call each call carries ${tokens} tokens more`);
  expect(changes(after(s, "w-3"))).toEqual(["+weather_set", "-weather_set", "+weather_set"]);
  expect(ran).toEqual([{ region: "Gannet Rock", state: "gale" }]);

  // Let go with a note: the note stands where the tool is taken away, its line counted.
  const noted = answerTo(s, "w-4").split("\n")[0];
  const line = Number(/your note of (\d+) tokens kept with it/.exec(noted ?? "")?.[1]);
  expect(line).toBeGreaterThan(0);
  expect(noted).toBe(`tool:weather_set, a tool of ${tokens} tokens, is let go from your next call, your note of ${line} tokens kept with it: it is no longer offered to you, and tool_search with its name loads it again.`);
  expect(changes(after(s, "w-4")).at(-1)).toBe(`-weather_set [Let go: tool:weather_set, ${tokens} tokens. window {"bring_back": ["tool:weather_set"]} brings it back whole. Your note: Fixture note: the gale is set.]`);

  // A handoff keeps the loaded tools, names them, and declares them again in the fresh window.
  expect(ended(s, "w-5")).toContain("From your next call you go on in a fresh window: your opening instructions, your tools (those you loaded among them: tool:weather_set) and your note. Everything else leaves the window and can be brought back.");
  expect(changes(s.model.requests.at(-1)!)).toEqual(["+weather_set"]);
});

test("on a model that takes tool changes in their place, a change spares nothing and says the block it costs once; a handoff with no tool loaded says the window's own line", async () => {
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    speaks: NATIVE,
    files: { ".agents/lead.md": LEAD },
    tools: { weather_set: weatherSet(ran) },
    answers: [
      { pieces: [{ call: "window", args: { handoff: { note: "Fixture note: nothing yet.", keep: [] } }, id: "h-1" }] },
      { pieces: [{ call: "tool_search", args: { words: "weather" }, id: "search-1" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "tool:weather_set" }] }, id: "w-1" }] },
      { pieces: [{ call: "window", args: { let_go: [{ name: "tool:weather_set" }], bring_back: ["tool:tide_read"] }, id: "w-2" }] },
      { pieces: [{ call: "window", args: { bring_back: ["tool:weather_set"] }, id: "w-3" }] },
      { pieces: [{ text: "<reply>The glass holds.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");

  expect(ended(s, "h-1")).toContain("From your next call you go on in a fresh window: your opening instructions, your tools and your note. Everything else leaves the window and can be brought back.");
  const lines = answerTo(s, "w-1").split("\n");
  expect(lines).toHaveLength(2);
  const block = Number(/one block of (\d+) tokens/.exec(lines[1] ?? "")?.[1]);
  expect(block).toBeGreaterThan(0);
  expect(lines[1]).toBe(`On your model this change spares later calls nothing, since the tool keeps its place in your conversation where the cache reads it; it costs one block of ${block} tokens, once, at your next call.`);
  // Asked again, and of a tool never loaded, it is refused as any thing is.
  expect(answerTo(s, "w-2").split("\n")).toEqual(["tool:weather_set is let go already.", "tool:tide_read is not in your window as of your last request; window with nothing asked lists what is."]);
  const back = answerTo(s, "w-3").split("\n");
  expect(back[0]).toStartWith("tool:weather_set, a tool of ");
  expect(back[1]).toStartWith("On your model this change spares later calls nothing");
  expect(changes(s.model.requests.at(-1)!)).toEqual(["+weather_set", "-weather_set", "+weather_set"]);
  expect(ran).toEqual([]);
});
