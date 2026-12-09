// What an agent runs on (Q5), field by field: its own setting over the profile in force, over its
// connection's effort setting (effort only), over its definition's header, over the user's default
// connection and the connection's own; a profile's rows nearest first (the definition's, its
// lane's, its tier's, `*`). The config files are a host's, held in memory; every name is invented.

import { expect, test } from "bun:test";
import type { ConnectionList, ConnectionView, FilesPort, JsonObject, Layer, Scope } from "../../src/contract";
import { loadGuidance } from "../../src/files";
import { definitionRun } from "../../src/harness/means";
import { parseDefinition } from "../../src/files/definitions";
import { GROUPS, readSettingsOf, type RunOf, type Settings } from "../../src/harness/settings";

const SCOPE: Scope = { user: "user-wren", chat: "chat-harbour", session: "s1" };
const GLOBAL_FILE = "@global/config.yml";
const CHAT_FILE = "config.yml";
const LAYERS: Layer[] = [
  { level: "shipped", mount: "@shipped/", folders: {} },
  { level: "global", mount: "@global/", folders: {}, config: "config.yml" },
  { level: "chat", mount: "", folders: {}, config: "config.yml" },
];

/** The settings a global and a chat config file set, as JSON, which is YAML; with each key the reader passed over. */
async function settingsOf(configs: { global?: JsonObject; chat?: JsonObject }): Promise<{ settings: Settings; passed: unknown[] }> {
  const texts: Record<string, string> = {};
  if (configs.global !== undefined) texts[GLOBAL_FILE] = JSON.stringify(configs.global);
  if (configs.chat !== undefined) texts[CHAT_FILE] = JSON.stringify(configs.chat);
  const elsewhere = (): never => {
    throw new Error("Reading settings asks for the layers and the config files alone.");
  };
  const files: FilesPort = {
    layers: async () => LAYERS,
    read: async (_scope, path) => {
      const text = texts[path];
      if (text === undefined) return { status: "missing", path };
      return { status: "read", path, level: path === CHAT_FILE ? "chat" : "global", kind: "yours", text, start: 1, end: 1, lines: 1, bytes: text.length, hash: "", modified: 0 };
    },
    readBytes: elsewhere,
    places: elsewhere,
    find: elsewhere,
    write: elsewhere,
  };
  const passed: unknown[] = [];
  const quiet = (): void => {};
  const settings = await readSettingsOf(GROUPS, loadGuidance(files, SCOPE), files, SCOPE, { debug: quiet, info: quiet, error: quiet, warn: (_message, fields) => passed.push(fields?.setting) });
  return { settings, passed };
}

function connection(id: string, name: string, model: string, effort?: ConnectionView["effort"]): ConnectionView {
  return { id, name, provider: "deepseek", auth: "key", model, ...(effort !== undefined ? { effort } : {}), default: false, key: { set: true, waiting: false } };
}

/** Two connections, Harbour the default: Harbour has its own effort, Lantern none. */
const LIST: ConnectionList = { default: "c-harbour", providers: [], connections: [connection("c-harbour", "Harbour", "harbour-model", "medium"), connection("c-lantern", "Lantern", "lantern-model"), connection("c-tide", "Tide", "tide-model")] };

/** What each of the three is and where it comes from, as the Agents page shows it. */
async function runOf(configs: { global?: JsonObject; chat?: JsonObject }, definition: RunOf): Promise<unknown> {
  const run = definitionRun(LIST, (await settingsOf(configs)).settings, definition);
  return { connection: run.connection?.name ?? null, model: run.model, effort: run.effort, from: run.from, profile: run.profile };
}

const SCRIBE: RunOf = { name: "scribe", model: "Lantern", effort: "low" };

