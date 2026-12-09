// A list given as text (`4.01-means.md` §5.7): read as the list only where the tool's schema refuses
// a string and takes the list, its whole text the JSON text of a list (pi-ai's `parseJsonWithRepair`);
// every other text reaches Pi's coercion as it was sent. The texts below pin what the reading takes
// at the pinned Pi, so that a later repair that mends more is caught here. Everything here is invented.
import { describe, expect, test } from "bun:test";
import { check, readList } from "../../src/loop/check";
import type { JsonValue } from "../../src/contract";

/** A fixture tool's arguments: a list of names, a note, a note or a list, a list of counts. */
const SCHEMA = {
  type: "object",
  properties: {
    names: { type: "array", items: { type: "string" } },
    note: { type: "string" },
    either: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    counts: { type: "array", items: { type: "integer" } },
  },
};

function argsOf(args: Record<string, JsonValue>): JsonValue {
  const checked = check(SCHEMA, args);
  if (!("args" in checked)) throw new Error(`did not fit: ${JSON.stringify(checked)}`);
  return checked.args;
}

describe("a list given as text", () => {
  test("the JSON text of a list is read as the list where a list is declared, a real line break between its quotes kept, and [] as the empty list", () => {
    expect(argsOf({ names: '["a","b"]' })).toEqual({ names: ["a", "b"] });
    expect(argsOf({ names: '  ["line one\nline two"]  ' })).toEqual({ names: ["line one\nline two"] });
    expect(argsOf({ names: "[]" })).toEqual({ names: [] });
    // Read, then coerced as Pi coerces a list.
    expect(argsOf({ counts: '["1", 2]' })).toEqual({ counts: [1, 2] });
  });

  test("a text the schema takes stays text, though it is the text of a list", () => {
    expect(argsOf({ note: '["a","b"]', either: '["a"]' })).toEqual({ note: '["a","b"]', either: '["a"]' });
    expect(argsOf({ note: "[wip] the plan" })).toEqual({ note: "[wip] the plan" });
  });

  test("a text that is not wholly the JSON text of a list reaches Pi's coercion as it was sent: one item holding it whole", () => {
    for (const text of ["[wip]", "[a, b]", "['a','b']", '["a","b",]', '["a","b"', '["say "hi" now"]', "[1, 2] and more", "[x](http://a)", "[[draft]]", "plain"]) {
      expect(readList(text)).toBeUndefined();
      expect(argsOf({ names: text })).toEqual({ names: [text] });
    }
  });

  test("readList, a host's for an argument its tool leaves unchecked: a list as it is, the JSON text of one as it, anything else none", () => {
    expect(readList(["a"])).toEqual(["a"]);
    expect(readList(' ["a", 1] ')).toEqual(["a", 1]);
    expect(readList('["C:\\path"]')).toEqual(["C:\\path"]);
    expect(readList('{"a":1}')).toBeUndefined();
    expect(readList(3)).toBeUndefined();
  });
});
