// A per-agent key of a config file, which no level's file is read for any longer (`4.01-definitions.md`,
// section 8.1): one that no record of the host holds at its level with the value the file holds now
// is reported, at its line, saying where it lives now; a carried one is not. The agents, profiles,
// keys and values here are invented.

import { expect, test } from "bun:test";
import type { CarriedKey, JsonObject, LayerLevel } from "../../src/contract/index";
import { movesOf } from "../../src/files/moved";
import { unreadKeys, unreadProblem } from "../../src/harness/settings/carried";
import type { LevelConfig } from "../../src/harness/settings/index";

/** A level's config file as the settings read it, from its YAML. */
function level(at: LayerLevel, path: string, text: string): LevelConfig {
  return { level: at, path, config: Bun.YAML.parse(text) as JsonObject, lines: text.split("\n") };
}

const NONE = movesOf(undefined);

/** Each unread key as a test reads it: its file and line, the key as written, and the problem's words (none where it is logged alone). */
function report(levels: LevelConfig[], carried: CarriedKey[] = [], moves = NONE): [string, number | undefined, string, string | null][] {
  return unreadKeys(levels, carried, moves).map((one) => [one.file, one.line, one.key.join("."), unreadProblem(one)?.message ?? null]);
}

test("a key no record holds is reported at its line, saying where it lives now; one held with its value is not, one held with another value is", () => {
  const global = level("global", "@global/config.yml", 'agents:\n  scribe:\n    effort: "high"\n    limits:\n      calls: 3\n      seconds: 90\n    skills:\n      tides: always\n      "*": off\n');
  const carried: CarriedKey[] = [
    { level: "global", key: ["agents", "scribe", "effort"], value: "low" },
    // A record of a mapping holds each key under it with its value; a mapping is held where each of its keys is.
    { level: "global", key: ["agents", "scribe", "limits"], value: { calls: 3, seconds: 90 } },
    { level: "global", key: ["agents", "scribe", "skills", "tides"], value: "always" },
    { level: "global", key: ["agents", "scribe", "skills", "*"], value: "off" },
    // A record of another level holds nothing here.
    { level: "chat", key: ["agents", "scribe", "effort"], value: "high" },
  ];
  expect(report([global], carried)).toEqual([["@global/config.yml", 3, "agents.scribe.effort", "`agents.scribe.effort` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `effort` in `scribe/config.yml`, at this level."]]);
  expect(report([global]).map(([, line, key]) => [line, key])).toEqual([
    [3, "agents.scribe.effort"],
    [5, "agents.scribe.limits.calls"],
    [6, "agents.scribe.limits.seconds"],
    [7, "agents.scribe.skills"],
  ]);
  expect(report([global])[3]?.[3]).toBe("`agents.scribe.skills` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `skills` in `scribe/skills.yml`, at this level.");
});

test("each key says the place it lives now: a job's profile in as.job, a session's profile in _all's session section, a profile's row in its folder; a whole mapping of one place there whole", () => {
  const chat = level("chat", "config.yml", 'agents:\n  scribe:\n    jobs:\n      profile: "night"\n      atOnce: 2\n    sampling: ~\n    limits: ~\nstanding:\n  "character:mara":\n    profile: "night"\n');
  const global = level("global", "@global/config.yml", 'profiles:\n  "Quiet nights":\n    "*":\n      effort: "low"\n    "lane:watch":\n      model: "lane-model"\n    "tier:deck":\n      connection: "Lantern"\n    scribe:\n      effort: ~\n');
  expect(report([global, chat]).map(([file, line, key, words]) => [file, line, key, words])).toEqual([
    ["@global/config.yml", 4, "profiles.Quiet nights.*.effort", "`profiles.Quiet nights.*.effort` is set here, where it is no longer read. A profile is a folder now, under `.profiles/` at your own level: this is `effort` in its `_all/config.yml`."],
    ["@global/config.yml", 6, "profiles.Quiet nights.lane:watch.model", "`profiles.Quiet nights.lane:watch.model` is set here, where it is no longer read. A profile is a folder now, under `.profiles/` at your own level: this is `model` in its `_lane.watch/config.yml`."],
    ["@global/config.yml", 8, "profiles.Quiet nights.tier:deck.connection", "`profiles.Quiet nights.tier:deck.connection` is set here, where it is no longer read. A profile is a folder now, under `.profiles/` at your own level: this is `connection` in its `_tier.deck/config.yml`."],
    ["@global/config.yml", 10, "profiles.Quiet nights.scribe.effort", "`profiles.Quiet nights.scribe.effort` is set here, where it is no longer read. A profile is a folder now, under `.profiles/` at your own level: this is `effort` in its `scribe/config.yml`."],
    ["config.yml", 4, "agents.scribe.jobs.profile", "`agents.scribe.jobs.profile` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `as.job.profile` in `scribe/config.yml`, at this level."],
    ["config.yml", 5, "agents.scribe.jobs.atOnce", "`agents.scribe.jobs.atOnce` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `jobs.atOnce` in `scribe/config.yml`, at this level."],
    ["config.yml", 6, "agents.scribe.sampling", "`agents.scribe.sampling` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `sampling` in `scribe/config.yml`, at this level."],
    ["config.yml", 7, "agents.scribe.limits", "`agents.scribe.limits` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `limits` in `scribe/config.yml`, at this level."],
    ["config.yml", 10, "standing.character:mara.profile", "`standing.character:mara.profile` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `session.character:mara.profile` in `_all/config.yml`, at this level."],
  ]);
});