test("an agent's own setting stands over the profile, the profile over its header, the header over the user's default; `default` names the default", async () => {
  const profile = { profile: "quiet", profiles: { quiet: { "*": { connection: "Tide" } } } };
  expect(await runOf({ global: { ...profile, agents: { scribe: { connection: "c-harbour" } } } }, SCRIBE)).toMatchObject({ connection: "Harbour", from: { connection: { by: "setting" } } });
  expect(await runOf({ global: profile }, SCRIBE)).toMatchObject({ connection: "Tide", from: { connection: { by: "profile", profile: "quiet", selector: "*" } } });
  expect(await runOf({}, SCRIBE)).toMatchObject({ connection: "Lantern", from: { connection: { by: "definition" } }, profile: null });
  expect(await runOf({}, { name: "scribe" })).toMatchObject({ connection: "Harbour", from: { connection: { by: "default" } } });
  expect(await runOf({ global: { agents: { scribe: { connection: "default" } } } }, SCRIBE)).toMatchObject({ connection: "Harbour", from: { connection: { by: "setting" } } });
});

test("a profile's rows hold nearest first: the definition's, its lane's, its tier's, then *; a definition with no lane or tier is selected by none of those rows", async () => {
  const rows = { scribe: { effort: "max" }, "lane:watch": { effort: "high", model: "lane-model" }, "tier:deck": { effort: "low", model: "tier-model", connection: "Tide" }, "*": { effort: "minimal", model: "every-model", connection: "Harbour" } };
  const global = { profile: "watchful", profiles: { watchful: rows } };
  const placed = { name: "keeper", lane: "watch", tier: "deck" };
  expect(await runOf({ global }, { ...placed, name: "scribe" })).toMatchObject({ effort: "max", model: "lane-model", connection: "Tide", from: { effort: { selector: "scribe" }, model: { selector: "lane:watch" }, connection: { selector: "tier:deck" } } });
  expect(await runOf({ global }, placed)).toMatchObject({ effort: "high", from: { effort: { selector: "lane:watch" } } });
  expect(await runOf({ global }, { name: "keeper", tier: "deck" })).toMatchObject({ effort: "low", model: "tier-model", from: { effort: { selector: "tier:deck" } } });
  // A definition whose header names no lane or tier: only its own row and * select it.
  expect(await runOf({ global }, { name: "keeper" })).toMatchObject({ effort: "minimal", model: "every-model", connection: "Harbour", from: { effort: { selector: "*" }, model: { selector: "*" }, connection: { selector: "*" } } });
});

test("a definition's header names its tier and lane, which the profile's rows select it by; one that is not a name is a problem and selects nothing", async () => {
  const rows = { "lane:watch": { effort: "high" }, "tier:deck": { model: "tier-model" }, "*": { effort: "minimal", model: "every-model" } };
  const global = { profile: "watchful", profiles: { watchful: rows } };
  const read = (header: string) => parseDefinition({ status: "read", path: "@global/.agents/keeper.md", level: "global", kind: "yours", text: `---\ndescription: Keeps the log.\n${header}---\nThe keeper.\n`, start: 1, end: 1, lines: 1, bytes: 0, hash: "", modified: 0 }, "keeper", [], new Set());
  const placed = read("tier: deck\nlane: watch\n");
  expect(placed.problems).toEqual([]);
  expect(placed.definition).toMatchObject({ tier: "deck", lane: "watch" });
  expect(await runOf({ global }, placed.definition!)).toMatchObject({ effort: "high", model: "tier-model", from: { effort: { selector: "lane:watch" }, model: { selector: "tier:deck" } } });
  const wrong = read("tier: Deck Hand\nlane: [watch]\n");
  expect(wrong.problems.map((p) => p.line)).toEqual([3, 4]);
  expect(wrong.definition?.tier).toBeUndefined();
  expect(await runOf({ global }, wrong.definition!)).toMatchObject({ effort: "minimal", model: "every-model" });
});

test("each field is resolved on its own: a nearer row or level that leaves a field open hands it to the next", async () => {
  const global = { profile: "quiet", profiles: { quiet: { scribe: { effort: "high" }, "*": { connection: "Tide", model: "tide-large", effort: "low" } } }, agents: { scribe: { model: "own-model" } } };
  expect(await runOf({ global }, SCRIBE)).toEqual({
    connection: "Tide",
    model: "own-model",
    effort: "high",
    from: { connection: { by: "profile", profile: "quiet", selector: "*" }, model: { by: "setting" }, effort: { by: "profile", profile: "quiet", selector: "scribe" } },
    profile: "quiet",
  });
});

