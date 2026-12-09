// Tool search over a definition kept as a folder (`4.01-definitions.md`, section 2.1): its tools.yml
// holds, reaches and turns off tools and keeps families out, and `reach` on a tool lifts its family's
// out. A tool off or out of reach is neither found by `tool_search` nor run through `tool_use`; one
// within reach is both. The definition, its files and the tools are invented.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { JsonValue } from "../../../src/contract";
import type { AgentDefinition } from "../../../src/files/api";
import type { LoopToolResult } from "../../../src/loop/types";
import { TOOL_SEARCH, TOOL_USE, type ToolReach, toolSearch, toolUse } from "../../../src/tools/search";
import { type Bench, bench, ctxOf, fixtureTools, type Ran, textOf } from "./support";

const TOOLS = ["tools:", `  ${TOOL_SEARCH}: "held"`, `  ${TOOL_USE}: "held"`, '  world_query: "held"', '  weather_set: "off"', '  open_account: "reach"', "families:", '  money: "out"', '  maps: "out"', ""].join("\n");

let b: Bench;
let finder: AgentDefinition;
beforeAll(async () => {
  b = await bench({ ".agents/finder/agent.yml": 'description: "Finds what the point holds."\n', ".agents/finder/tools.yml": TOOLS });
  const read = await b.guidance.definition("finder");
  if (read === undefined) throw new Error("The finder's folder is read.");
  finder = read;
});
afterAll(async () => {
  await b.close();
});

/** What the harness gives tool search for the finder, as it gives it a definition's: its list, its families out and where its tools stand. */
function reach(ran: Ran): ToolReach {
  return {
    of: async () => ({ tools: fixtureTools(ran), fixed: finder.tools, outOfReach: finder.outOfReach, ...(finder.toolStates !== undefined ? { states: finder.toolStates } : {}) }),
    run: (tool, args, ctx) => tool.run(args, ctx),
  };
}

function found(result: LoopToolResult): JsonValue {
  const details = result.details;
  return typeof details === "object" && details !== null && !Array.isArray(details) ? (details["found"] ?? null) : null;
}

describe("a folder's tools.yml before tool search", () => {
  test("held, within reach and off: the held one in its list, the one nothing sets found, the one off not found", async () => {
    expect(finder.tools).toEqual([TOOL_SEARCH, TOOL_USE, "world_query"]);
    const search = toolSearch(b.deps(reach([])));
    expect(found(await search.run({ words: "weather" }, ctxOf()))).toEqual(["weather_clear"]);
    expect(found(await search.run({ words: "world tree" }, ctxOf()))).toEqual([]);
  });

  test("a family out is not found, and reach on one of its tools lifts it for that tool alone", async () => {
    const search = toolSearch(b.deps(reach([])));
    expect(found(await search.run({ words: "money" }, ctxOf()))).toEqual(["open_account"]);
    expect(found(await search.run({ words: "line of sight" }, ctxOf()))).toEqual([]);
  });

  test("a tool off or out of reach is not run through tool_use, and the answer says it is no tool the agent can reach; one within reach runs", async () => {
    const ran: Ran = [];
    const lines = await b.guidance.part("tool-search");
    if (lines?.format !== "lines") throw new Error("The shipped tool-search.md is a lines part.");
    const use = toolUse(b.deps(reach(ran)));
    for (const [name, args] of [
      ["weather_set", { region: "the point", state: "fog" }],
      ["apply_credit", { holder: "Mira", shop: "the chandler", amount: 4 }],
    ] as const) {
      const result = await use.run({ name, args }, ctxOf());
      expect([textOf(result), result.error]).toEqual([lines.line("no_tool", { tool: name }) ?? "", true]);
    }
    expect(ran).toEqual([]);
    expect((await use.run({ name: "open_account", args: { holder: "Mira", bank: "the harbor bank" } }, ctxOf())).error).toBeUndefined();
    expect(ran).toEqual(['open_account {"holder":"Mira","bank":"the harbor bank"}']);
  });
});
