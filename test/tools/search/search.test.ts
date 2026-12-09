// `tool_search` (§6.8): every tool an agent may reach beyond its fixed list, found by words in its
// name, its family and its description, each given with a line on what it does and what it takes,
// in a plain, stable order.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { JsonValue } from "../../../src/contract";
import type { LoadedTools, LoopToolResult } from "../../../src/loop/types";
import { TOOL_SEARCH, TOOL_USE, toolSearch } from "../../../src/tools/search";
import { type Bench, bench, ctxOf, fixtureTools, standIn, textOf } from "./support";

let b: Bench;
beforeAll(async () => {
  b = await bench();
});
afterAll(async () => {
  await b.close();
});

const FIXED = [TOOL_SEARCH, TOOL_USE, "world_query"];

async function search(args: JsonValue, fixed: readonly string[] = FIXED): Promise<LoopToolResult> {
  return toolSearch(b.deps(standIn(fixtureTools([]), { fixed }))).run(args, ctxOf());
}

function found(result: LoopToolResult): JsonValue {
  const details = result.details;
  return typeof details === "object" && details !== null && !Array.isArray(details) ? (details["found"] ?? null) : null;
}

async function lines() {
  const part = await b.guidance.part("tool-search");
  if (part?.format !== "lines") throw new Error("The shipped tool-search.md is a lines part.");
  return part;
}