test("a key under a name that moved is said as he wrote it, in the file of the name the agent has now; a whole entry written as no mapping, and a key that never was a setting, are said with why they have no place; a shipped file's key is logged and is no problem", () => {
  const moves = movesOf({ definitions: { "author-assistant": "co-writer" } });
  const chat = level("chat", "config.yml", 'agents:\n  author-assistant:\n    effort: "low"\n  scribe: ~\n  keeper:\n    jobs: ~\n    wick: 3\nprofiles:\n  quiet:\n    author-assistant:\n      effort: "high"\n    hushed: "all"\n');
  const shipped = level("shipped", "@shipped/config.yml", "agents:\n  gm-assistant:\n    jobs:\n      atOnce: 1\n");
  expect(report([shipped, chat], [], moves)).toEqual([
    ["@shipped/config.yml", 4, "agents.gm-assistant.jobs.atOnce", null],
    ["config.yml", 3, "agents.author-assistant.effort", "`agents.author-assistant.effort` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `effort` in `co-writer/config.yml`, at this level."],
    ["config.yml", 4, "agents.scribe", "`agents.scribe` is set here, where it is no longer read. Written as ~ it names no one setting, so it has no place in the agents' own files or in a profile's folder."],
    ["config.yml", 6, "agents.keeper.jobs", "`agents.keeper.jobs` is set here, where it is no longer read. Written as ~ it names no one setting, so it has no place in the agents' own files or in a profile's folder."],
    ["config.yml", 7, "agents.keeper.wick", "`agents.keeper.wick` is set here, where it is no longer read, and it never was a setting."],
    ["config.yml", 11, "profiles.quiet.author-assistant.effort", "`profiles.quiet.author-assistant.effort` is set here, where it is no longer read. A profile is a folder now, under `.profiles/` at your own level: this is `effort` in its `co-writer/config.yml`."],
    ["config.yml", 12, "profiles.quiet.hushed", '`profiles.quiet.hushed` is set here, where it is no longer read. Written as "all" it names no one setting, so it has no place in the agents\' own files or in a profile\'s folder.'],
  ]);
});

test("agents itself, a profile, a profile's row and a session written as no mapping are each a whole entry that names no one setting; a whole limits written as no mapping is one too, where its ~ alone is taken back in its place", () => {
  const chat = level("chat", "config.yml", 'agents: ~\nprofiles:\n  quiet: ~\n  night:\n    scribe: "loud"\nstanding:\n  gm: ~\n');
  const global = level("global", "@global/config.yml", "agents:\n  scribe:\n    limits: 5\n");
  expect(report([global, chat]).map(([file, line, key, words]) => [file, line, key, words])).toEqual([
    ["@global/config.yml", 3, "agents.scribe.limits", "`agents.scribe.limits` is set here, where it is no longer read. Written as 5 it names no one setting, so it has no place in the agents' own files or in a profile's folder."],
    ["config.yml", 1, "agents", "`agents` is set here, where it is no longer read. Written as ~ it names no one setting, so it has no place in the agents' own files or in a profile's folder."],
    ["config.yml", 3, "profiles.quiet", "`profiles.quiet` is set here, where it is no longer read. Written as ~ it names no one setting, so it has no place in the agents' own files or in a profile's folder."],
    ["config.yml", 5, "profiles.night.scribe", '`profiles.night.scribe` is set here, where it is no longer read. Written as "loud" it names no one setting, so it has no place in the agents\' own files or in a profile\'s folder.'],
    ["config.yml", 7, "standing.gm", "`standing.gm` is set here, where it is no longer read. Written as ~ it names no one setting, so it has no place in the agents' own files or in a profile's folder."],
  ]);
});

test("whether an agent hears words at work lives in its agent.yml, and its sizes in its context.yml, a whole sizes mapping there whole", () => {
  const chat = level("chat", "config.yml", "agents:\n  scribe:\n    hearsAtWork: true\n    sizes:\n      tellTokens: 5000\n  keeper:\n    sizes: ~\n");
  expect(report([chat]).map(([, line, key, words]) => [line, key, words])).toEqual([
    [3, "agents.scribe.hearsAtWork", "`agents.scribe.hearsAtWork` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `hearsAtWork` in `scribe/agent.yml`, at this level."],
    [5, "agents.scribe.sizes.tellTokens", "`agents.scribe.sizes.tellTokens` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `sizes.tellTokens` in `scribe/context.yml`, at this level."],
    [7, "agents.keeper.sizes", "`agents.keeper.sizes` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `sizes` in `keeper/context.yml`, at this level."],
  ]);
});
