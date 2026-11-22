// A definition's purposes (§5.4; series 1.2's plan, its section 6.3): `purposes:` maps each purpose a
// start may name to what the agent is handed for it, by the names `given:` takes, written as one
// bracketed mapping or one line a purpose under it, each list bracketed or one name a line; a name's
// own brackets, parentheses and commas stay whole. `given:` stays what a start that names no
// purpose, or one the map lacks, is handed. A header that cannot be read as a map of lists is
// reported at its line, and the rest of the definition stands. The Files page shows the purposes.
// Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { FileText } from "rp-harness/contract";
import { parseDefinition } from "rp-harness/helpers";
import { givenFor, loadGuidance } from "../../src/files/index";
import type { AgentDefinition, Problem } from "../../src/files/api";
import { type Bench, bench, scope } from "./support";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

/** A scout's definition with `given: [a, b, c]` and the header lines `rest` after it, from line 7 of its file. */
function scout(rest: string): string {
  return `---\nname: scout\ndescription: Walks ahead.\ntools: []\nreads: []\ngiven: [a, b, c]\n${rest}\n---\nYou walk ahead.\n`;
}

function read(text: string): { definition?: AgentDefinition; problems: Problem[] } {
  const lines = text.split("\n").length - 1;
  const file: FileText = { status: "read", path: "agents/scout.md", level: "global", kind: "yours", text, start: 1, end: lines, lines, bytes: Buffer.byteLength(text), hash: "0".repeat(64), modified: 0 };
  return parseDefinition(file, "scout", [], new Set(["scout"]));
}

const WHOLE = { "take-in": ["chat:history[scene]", "world:scene(full, map)"], check: ["lore:e-1", "prompt:history[-30:]"], quiet: [] };

test("a purpose a line, each list bracketed or one name a line, keeps every name whole", () => {
  const found = read(scout("purposes:\n  take-in: [chat:history[scene], world:scene(full, map)]\n  check:\n    - lore:e-1\n    - prompt:history[-30:]\n  quiet: []"));
  expect(found.problems).toEqual([]);
  expect(found.definition?.purposes).toEqual(WHOLE);
  expect(found.definition?.given).toEqual(["a", "b", "c"]);
});

test("one bracketed mapping reads the same, its names' own brackets and commas included", () => {
  const found = read(scout('purposes: { take-in: [chat:history[scene], world:scene(full, map)], check: [lore:e-1, "prompt:history[-30:]"], quiet: [] }'));
  expect(found.problems).toEqual([]);
  expect(found.definition?.purposes).toEqual(WHOLE);
});

test("a start is handed the list for its purpose, and given where it names none or one the map lacks", () => {
  const found = read(scout("purposes: {take-in: [a, b]}"))?.definition;
  if (found === undefined) throw new Error("The definition did not load.");
  expect(givenFor(found, "take-in")).toEqual({ names: ["a", "b"], unknown: false });
  expect(givenFor(found, undefined)).toEqual({ names: ["a", "b", "c"], unknown: false });
  expect(givenFor(found, "take-out")).toEqual({ names: ["a", "b", "c"], unknown: true });
  // A purpose is one the header names: none comes from what every object has.
  expect(givenFor(found, "constructor")).toEqual({ names: ["a", "b", "c"], unknown: true });
});

test("a definition without the header has no purposes, and every start is handed given", () => {
  const found = read(scout("opening: []"))?.definition;
  if (found === undefined) throw new Error("The definition did not load.");
  expect(found).not.toHaveProperty("purposes");
  expect(givenFor(found, "take-in")).toEqual({ names: ["a", "b", "c"], unknown: true });
});

test("a header that is no map of lists is reported at its line, and the rest of the definition stands", () => {
  const listed = read(scout("purposes: [a, b]"));
  expect(listed.problems).toEqual([expect.objectContaining({ path: "agents/scout.md", line: 7, message: expect.stringContaining("`purposes:` maps each purpose a start may name to what the agent is handed for it") })]);
  expect(listed.definition).toMatchObject({ name: "scout", given: ["a", "b", "c"] });
  expect(listed.definition).not.toHaveProperty("purposes");

  const one = read(scout("purposes:\n  take-in: [a]\n  check: { b: 1 }"));
  expect(one.problems).toEqual([expect.objectContaining({ line: 7, message: expect.stringContaining('`purposes:` gives "check" no list of names') })]);
  expect(one.definition?.purposes).toEqual({ "take-in": ["a"] });
});

test("the Files page shows each definition's purposes, and none for one without them", async () => {
  b = await bench({ chat: { "agents/scout.md": scout("purposes:\n  take-in: [chat:history[scene], b]"), "agents/plain.md": "---\nname: plain\ndescription: Plain.\ntools: []\nreads: []\ngiven: [a]\n---\nYou wait.\n" } });
  const views = await loadGuidance(b.host.files, scope).definitions();
  expect(views.find((view) => view.name === "scout")).toMatchObject({ given: ["a", "b", "c"], purposes: { "take-in": ["chat:history[scene]", "b"] } });
  expect(views.find((view) => view.name === "plain")).not.toHaveProperty("purposes");
});
