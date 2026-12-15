// The public discovery API and the ranker exposed to hosts share Pi's ordering.
import { expect, test } from "bun:test";
import { rankDocuments, searchCatalog } from "@earendil-works/pi-codemode/discovery";

const BELL = {
  description: "Tolls the drowned bell.",
  parameters: { type: "object", properties: { when: { $ref: "#/$defs/hour" } }, $defs: { hour: { type: "string", description: "The hour at which it tolls, by the harbor clock." } } },
};
const LEDGER = { description: "Opens a ledger for a holder.", parameters: { type: "object", properties: { holder: { type: "string", description: "Who keeps it." } } } };

const harbor = { name: "harbor" };
const tools = [
  { name: "ledger_open", namespace: harbor.name, description: LEDGER.description, inputSchema: LEDGER.parameters },
  { name: "bell_toll", namespace: harbor.name, description: BELL.description, inputSchema: BELL.parameters },
];
const catalog = { tools, namespaces: [harbor] };

test("search indexes argument names and follows local references, omitting shared namespace words within a namespace", () => {
  expect(searchCatalog(catalog, "when", 5).map((tool) => tool.name)).toEqual(["bell_toll"]);
  expect(searchCatalog(catalog, "harbor", 5, [harbor]).map((tool) => tool.name)).toEqual(["bell_toll"]);
  expect(searchCatalog(catalog, "harbor", 5)).toHaveLength(2);
});

test("discovery and the public ranker keep input order for Unicode ties", () => {
  const tied = tools.map((tool) => ({ ...tool, description: "Écluse", inputSchema: {} }));
  const documents = tied.map(({ name, description }) => ({ name, text: description }));
  const found = searchCatalog({ ...catalog, tools: tied }, "écluse", 5).map((tool) => tool.name);
  expect(found).toEqual(["ledger_open", "bell_toll"]);
  expect(found).toEqual(rankDocuments("écluse", documents, 5));
});
