// A turn's situations: its kind, the kind of each thing that happened since, and each the host names
// in the request (`TurnRequest.situations`), matched against the config's `stack.added`, an always-on
// rule's `turns:` and a workflow's `situations:`. A workflow the briefing is handed for one is traced
// with the situations that hold it, and the workflow tool says it is before the lead already.
// Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { localScope } from "../../src";
import { artifactRef } from "../../src/artifacts/store";
import { definitionRef } from "../../src/artifacts/declarations";
import { gate, request, type Stage, stage, textOf } from "./support";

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

test("a local workflow with a missing required artifact holds the reply", async () => {
  const contracts = { version: 1, definitions: { sheet: { version: 1, storage: "document",
    parts: [{ key: "beat", repeat: "bNN", type: "text", min: 1 }] } },
    uses: [{ id: "plan", definition: "sheet@1", role: "author", require: "locked", fresh: "current", scope: "work",
      before: ["reply.release"] }] };
  const files = { ...FILES, ".workflows/gathered.md": FILES[".workflows/gathered.md"].replace("situations:",
    "contracts: " + JSON.stringify(contracts) + "\nsituations:") };
  const held = gate();
  files[".agents/chief.md"] = FILES[".agents/chief.md"].replace("[workflow]", "[workflow, contract_check]");
  const s = open = await stage({ files, answers: [
    { pieces: [{ call: "contract_check", id: "check", args: { mode: "resolve", name: "gathered" } }] },
    RELEASE, { pieces: [{ hold: held }, { text: "<reply>Ready.</reply>" }] }] });
  const scope = localScope(s.env.id, request("t1").scope);
  const workflows = await s.harness.definitions.effectiveWorkflows!(scope);
  const resolved = workflows.find(w => w.name === "gathered")!.resolution;
  if (resolved.status !== "resolved") throw Error(resolved.status);
  const done = s.turn(request("t1", { lead: "chief", situations: ["fixture-party"] }));
  try {
    await Promise.race([s.model.received(3), done.then(r => { throw Error(r.outcome.status); })]);
    expect(JSON.stringify(s.model.requests[1]!.messages.at(-1))).toContain(resolved.digest);
    expect(JSON.stringify(s.model.requests[2]!.messages.at(-1))).toContain("missing");
    const workflow = resolved.source;
    const basis = { scope: scope.path, sources: [], reads: [], contracts: [workflow] };
    const work = { assignment: "t1", attempt: scope.generation, session: scope.session };
    const input = { artifact: "plan", definition: definitionRef(workflow, "sheet", resolved.effective.definitions.sheet!), basis };
    const made = await s.harness.artifacts!.create(scope, { ...input, op: "make", expectedRev: null,
      parts: [{ key: "b01", value: "Ready", sources: [] }] });
    if (!made.ok) throw Error(JSON.stringify(made));
    const { revision } = made;
    expect((await s.harness.artifacts!.lock(scope, { ...input, op: "lock", expectedRev: revision.rev,
      role: "author", parts: revision.parts })).ok).toBe(true);
    const selected = await s.harness.contracts!.rebind(scope, "choose", null, { work, workflow, basis,
      comparison: workflow, contractDigest: resolved.digest, state: "declared",
      requirements: [{ state: "bound", use: "plan", artifact: artifactRef(revision) }] });
    expect(selected.ok).toBe(true);
  } finally { held.open(); }
  const { sink, outcome } = await done;
  expect(outcome.status).toBe("released");
  expect(sink.text).toBe("Ready.");
});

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