describe("tool_search", () => {
  test("a tool is found by a word of its name, of its description, or its family, and the answer says what it does and what it takes", async () => {
    const byName = await search({ words: "weather" });
    expect(found(byName)).toEqual(["weather_clear", "weather_set"]);
    const line = textOf(byName)
      .split("\n")
      .find((l) => l.startsWith("weather_set"));
    expect(line).toContain("(time)");
    expect(line).toContain("Sets the weather over a region for a while.");
    // A line on what it does: the description's second line is not given.
    expect(line).not.toContain("how the sky now stands");
    expect(line).toContain("{region: string, state: string, minutes?: number}");

    expect(found(await search({ words: "deposit" }))).toEqual(["open_account"]);
    expect(found(await search({ words: "money" }))).toEqual(["apply_credit", "open_account"]);
    expect(textOf(await search({ words: "line of sight" }))).toContain('{from: string, to: string, through?: "walls"|"doors", waypoints?: string[]}');
  });

  test("a tool of the fixed list is not found, nor are tool_search and tool_use themselves", async () => {
    expect(found(await search({ words: "world tree" }))).toEqual([]);
    expect(found(await search({ words: "world tree" }, [TOOL_SEARCH, TOOL_USE]))).toEqual(["world_query"]);
    const withSearch = [...fixtureTools([]), toolSearch(b.deps(standIn([])))];
    const own = await toolSearch(b.deps(standIn(withSearch, { fixed: [] }))).run({ words: "tool_search finds tools" }, ctxOf());
    expect(found(own)).not.toContain(TOOL_SEARCH);
  });

  test("ranking: a tool named exactly comes first, then name over family over description, a word many tools share counting for little; the same words give the same list", async () => {
    // map_measure scores higher on these words, but map_lay is named exactly.
    expect(found(await search({ words: "map_lay measure distance squares sight" }))).toEqual(["map_lay", "map_measure"]);
    expect(found(await search({ words: "measure distance squares sight" }))).toEqual(["map_measure", "map_lay"]);
    // "drive" is a part of one tool's name, "sum" a word of another's description.
    expect(found(await search({ words: "sum drive" }))).toEqual(["vehicles_drive", "apply_credit"]);
    // "a" starts a word of nearly every tool, so it finds them all and counts for little: the two named for the weather come first, and equal scores keep name order.
    expect(found(await search({ words: "a weather" }))).toEqual(["weather_clear", "weather_set", "apply_credit", "open_account", "map_lay", "map_measure", "vehicles_drive"]);
    const first = found(await search({ words: "map region sky account" }));
    expect(found(await search({ words: "map region sky account" }))).toEqual(first);
  });

  test("the answer gives at most the limit, and says how many more were found", async () => {
    const result = await search({ words: "weather money maps", limit: 2 });
    expect(found(result)).toHaveLength(2);
    expect(textOf(result).split("\n").at(-1)).toBe((await lines()).line("more", { count: 4 }) ?? "");
  });

  test("nothing found, and no words, are answered in the lines of the file", async () => {
    const none = await search({ words: "submarine" });
    expect([textOf(none), none.error]).toEqual([(await lines()).line("none_found", { words: "submarine" }) ?? "", undefined]);
    const empty = await search({ words: "  " });
    expect([textOf(empty), empty.error]).toEqual([(await lines()).line("no_words") ?? "", true]);
  });

  test("on a model that loads them, the tools it shows are loaded, and named so: those loaded now, those loaded earlier and still the agent's, or both; on any other, nothing is loaded or said of it", async () => {
    const loads = (offered: readonly string[]): LoadedTools => ({ changes: "additions", list: () => offered.map((name) => ({ name, tokens: 10, age: 0, offered: true })), claim: (names) => names.filter((name) => !offered.includes(name)), offer: async () => ({ spared: 0, following: 0, block: 0, line: 0 }) });
    const loading = (offered: readonly string[]) => toolSearch(b.deps(standIn(fixtureTools([]), { fixed: FIXED }))).run({ words: "weather" }, { ...ctxOf(), loads: loads(offered) });
    const loadedOf = (result: LoopToolResult) => (result.load ?? []).map((tool) => tool.name);
    const last = (result: LoopToolResult) => textOf(result).split("\n").at(-1);

    const fresh = await loading([]);
    expect(loadedOf(fresh)).toEqual(["weather_clear", "weather_set"]);
    expect(last(fresh)).toBe("Loaded for you: weather_clear, weather_set. From your next call, call a loaded tool by its own name, as one of your own.");

    const again = await loading(["weather_clear", "weather_set"]);
    expect(loadedOf(again)).toEqual([]);
    expect(last(again)).toBe("Loaded earlier and still yours: weather_clear, weather_set.");

    const both = await loading(["weather_set"]);
    expect(loadedOf(both)).toEqual(["weather_clear"]);
    expect(last(both)).toBe("Loaded for you: weather_clear. From your next call, call a loaded tool by its own name, as one of your own. Loaded earlier and still yours: weather_set.");

    const plain = await search({ words: "weather" });
    expect(plain.load).toBeUndefined();
    expect(textOf(plain)).not.toContain("Loaded");
  });

  test("what a tool takes is written with the file's word for a value of any kind: changed in the player's own file, the answer follows", async () => {
    const changed = await bench({ ".prompts/tool-search.md": "---\ndescription: Fixture - tool search's words, changed.\nformat: lines\n---\nfound: {{name}} takes {{takes}}\nuntyped: whatever\n" });
    try {
      const omen = { name: "omen_read", family: "omens", description: "Reads an omen in the sky.", parameters: { type: "object", properties: { sign: {}, hour: { type: "integer" } }, required: ["sign"] }, run: async () => ({ content: [] }) };
      const result = await toolSearch(changed.deps(standIn([omen]))).run({ words: "omen" }, ctxOf());
      expect(textOf(result)).toBe("omen_read takes {sign: whatever, hour?: integer}");
    } finally {
      await changed.close();
    }
  });
});

