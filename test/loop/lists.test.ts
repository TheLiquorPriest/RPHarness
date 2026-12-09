// A list given as text (`4.01-means.md` §5.7): read as the list only where the tool's schema refuses
// a string and takes the list, its whole text the JSON text of a list (pi-ai's `parseJsonWithRepair`);
// every other text reaches Pi's coercion as it was sent. The texts below pin what the reading takes
// at the pinned Pi, so that a later repair that mends more is caught here. And the fault itself: a
// declared list sent as its text reaches the tool as the list through the seat, Pi's own path of a
// call, for a host's tool and for one of the harness's own. Everything here is invented.
import { describe, expect, test } from "bun:test";
import { check, readList } from "../../src/loop/check";
import type { JsonValue } from "../../src/contract";
import { request, said, stage } from "../harness/support";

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

test("through the seat, a declared list sent as its text reaches a host's tool and the harness's own as the list", async () => {
  const seen: JsonValue[] = [];
  const s = await stage({
    durable: true,
    files: { ".agents/chief.md": "---\nname: chief\ndescription: Fixture chief.\nmodel: default\ntools: [tide_marks, window]\n---\nFixture chief: answer between <reply> and </reply>.\n" },
    tools: {
      tide_marks: {
        tier: "read",
        description: "Fixture: the tide marks of some days.",
        parameters: { properties: { days: { type: "array", items: { type: "integer" } } }, required: ["days"] },
        run: async (args) => {
          seen.push(args);
          return said("Marked.");
        },
      },
    },
    answers: [
      {
        pieces: [
          { call: "tide_marks", args: { days: "[3, 4]" }, id: "t-1" },
          { call: "window", args: { close: '["kit-room"]' }, id: "w-1" },
        ],
      },
      { pieces: [{ text: "<reply>Done.</reply>" }] },
    ],
  });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(seen).toEqual([{ days: [3, 4] }]);
  // The window tool names the window it was asked to close: the list's one name, not its text.
  const results = (s.model.requests[1]?.messages ?? []).flatMap((message) => (message.role === "toolResult" && message.toolCallId === "w-1" ? message.content : []));
  const text = results.map((piece) => (piece.type === "text" ? piece.text : "")).join("\n");
  expect(text).toContain("kit-room");
  expect(text).not.toContain('["kit-room"]');
});
