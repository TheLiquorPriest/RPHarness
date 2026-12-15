// How a search orders the tools it covers (§6.8): Pi's `searchCatalog` (BM25 over each
// tool's description and its arguments' names and descriptions; its name read apart, and its family as the text of its
// namespace), with one rule of RPH's over Pi's order: a tool whose whole name is one of the words
// asked comes first. Ties keep the order the tools are covered in. A tool Pi does not find, and no
// word names whole, is not found. `Rank` is the whole of it, so another can take its place.
import { searchCatalog } from "@earendil-works/pi-codemode/discovery";
import type { ReachableTool } from "./reach";

/** Orders the tools a search covers for the words asked, leaving out those the words do not find. */
export type Rank = (tools: readonly ReachableTool[], words: string) => ReachableTool[];

export const piRank: Rank = (tools, words) => {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const catalog = {
    tools: tools.map(({ name, description, parameters, family }) => ({ name, description, inputSchema: parameters, namespace: family })),
    namespaces: [...new Set(tools.map((tool) => tool.family))].map((name) => ({ name })),
  };
  const ranked = searchCatalog(catalog, words, tools.length).flatMap(({ name }) => byName.get(name) ?? []);
  const whole = new Set(words.toLowerCase().split(/[\s,;]+/));
  const named = (tool: ReachableTool): boolean => whole.has(tool.name.toLowerCase());
  // Named whole: first, in Pi's order, then any Pi did not find, in the order they are covered in.
  return [...ranked.filter(named), ...tools.filter((tool) => named(tool) && !ranked.includes(tool)), ...ranked.filter((tool) => !named(tool))];
};
