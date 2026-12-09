// What an agent runs on (Q5), as the Agents page shows it (`definitions.list`): the one order over
// its files in its general run (`runs-on.ts`), each of the three with where it comes from, and the
// profile in force. The user's own files stand over the profile in force, the profile in force over
// ours (a shipped folder, or a whole file's header), the connection's effort setting over ours for
// the effort, and his default connection and the connection's own last; a profile's rows nearest
// first (the definition's, its lane's, its tier's, `_all`). The order section by section is
// `runs-on.test.ts`'s. Every name here is invented.

import { afterEach, expect, test } from "bun:test";
import type { ConnectionList, ConnectionView, Effort } from "../../src/contract";
import { loadGuidance } from "../../src/files";
import { parseDefinition } from "../../src/files/definitions";
import { definitionRun, runMeans } from "../../src/harness/means";
import { readSettings } from "../../src/harness/settings";
import { unreadOf } from "../../src/harness/settings/carried";
import { type Bench, bench, scope } from "../files/support";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

const QUIET = (): void => {};
const LOG = { debug: QUIET, info: QUIET, warn: QUIET, error: QUIET };

function connection(id: string, name: string, model: string, effort?: ConnectionView["effort"]): ConnectionView {
  return { id, name, provider: "deepseek", auth: "key", model, ...(effort !== undefined ? { effort } : {}), default: false, key: { set: true, waiting: false } };
}

/** Three connections, Harbour the default: Harbour has its own effort, the others none. */
const LIST: ConnectionList = { default: "c-harbour", providers: [], connections: [connection("c-harbour", "Harbour", "harbour-model", "medium"), connection("c-lantern", "Lantern", "lantern-model"), connection("c-tide", "Tide", "tide-model")] };

/** A whole file of ours that names its connection and effort, as a shipped header does. */
const SCRIBE = "---\nname: scribe\ndescription: Keeps the log.\nmodel: Lantern\neffort: low\n---\nThe scribe.\n";

/** A profile's folder: its `profile.yml` and a `config.yml` for each row, by the row's folder. */
function profile(name: string, rows: Record<string, string>): Record<string, string> {
  return { [`.profiles/${name}/profile.yml`]: `name: "${name}"\n`, ...Object.fromEntries(Object.entries(rows).map(([row, text]) => [`.profiles/${name}/${row}/config.yml`, text])) };
}

/** What each of the three is and where it comes from, as the Agents page shows it, with `profile` in force and these effort settings. */
async function runOf(agent: string, settings: { profile?: string; efforts?: Record<string, Effort> } = {}): Promise<Record<string, unknown>> {
  const means = await runMeans({ connections: { list: async () => LIST }, scope, log: LOG, guidance: loadGuidance(b!.host.files, scope), settings: { ...(settings.profile !== undefined ? { profile: settings.profile } : {}), efforts: settings.efforts ?? {} } }, agent, {});
  const run = definitionRun(means.resolved);
  return { connection: run.connection?.name ?? null, model: run.model, effort: run.effort, from: run.from, profile: run.profile };
}

test("his own files stand over the profile in force, the profile over ours, ours over his default; `default` names the default", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": SCRIBE, ".agents/keeper.md": "---\nname: keeper\ndescription: Keeps the keys.\n---\nThe keeper.\n" }, global: { ...profile("quiet", { _all: 'connection: "Tide"\n' }), ".agents/scribe/config.yml": 'connection: "c-harbour"\n' } });
  expect(await runOf("scribe", { profile: "quiet" })).toMatchObject({ connection: "Harbour", from: { connection: { by: "key", ours: false } }, profile: "quiet" });
  await b.drop("global", ".agents/scribe/config.yml");
  expect(await runOf("scribe", { profile: "quiet" })).toMatchObject({ connection: "Tide", from: { connection: { by: "profile", profile: "quiet", selector: "*" } } });
  expect(await runOf("scribe")).toMatchObject({ connection: "Lantern", from: { connection: { by: "key", ours: true } }, profile: null });
  expect(await runOf("keeper")).toMatchObject({ connection: "Harbour", from: { connection: { by: "default" } } });
  await b.put("global", ".agents/keeper/config.yml", 'connection: "default"\n');
  expect(await runOf("keeper")).toMatchObject({ connection: "Harbour", from: { connection: { by: "key", ours: false } } });
});

