// How a search orders the tools it covers (§6.8): Pi's own ranker (`rankDocuments`, BM25 over each
// tool's search text, `searchText`, as Pi's own `tool_search` builds it: its description and its
// arguments' names and descriptions; its name read apart, and its family as the text of its
// namespace), with one rule of RPH's over Pi's order: a tool whose whole name is one of the words
// asked comes first. Ties keep the order the tools are covered in. A tool Pi does not find, and no
// word names whole, is not found. `Rank` is the whole of it, so another can take its place.
import { rankDocuments } from "@earendil-works/pi-durable/search";
import { searchText } from "@earendil-works/pi-durable/tool-search";
import type { ReachableTool } from "./reach";

/** Orders the tools a search covers for the words asked, leaving out those the words do not find. */
export type Rank = (tools: readonly ReachableTool[], words: string) => ReachableTool[];

export const piRank: Rank = (tools, words) => {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const ranked = rankDocuments(words, tools.map((tool) => ({ name: tool.name, text: searchText(tool), namespaceText: tool.family })), tools.length).flatMap((name) => byName.get(name) ?? []);
  const whole = new Set(words.toLowerCase().split(/[\s,;]+/));
  const named = (tool: ReachableTool): boolean => whole.has(tool.name.toLowerCase());
  // Named whole: first, in Pi's order, then any Pi did not find, in the order they are covered in.
  return [...ranked.filter(named), ...tools.filter((tool) => named(tool) && !ranked.includes(tool)), ...ranked.filter((tool) => !named(tool))];
};
