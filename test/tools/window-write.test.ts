// `window_write` and the shared windows' side of `window` (release 1.2.2's design, section 6), on a
// folder in memory: the owner makes a window and locks a part; a writer writes a part whole and mends
// one, and is refused the locked part with its owner named; the owner amends it with a reason, and is
// told it needs one without. Every answer is a line of the words given. Every text is invented.
import { expect, test } from "bun:test";
import type { JsonObject, ToolCtx } from "../../src/contract";
import { windowTool } from "../../src/tools/window";
import { windowWriteTool } from "../../src/tools/window-write";
import { shippedParts } from "../prompt/support";
import { folder, GM, MARA, windows } from "../windows/support";

/** Each line as its name and fields, so an answer says which line it is. */
const words = async () => (name: string, fields?: object) => `${name} ${JSON.stringify(fields ?? {})}`;
const ctx = (agent: ToolCtx["agent"]): ToolCtx => ({ agent, callId: "c1" }) as unknown as ToolCtx;
const text = (result: { content: readonly { type: string; text?: string }[] }): string => result.content.map((part) => part.text ?? "").join("");

test("the owner makes and locks; a writer writes and mends, and is refused what is locked; the owner amends it only with a reason", async () => {
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  const window = windowTool({ of: () => undefined, words, text: undefined, weights: () => ({ cached: 0.1, write: 1.25 }), shared });
  const write = windowWriteTool({ shared, words, notices: (name) => name, text: undefined });
  const run = async (tool: typeof write, args: JsonObject, agent = MARA) => text(await tool.run(args, ctx(agent)));

  expect(await run(window, { make: { name: "camp", life: "scene", members: [{ who: "@character:c-1", as: "writer" }], parts: [{ name: "fire", text: "Low." }] }, lock: { name: "camp", part: "fire" } }, GM)).toBe('made {"window":"camp","life":"scene","scene":true,"parts":1}\nlocked {"window":"camp","part":"fire"}');
  expect(await run(write, { window: "camp", part: "watch", text: "Mara watches." })).toBe('wrote {"window":"camp","part":"watch","version":1,"length":13}');
  expect(await run(write, { window: "camp", part: "watch", old: "Mara", new: "Rook" })).toBe('edited {"window":"camp","part":"watch","version":2,"length":13}');
  expect(await run(write, { window: "camp", part: "fire", text: "Out." })).toBe('shared_locked {"window":"camp","part":"fire","owner":"@gm"}');
  expect(await run(write, { window: "camp", part: "fire", text: "Out." }, GM)).toBe('shared_no_reason {"window":"camp","part":"fire"}');
  expect(await run(write, { window: "camp", part: "fire", text: "Out.", reason: "Rain." }, GM)).toBe('amended {"window":"camp","part":"fire","version":2,"reason":"Rain.","length":4}');
  expect(await run(write, { window: "camp", part: "fire" })).toBe('write_nothing {"window":"camp","part":"fire"}');
  expect(await run(window, { members: { name: "camp", remove: ["@gm"] } }, GM)).toBe('shared_owner_stays {"window":"camp","owner":"@gm"}');
});

test("the members a call added or removed are named once each, with three of them, and neither is said where the call changed none", async () => {
  const part = await shippedParts().part("window");
  if (part?.format !== "lines") throw new Error(".prompts/window.md is not a lines part");
  const shipped = async () => (name: string, fields?: object) => part.line(name, fields as never);
  const f = folder();
  const { shared } = windows(f, "t1", () => ["t1"]);
  const window = windowTool({ of: () => undefined, words: shipped, text: undefined, weights: () => ({ cached: 0.1, write: 1.25 }), shared });
  const run = async (args: JsonObject) => text(await window.run(args, ctx(GM)));
  const times = (said: string, sentence: string): number => said.split(sentence).length - 1;

  expect(await run({ make: { name: "camp", life: "scene" } })).toContain("You made the shared window camp");
  const added = await run({ members: { name: "camp", add: [{ who: "@character:c-1", as: "writer" }, { who: "@character:c-2", as: "reader" }, { who: "scribe", as: "writer" }] } });
  expect(added).toBe("The members of camp changed: added @character:c-1 (writer), @character:c-2 (reader), scribe (writer); the members it has now are in it when it is opened.");
  const removed = await run({ members: { name: "camp", remove: ["@character:c-1", "@character:c-2", "scribe"] } });
  expect(removed).toBe("The members of camp changed: removed @character:c-1, @character:c-2, scribe; the members it has now are in it when it is opened.");
  expect(times(added, " added ") + times(removed, " removed ")).toBe(2);
  const none = await run({ members: { name: "camp" } });
  expect(none).toBe("The members of camp changed: the members it has now are in it when it is opened.");
});
