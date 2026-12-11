// An agent thinks at its definition's `effort:`, or, where it names none, at its connection's own;
// `connections.<connection>.effort` stands over the definition's, as ours, and its own files over
// that. `definitions.list` gives what each definition runs on, resolved among the user's connections
// (C28), each value with where it comes from: a whole file's header line as a key of ours.
import { afterEach, expect, test } from "bun:test";
import { request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = "---\nname: lead\ndescription: Fixture lead on a named connection.\nmodel: Floor\neffort: low\ntools: [todo]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture lead: answer the player.\n";

test("a config that sets `connections.<connection>.effort` for the agent's connection: the agent runs at it over its definition's effort, and nothing is logged", async () => {
  const s = (open = await stage({ config: "connections:\n  Floor:\n    effort: high\n", files: { ".agents/lead.md": LEAD }, answers: [{ pieces: [{ text: "<reply>The lamp turns.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(s.model.requests[0]!.options.reasoning).toBe("high");
  expect(s.logged.filter((line) => line.fields?.setting === "connections.Floor.effort")).toEqual([]);
});

test("definitions.list gives each definition's resolved connection, model and effort: its own, the default's where it names none, the connection's own effort where it says inherit", async () => {
  const definition = (name: string, header: string): string => `---\nname: ${name}\ndescription: Fixture ${name}.\n${header}---\nFixture ${name}: keep the harbour.\n`;
  const s = (open = await stage({
    files: {
      ".agents/lead.md": LEAD,
      ".agents/scribe.md": definition("scribe", ""),
      ".agents/keeper.md": definition("keeper", "model: Floor\n"),
      ".agents/drifter.md": definition("drifter", "model: Gone\neffort: high\n"),
      ".agents/climber.md": definition("climber", "effort: max\n"),
    },
    answers: [],
  }));
  // The first connection saved is the default.
  const harbour = await s.harness.models.save(USER, { name: "Harbour", provider: "deepseek", auth: "key", model: "harbour-model", effort: "high" }, "sk-harbour-0123456789");
  const floor = await s.harness.models.save(USER, { name: "Floor", provider: "deepseek", auth: "key", model: "floor-model", effort: "medium" }, "sk-floor-0123456789");
  const listed = await s.harness.definitions.list(request("t1").scope);
  const runsOn = Object.fromEntries(listed.filter((d) => ["lead", "scribe", "keeper", "drifter", "climber"].includes(d.name)).map((d) => [d.name, d.runsOn]));
  /** A key a whole file's header sets, at its line: ours, as the order reads a whole file. */
  const header = (name: string, key: string, line: number, value: string) => ({ by: "key" as const, ours: true, source: { key, level: "global" as const, line, path: `@global/.agents/${name}.md`, value } });
  expect(runsOn).toEqual({
    lead: { connection: { id: floor.id, name: "Floor" }, model: "floor-model", effort: "low", sent: "low", from: { connection: header("lead", "connection", 4, "Floor"), model: { by: "connection" }, effort: header("lead", "effort", 5, "low") }, profile: null },
    scribe: { connection: { id: harbour.id, name: "Harbour" }, model: "harbour-model", effort: "high", sent: "high", from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "connection" } }, profile: null },
    keeper: { connection: { id: floor.id, name: "Floor" }, model: "floor-model", effort: "medium", sent: "medium", from: { connection: header("keeper", "connection", 4, "Floor"), model: { by: "connection" }, effort: { by: "connection" } }, profile: null },
    drifter: { connection: null, model: null, effort: "high", sent: null, from: { connection: header("drifter", "connection", 4, "Gone"), model: { by: "connection" }, effort: header("drifter", "effort", 5, "high") }, profile: null },
    // Set to max, on a model with no level so high: it is sent the nearest it has.
    climber: { connection: { id: harbour.id, name: "Harbour" }, model: "harbour-model", effort: "max", sent: "high", from: { connection: { by: "default" }, model: { by: "connection" }, effort: header("climber", "effort", 4, "max") }, profile: null },
  });
  // Every definition listed says what it runs on.
  for (const d of listed) expect({ name: d.name, runsOn: d.runsOn !== undefined }).toEqual({ name: d.name, runsOn: true });
});