test("a profile's rows hold nearest first: the definition's, its lane's, its tier's, then _all; a definition with no lane or tier is selected by none of those rows", async () => {
  const agent = (name: string, header: string): Record<string, string> => ({ [`.agents/${name}.md`]: `---\nname: ${name}\ndescription: Fixture ${name}.\n${header}---\nThe ${name}.\n` });
  b = await bench({
    shipped: { ...agent("scribe", "lane: watch\ntier: deck\n"), ...agent("keeper", "lane: watch\ntier: deck\n"), ...agent("marker", "tier: deck\n"), ...agent("plain", "") },
    global: profile("watchful", {
      scribe: 'effort: "max"\n',
      "_lane.watch": 'effort: "high"\nmodel: "lane-model"\n',
      "_tier.deck": 'effort: "low"\nmodel: "tier-model"\nconnection: "Tide"\n',
      _all: 'effort: "minimal"\nmodel: "every-model"\nconnection: "Harbour"\n',
    }),
  });
  const watchful = { profile: "watchful" };
  expect(await runOf("scribe", watchful)).toMatchObject({ effort: "max", model: "lane-model", connection: "Tide", from: { effort: { selector: "scribe" }, model: { selector: "lane:watch" }, connection: { selector: "tier:deck" } } });
  expect(await runOf("keeper", watchful)).toMatchObject({ effort: "high", from: { effort: { selector: "lane:watch" } } });
  expect(await runOf("marker", watchful)).toMatchObject({ effort: "low", model: "tier-model", from: { effort: { selector: "tier:deck" } } });
  // A definition whose header names no lane or tier: only its own row and _all select it.
  expect(await runOf("plain", watchful)).toMatchObject({ effort: "minimal", model: "every-model", connection: "Harbour", from: { effort: { selector: "*" }, model: { selector: "*" }, connection: { selector: "*" } } });
});

test("a definition's header names its tier and lane, which the profile's rows select it by; one that is not a name is a problem and selects nothing", async () => {
  const header = (lines: string): string => `---\ndescription: Keeps the log.\n${lines}---\nThe keeper.\n`;
  const read = (lines: string) => parseDefinition({ status: "read", path: "@global/.agents/keeper.md", level: "global", kind: "yours", text: header(lines), start: 1, end: 1, lines: 1, bytes: 0, hash: "", modified: 0 }, "keeper", [], new Set());
  const placed = read("tier: deck\nlane: watch\n");
  expect(placed.problems).toEqual([]);
  expect(placed.definition).toMatchObject({ tier: "deck", lane: "watch" });
  const wrong = read("tier: Deck Hand\nlane: [watch]\n");
  expect(wrong.problems.map((p) => p.line)).toEqual([3, 4]);
  expect(wrong.definition?.tier).toBeUndefined();
  b = await bench({ global: { ...profile("watchful", { "_lane.watch": 'effort: "high"\n', "_tier.deck": 'model: "tier-model"\n', _all: 'effort: "minimal"\nmodel: "every-model"\n' }), ".agents/keeper.md": header("tier: deck\nlane: watch\n") } });
  expect(await runOf("keeper", { profile: "watchful" })).toMatchObject({ effort: "high", model: "tier-model", from: { effort: { selector: "lane:watch" }, model: { selector: "tier:deck" } } });
  await b.put("global", ".agents/keeper.md", header("tier: Deck Hand\nlane: [watch]\n"));
  expect(await runOf("keeper", { profile: "watchful" })).toMatchObject({ effort: "minimal", model: "every-model" });
});

test("each field is resolved on its own: a nearer row or place that leaves a field open hands it to the next", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": SCRIBE }, global: { ...profile("quiet", { scribe: 'effort: "high"\n', _all: 'connection: "Tide"\nmodel: "tide-large"\neffort: "low"\n' }), ".agents/scribe/config.yml": 'model: "own-model"\n' } });
  expect(await runOf("scribe", { profile: "quiet" })).toMatchObject({
    connection: "Tide",
    model: "own-model",
    effort: "high",
    from: { connection: { by: "profile", profile: "quiet", selector: "*" }, model: { by: "key", ours: false }, effort: { by: "profile", profile: "quiet", selector: "scribe" } },
    profile: "quiet",
  });
});