describe("tool_search {guide}", () => {
  /** A guide file of one fixture tool and the guide of its family, at the player's own level. */
  const GUIDES = {
    ".tools/weather_set.guide.md": "---\ndescription: Fixture - weather_set's guide.\n---\nstate is one of clear, fog, rain or storm.\n\n    weather_set {\"region\": \"r-4\", \"state\": \"fog\"}\n",
    ".tools/time.md": "---\ndescription: Fixture - the time tools' guide.\n---\nEach time tool names a region by its id.\n",
  };
  let g: Bench;
  beforeAll(async () => {
    g = await bench(GUIDES);
  });
  afterAll(async () => {
    await g.close();
  });

  async function guide(args: JsonValue, options: { fixed?: readonly string[]; outOfReach?: readonly string[] } = {}): Promise<LoopToolResult> {
    return toolSearch(g.deps(standIn(fixtureTools([]), { fixed: options.fixed ?? FIXED, ...(options.outOfReach !== undefined ? { outOfReach: options.outOfReach } : {}) }))).run(args, ctxOf());
  }

  test("a tool's guide file is given whole by the tool's name, with no words, and again each time it is asked", async () => {
    const said = (await lines()).line("guide_whole", { name: "weather_set", guide: 'state is one of clear, fog, rain or storm.\n\n    weather_set {"region": "r-4", "state": "fog"}' });
    const tool = toolSearch(g.deps(standIn(fixtureTools([]), { fixed: FIXED })));
    const first = await tool.run({ guide: "weather_set" }, ctxOf());
    const again = await tool.run({ guide: "weather_set" }, ctxOf());
    for (const result of [first, again]) expect([textOf(result), result.error, result.details]).toEqual([said ?? "", undefined, { guide: "weather_set", given: "guide" }]);
  });

  test("RPH's own guide files are shipped and given by their tool's name", async () => {
    const named = (name: string, family: string) => ({ name, family, description: "A stand-in.", parameters: { type: "object", properties: {} }, run: async () => ({ content: [] }) });
    const tools = [named("delegate", "agents"), named("prompt", "prompt"), named("lore_read", "lore"), named("file_write", "files")];
    const search = toolSearch(b.deps(standIn(tools, { fixed: [TOOL_SEARCH, TOOL_USE, ...tools.map((tool) => tool.name)] })));
    for (const [name, words] of [["delegate", "chat:history[#120..#179]"], ["prompt", "history[#120..#130]"], ["lore_read", "the short line the lore's index keeps for it"], ["file_write", "the notes folder, and this turn's own folders"]] as const) {
      const result = await search.run({ guide: name }, ctxOf());
      expect([textOf(result).includes(words), result.details]).toEqual([true, { guide: name, given: "guide" }]);
    }
  });

  test("a family's guide is given whole by the family's name", async () => {
    const result = await guide({ guide: "time" });
    expect([textOf(result), result.error, result.details]).toEqual([(await lines()).line("guide", { family: "time", guide: "Each time tool names a region by its id." }) ?? "", undefined, { guide: "time", given: "family" }]);
  });

  test("a tool with no guide file is given its whole description with each argument's words, as its declaration carries them", async () => {
    const part = await lines();
    // The second line of a description, which a search leaves out, is in the guide; so are an argument's own words.
    const weather = fixtureTools([]).find((tool) => tool.name === "weather_set");
    if (weather === undefined) throw new Error("The fixture has weather_set.");
    const described = { ...weather, name: "weather_turn", parameters: { type: "object", properties: { region: { type: "string", description: "The region's id." }, state: { type: "string" }, minutes: { type: "number" } }, required: ["region", "state"] } };
    const result = await toolSearch(g.deps(standIn([described], { fixed: [TOOL_SEARCH, TOOL_USE, "weather_turn"] }))).run({ guide: "weather_turn" }, ctxOf());
    const argumentLines = [part.line("guide_argument", { name: "region", optional: false, takes: "string", words: "The region's id." }), part.line("guide_argument", { name: "state", optional: false, takes: "string" }), part.line("guide_argument", { name: "minutes", optional: true, takes: "number" })];
    expect([textOf(result), result.details]).toEqual([part.line("guide_whole", { name: "weather_turn", guide: `Sets the weather over a region for a while.\nThe answer says how the sky now stands.\n\n${argumentLines.join("\n")}` }) ?? "", { guide: "weather_turn", given: "declaration" }]);
    // A tool a search would find, not one the agent holds, is given the same way.
    expect(textOf(await guide({ guide: "weather_clear" }))).toBe(part.line("guide_whole", { name: "weather_clear", guide: `Clears the weather a region was given, back to its season's own.\n\n${part.line("guide_argument", { name: "region", optional: false, takes: "string" })}` }) ?? "");
  });

  test("a name that is no tool or family it can reach is answered so, as an error; a family kept out of its reach has no guide for it", async () => {
    for (const [name, outOfReach] of [["submarine", []], ["weather_set", ["time"]], ["time", ["time"]]] as const) {
      const result = await guide({ guide: name }, { outOfReach });
      expect([textOf(result), result.error]).toEqual([(await lines()).line("guide_none", { name }) ?? "", true]);
    }
  });

  test("with words too, the guide comes first and the search after it, and the family asked for is not given twice", async () => {
    const result = await guide({ guide: "time", words: "weather" });
    const text = textOf(result);
    expect(text.startsWith((await lines()).line("guide", { family: "time", guide: "Each time tool names a region by its id." }) ?? "")).toBe(true);
    expect(text.split("Each time tool names a region by its id.")).toHaveLength(2);
    expect(found(result)).toEqual(["weather_clear", "weather_set"]);
  });
});