test("effort: its own setting, the profile's, its connection's effort setting, its header's, the connection's own, else the provider's", async () => {
  const connectionSetting = { connections: { Lantern: { effort: "xhigh" } } };
  const profile = { profile: "quiet", profiles: { quiet: { "*": { effort: "minimal" } } } };
  expect(await runOf({ global: { ...profile, ...connectionSetting, agents: { scribe: { effort: "max" } } } }, SCRIBE)).toMatchObject({ effort: "max", from: { effort: { by: "setting" } } });
  expect(await runOf({ global: { ...profile, ...connectionSetting } }, SCRIBE)).toMatchObject({ effort: "minimal", from: { effort: { by: "profile" } } });
  expect(await runOf({ global: connectionSetting }, SCRIBE)).toMatchObject({ effort: "xhigh", from: { effort: { by: "connection-setting" } } });
  expect(await runOf({}, SCRIBE)).toMatchObject({ effort: "low", from: { effort: { by: "definition" } } });
  expect(await runOf({}, { name: "scribe" })).toMatchObject({ connection: "Harbour", effort: "medium", from: { effort: { by: "connection" } } });
  expect(await runOf({}, { name: "scribe", model: "Lantern" })).toMatchObject({ effort: null, from: { effort: { by: "provider" } } });
});

test("~ at a nearer level lifts a farther one's: an agent's connection goes back to the profile, its model and effort to its connection's, and a chat's profile to none", async () => {
  const global = { profile: "quiet", profiles: { quiet: { "*": { connection: "Tide", model: "tide-large", effort: "low" } } }, agents: { scribe: { connection: "Harbour", model: "own-model", effort: "max" } } };
  expect(await runOf({ global }, SCRIBE)).toMatchObject({ connection: "Harbour", model: "own-model", effort: "max" });
  // The chat lifts the agent's own connection: the profile's holds again.
  expect(await runOf({ global, chat: { agents: { scribe: { connection: null } } } }, SCRIBE)).toMatchObject({ connection: "Tide", from: { connection: { by: "profile" } } });
  // The chat lifts its model and effort: the connection's own, over the profile and the header.
  expect(await runOf({ global, chat: { agents: { scribe: { model: null, effort: null } } } }, SCRIBE)).toMatchObject({ connection: "Harbour", model: "harbour-model", effort: "medium", from: { model: { by: "connection" }, effort: { by: "connection" } } });
  // The chat lifts the profile: none is in force there, and the header holds where the agent sets nothing.
  expect(await runOf({ global, chat: { profile: null } }, { name: "keeper", model: "Lantern", effort: "high" })).toEqual({ connection: "Lantern", model: "lantern-model", effort: "high", from: { connection: { by: "definition" }, model: { by: "connection" }, effort: { by: "definition" } }, profile: null });
  // A chat names a profile of its own, over the global one.
  expect(await runOf({ global: { ...global, profiles: { ...global.profiles, loud: { "*": { effort: "xhigh" } } } }, chat: { profile: "loud" } }, { name: "keeper" })).toMatchObject({ effort: "xhigh", profile: "loud" });
});

test("a profile name nothing holds is no profile; a profile's table is read from the global file alone, and a row's value it does not take is passed over", async () => {
  expect(await runOf({ global: { profile: "gone", profiles: { quiet: { "*": { effort: "minimal" } } } } }, SCRIBE)).toEqual({ connection: "Lantern", model: "lantern-model", effort: "low", from: { connection: { by: "definition" }, model: { by: "connection" }, effort: { by: "definition" } }, profile: null });
  const { settings, passed } = await settingsOf({ global: { profiles: { quiet: { "lane:watch": { effort: "loud", model: "lane-model" } } } }, chat: { profiles: { chatty: { "*": { effort: "high" } } } } });
  expect(settings.profiles).toEqual({ quiet: { "lane:watch": { model: "lane-model" } } });
  expect(passed.sort()).toEqual(["profiles.chatty.*.effort", "profiles.quiet.lane:watch.effort"]);
});
