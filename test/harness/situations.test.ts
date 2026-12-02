// A turn's situations: its kind, the kind of each thing that happened since, and each the host names
// in the request (`TurnRequest.situations`), matched against the config's `stack.added`, an always-on
// rule's `turns:` and a workflow's `situations:`. A workflow the briefing is handed for one is traced
// with the situations that hold it, and the workflow tool says it is before the lead already.
// Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { request, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const ADDED = "Fixture added file: speak to each member of the party in turn.";
const RULE = "Fixture rule: the party votes before it moves.";
const GATHERED = "Fixture workflow: gather the party before the reply.";
const FILES = {
  ".agents/chief.md": "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [workflow]\nreads: [rules, PARTY]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n",
  "PARTY.md": `${ADDED}\n`,
  "config.yml": "stack:\n  added:\n    fixture-party: [PARTY]\n",
  ".rules/fixture-party.md": `---\ndescription: Fixture - for a party's turns.\nagents: [chief]\nturns: [fixture-party]\n---\n${RULE}\n`,
  ".workflows/gathered.md": `---\nsituations: [fixture-party, fixture-storm]\n---\n${GATHERED}\n`,
};
const RELEASE = { pieces: [{ text: "<reply>The party sets out.</reply>" }] };

test("a situation the request names hands its added file, its rule and its workflow to the briefing, once each, and traces the workflow with it; a turn without it is handed none", async () => {
  const s = (open = await stage({ files: FILES, answers: [{ pieces: [{ call: "workflow", args: { name: "gathered" }, id: "w-1" }] }, RELEASE, RELEASE] }));
  expect((await s.turn(request("t1", { lead: "chief", situations: ["fixture-party", "fixture-party"] }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome.status).toBe("released");
  const [named, , plain] = s.model.requests.map((call) => call.messages.map((message) => textOf(message)));

  const briefing = named!.find((text) => text.startsWith("# Briefing for this turn"))!;
  for (const text of [ADDED, RULE, GATHERED]) expect(briefing.split(text)).toHaveLength(2);
  expect(named![0]).not.toContain(GATHERED);
  for (const text of [ADDED, RULE, GATHERED]) expect(plain!.join("\n")).not.toContain(text);

  const records = s.trace.records.flatMap((record) => (record.event.kind === "workflow" ? [record.event] : []));
  expect(records).toEqual([
    { kind: "workflow", workflow: "gathered", by: "situation", situations: ["fixture-party"] },
    { kind: "workflow", workflow: "gathered", by: "chosen" },
  ]);
  // Handed whole already, it is not given again when the lead names it.
  const answer = s.model.requests[1]!.messages.find((message) => message.role === "toolResult" && message.toolCallId === "w-1");
  expect(textOf(answer!)).not.toContain(GATHERED);
});
