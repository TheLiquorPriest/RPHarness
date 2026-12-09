// Pi's search text, as its own `tool_search` gives the ranker it, exported for a host that ranks its own
// tool records with `rankDocuments`: the description, the arguments' names and descriptions, read
// through a local `$ref`; the same text ranks the same tools alike. Every tool here is invented.
import { expect, test } from "bun:test";
import { rankDocuments } from "@earendil-works/pi-durable/search";
import { searchText } from "@earendil-works/pi-durable/tool-search";

const BELL = {
  description: "Tolls the drowned bell.",
  parameters: { type: "object", properties: { when: { $ref: "#/$defs/hour" } }, $defs: { hour: { type: "string", description: "The hour at which it tolls, by the harbor clock." } } },
};
const LEDGER = { description: "Opens a ledger for a holder.", parameters: { type: "object", properties: { holder: { type: "string", description: "Who keeps it." } } } };

test("a tool's search text is its description and its arguments' names and descriptions, read through a local $ref", () => {
  expect(searchText(BELL)).toBe("Tolls the drowned bell. when The hour at which it tolls, by the harbor clock.");
});

test("a host's records ranked with that text are found by the words of an argument's description", () => {
  const documents = [
    { name: "ledger_open", text: searchText(LEDGER) },
    { name: "bell_toll", text: searchText(BELL) },
  ];
  expect(rankDocuments("harbor clock", documents, 5)).toEqual(["bell_toll"]);
});