test("effort: his own, the profile's, its connection's effort setting, ours, the connection's own, else the provider's", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": SCRIBE, ".agents/keeper.md": "---\nname: keeper\ndescription: Keeps the keys.\n---\nThe keeper.\n" }, global: { ...profile("quiet", { _all: 'effort: "minimal"\n' }), ".agents/scribe/config.yml": 'effort: "max"\n' } });
  const lantern = { efforts: { Lantern: "xhigh" as Effort } };
  expect(await runOf("scribe", { profile: "quiet", ...lantern })).toMatchObject({ effort: "max", from: { effort: { by: "key", ours: false } } });
  await b.drop("global", ".agents/scribe/config.yml");
  expect(await runOf("scribe", { profile: "quiet", ...lantern })).toMatchObject({ effort: "minimal", from: { effort: { by: "profile" } } });
  expect(await runOf("scribe", lantern)).toMatchObject({ effort: "xhigh", from: { effort: { by: "connection-setting" } } });
  expect(await runOf("scribe")).toMatchObject({ effort: "low", from: { effort: { by: "key", ours: true } } });
  expect(await runOf("keeper")).toMatchObject({ connection: "Harbour", effort: "medium", from: { effort: { by: "connection" } } });
  await b.put("global", ".agents/keeper/config.yml", 'connection: "Lantern"\n');
  expect(await runOf("keeper")).toMatchObject({ effort: null, from: { effort: { by: "provider" } } });
});

test("~ at a nearer level takes back a farther one's: his connection goes back to the profile, his model and effort to the connection's own", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": SCRIBE }, global: { ...profile("quiet", { _all: 'connection: "Tide"\nmodel: "tide-large"\neffort: "low"\n' }), ".agents/scribe/config.yml": 'connection: "Harbour"\nmodel: "own-model"\neffort: "max"\n' } });
  const quiet = { profile: "quiet" };
  expect(await runOf("scribe", quiet)).toMatchObject({ connection: "Harbour", model: "own-model", effort: "max" });
  // The chat takes back his own connection: the profile's holds again.
  await b.put("chat", "agents/scribe/config.yml", "connection: ~\n");
  expect(await runOf("scribe", quiet)).toMatchObject({ connection: "Tide", from: { connection: { by: "profile" } } });
  // The chat sets his model and effort to `~`: the connection's own, over the profile and ours.
  await b.put("chat", "agents/scribe/config.yml", "model: ~\neffort: ~\n");
  expect(await runOf("scribe", quiet)).toMatchObject({ connection: "Harbour", model: "harbour-model", effort: "medium", from: { model: { by: "connection" }, effort: { by: "connection" } } });
  // With no profile in force, ours holds where he sets nothing.
  await b.drop("global", ".agents/scribe/config.yml");
  await b.drop("chat", "agents/scribe/config.yml");
  expect(await runOf("scribe")).toEqual({ connection: "Lantern", model: "lantern-model", effort: "low", from: expect.objectContaining({ model: { by: "connection" } }), profile: null });
});

test("a profile name no folder holds is no profile", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": SCRIBE }, global: profile("quiet", { _all: 'effort: "minimal"\n' }) });
  expect(await runOf("scribe", { profile: "gone" })).toMatchObject({ connection: "Lantern", model: "lantern-model", effort: "low", from: { connection: { by: "key", ours: true }, model: { by: "connection" }, effort: { by: "key", ours: true } }, profile: null });
});

test("a profile's table is read from his own level's file alone: a chat's table names a profile in force that is none, and is said, whole, as set at a level it was never read from, with no place", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": SCRIBE }, chat: { "config.yml": 'profile: "chatty"\nprofiles:\n  chatty:\n    "*":\n      effort: "high"\n' } });
  const guidance = loadGuidance(b.host.files, scope);
  const host = { files: b.host.files, log: LOG };
  const settings = await readSettings(guidance, host, scope);
  expect(settings.profile).toBe("chatty");
  expect(await runOf("scribe", { profile: "chatty" })).toMatchObject({ effort: "low", from: { effort: { by: "key", ours: true } }, profile: null });
  expect(await unreadOf(guidance, host, scope)).toEqual([{ level: "chat", path: "config.yml", line: 2, key: ["profiles"], value: { chatty: { "*": { effort: "high" } } }, none: "level", levels: ["global"] }]);
});
