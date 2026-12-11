// A per-agent key of a config file, which no level's file is read for any longer (`4.01-definitions.md`,
// section 8.1): one that no record of the host holds at its level with the value the file holds now
// is reported, at its line, saying where it lives now, or why it has no place; a carried one is not.
// A mapping written as no mapping took back what the farther levels set under it, and its places
// take that back in the files. The agents, profiles, keys and values here are invented.

import { expect, test } from "bun:test";
import type { CarriedKey, JsonObject, LayerLevel } from "../../src/contract/index";
import { movesOf } from "../../src/files/moved";
import type { AgentDefinition } from "../../src/files/api";
import { leadAlone, leadOf, unreadKeys, unreadProblem } from "../../src/harness/settings/carried";
import type { LevelConfig } from "../../src/harness/settings/index";

/** A level's config file as the settings read it, from its YAML. */
function level(at: LayerLevel, path: string, text: string): LevelConfig {
  return { level: at, path, config: Bun.YAML.parse(text) as JsonObject, lines: text.split("\n") };
}

const NONE = movesOf(undefined);

/** Each unread key as a test reads it: its file and line, the key as written, and the problem's words (none where it is logged alone). */
function report(levels: LevelConfig[], carried: CarriedKey[] = [], moves = NONE, lead?: string): [string, number | undefined, string, string | null][] {
  return unreadKeys(levels, carried, moves, lead).map((one) => [one.path, one.line, one.key.join("."), unreadProblem(one, lead)?.message ?? null]);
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
    ["config.yml", 6, "agents.scribe.sampling", "`agents.scribe.sampling` is set here, where it is no longer read. Written as ~ it took back what your farther levels set there. In the agents' own files that is `sampling` in `scribe/config.yml`, set to `~` at this level."],
    ["config.yml", 7, "agents.scribe.limits", "`agents.scribe.limits` is set here, where it is no longer read. Written as ~ it took back what your farther levels set there. In the agents' own files that is `limits` in `scribe/config.yml`, set to `~` at this level."],
    ["config.yml", 10, "standing.character:mara.profile", "`standing.character:mara.profile` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `session.character:mara.profile` in `_all/config.yml`, at this level."],
  ]);
});

test("a key under a name that moved is said as he wrote it, in the file of the name the agent has now; a whole agent's entry and its jobs written as no mapping are said by what takes them back; a key that never was a setting, and a profile's row written as no mapping, are said with why they have no place; a shipped file's key is logged and is no problem", () => {
  const moves = movesOf({ definitions: { "author-assistant": "co-writer" } });
  const chat = level("chat", "config.yml", 'agents:\n  author-assistant:\n    effort: "low"\n  scribe: ~\n  keeper:\n    jobs: ~\n    wick: 3\n');
  const global = level("global", "@global/config.yml", 'profiles:\n  quiet:\n    author-assistant:\n      effort: "high"\n    hushed: "all"\n');
  const shipped = level("shipped", "@shipped/config.yml", "agents:\n  gm-assistant:\n    jobs:\n      atOnce: 1\n");
  expect(report([shipped, global, chat], [], moves)).toEqual([
    ["@shipped/config.yml", 4, "agents.gm-assistant.jobs.atOnce", null],
    ["@global/config.yml", 4, "profiles.quiet.author-assistant.effort", "`profiles.quiet.author-assistant.effort` is set here, where it is no longer read. A profile is a folder now, under `.profiles/` at your own level: this is `effort` in its `co-writer/config.yml`."],
    ["@global/config.yml", 5, "profiles.quiet.hushed", '`profiles.quiet.hushed` is set here, where it is no longer read. Written as "all" it names no one setting, so it has no place in the agents\' own files or in a profile\'s folder.'],
    ["config.yml", 3, "agents.author-assistant.effort", "`agents.author-assistant.effort` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `effort` in `co-writer/config.yml`, at this level."],
    [
      "config.yml",
      4,
      "agents.scribe",
      "`agents.scribe` is set here, where it is no longer read. Written as ~ it took back what your farther levels set there. In the agents' own files that is `connection`, `cacheRetention`, `deferred`, `as.job.profile`, `jobs.atOnce`, `limits` and `sampling` in `scribe/config.yml`; `skills` in `scribe/skills.yml`, each set to `~` at this level.",
    ],
    ["config.yml", 6, "agents.keeper.jobs", "`agents.keeper.jobs` is set here, where it is no longer read. Written as ~ it took back what your farther levels set there. In the agents' own files that is `as.job.profile` and `jobs.atOnce` in `keeper/config.yml`, each set to `~` at this level."],
    ["config.yml", 7, "agents.keeper.wick", "`agents.keeper.wick` is set here, where it is no longer read, and it never was a setting."],
  ]);
  // What a host's carry writes: each place, `~`.
  const [, , , , scribe] = unreadKeys([shipped, global, chat], [], moves, undefined);
  expect(scribe).toEqual({
    level: "chat",
    path: "config.yml",
    line: 4,
    key: ["agents", "scribe"],
    value: null,
    places: [
      { file: "scribe/config.yml", key: "connection", value: null },
      { file: "scribe/config.yml", key: "cacheRetention", value: null },
      { file: "scribe/config.yml", key: "deferred", value: null },
      { file: "scribe/skills.yml", key: "skills", value: null },
      { file: "scribe/config.yml", key: "as.job.profile", value: null },
      { file: "scribe/config.yml", key: "jobs.atOnce", value: null },
      { file: "scribe/config.yml", key: "limits", value: null },
      { file: "scribe/config.yml", key: "sampling", value: null },
    ],
  });
});

test("a whole agent's entry written as no mapping says its model and effort have no such form only where a farther level set a model or an effort for that agent, under the name he wrote there; a farther whole agent written as ~ set neither", () => {
  const moves = movesOf({ definitions: { "author-assistant": "co-writer" } });
  const chat = level("chat", "config.yml", "agents:\n  co-writer: ~\n  scribe: ~\n");
  const global = level("global", "@global/config.yml", 'agents:\n  author-assistant:\n    effort: "high"\n  scribe: ~\n');
  const said = report([global, chat], [], moves).filter(([file]) => file === "config.yml");
  expect(said.map(([, , key, words]) => [key, words?.endsWith(" Its model and its effort have no such form, since ~ means something else for each: what a farther level set for them stands until you set them here.")])).toEqual([
    ["agents.co-writer", true],
    ["agents.scribe", false],
  ]);
  expect(unreadKeys([global, chat], [], moves, undefined).filter((one) => one.level === "chat").map((one) => one.none)).toEqual(["agent", undefined]);
});

test("agents and standing written as no mapping took back every key the farther levels set under them, each by its own place, listed as taken back; a session written as no mapping, by its profile; a mapping of one file written as no mapping, by that mapping", () => {
  const global = level("global", "@global/config.yml", 'agents:\n  scribe:\n    limits: 5\n    model: "own-model"\nstanding:\n  "character:mara":\n    profile: "night"\n');
  const chat = level("chat", "config.yml", "agents: ~\nstanding: ~\n");
  const chatSession = level("chat", "config.yml", 'standing:\n  "character:mara": ~\n');
  expect(report([global, chat])).toEqual([
    ["@global/config.yml", 3, "agents.scribe.limits", "`agents.scribe.limits` is set here, where it is no longer read. Written as 5 it took back what your farther levels set there. In the agents' own files that is `limits` in `scribe/config.yml`, set to `~` at this level."],
    ["@global/config.yml", 4, "agents.scribe.model", "`agents.scribe.model` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `model` in `scribe/config.yml`, at this level."],
    ["@global/config.yml", 7, "standing.character:mara.profile", "`standing.character:mara.profile` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `session.character:mara.profile` in `_all/config.yml`, at this level."],
    [
      "config.yml",
      1,
      "agents",
      "`agents` is set here, where it is no longer read. Written as ~ it took back everything your farther levels set under it. In the agents' own files that is `limits` in `scribe/config.yml`, set to `~` at this level. An agent's model and its effort have no such form, since ~ means something else for each: what a farther level set for them stands until you set them here.",
    ],
    ["config.yml", 2, "standing", "`standing` is set here, where it is no longer read. Written as ~ it took back everything your farther levels set under it. In the agents' own files that is `session.character:mara.profile` in `_all/config.yml`, set to `~` at this level."],
  ]);
  expect(unreadKeys([global, chat], [], NONE, undefined).filter((one) => one.level === "chat").map((one) => [one.key.join("."), one.places, one.none])).toEqual([
    ["agents", [{ file: "scribe/config.yml", key: "limits", value: null }], "agent"],
    ["standing", [{ file: "_all/config.yml", key: "session.character:mara.profile", value: null }], undefined],
  ]);
  expect(report([global, chatSession]).at(-1)).toEqual(["config.yml", 2, "standing.character:mara", "`standing.character:mara` is set here, where it is no longer read. Written as ~ it took back what your farther levels set there. In the agents' own files that is `session.character:mara.profile` in `_all/config.yml`, set to `~` at this level."]);
});

test("agents written as no mapping says the model line only where a farther level set a model or an effort: over a farther whole agent written as ~ it lists its places alone; over a model alone it has no place; over nothing it has nothing to carry", () => {
  const chat = level("chat", "config.yml", "agents: ~\n");
  const wholeAgent = level("global", "@global/config.yml", "agents:\n  scribe: ~\n");
  const modelOnly = level("global", "@global/config.yml", 'agents:\n  scribe:\n    model: "own-model"\n');
  expect(report([wholeAgent, chat]).at(-1)?.[3]).toBe(
    "`agents` is set here, where it is no longer read. Written as ~ it took back everything your farther levels set under it. In the agents' own files that is `connection`, `cacheRetention`, `deferred`, `as.job.profile`, `jobs.atOnce`, `limits` and `sampling` in `scribe/config.yml`; `skills` in `scribe/skills.yml`, each set to `~` at this level.",
  );
  expect(report([modelOnly, chat]).at(-1)?.[3]).toBe(
    "`agents` is set here, where it is no longer read. Written as ~ it took back everything your farther levels set under it. An agent's model and its effort have no such form, since ~ means something else for each: what a farther level set for them stands until you set them here.",
  );
  expect(report([chat])).toEqual([["config.yml", 1, "agents", "`agents` is set here, where it is no longer read. Written as ~ it took back everything your farther levels set under it, and they set nothing there: there is nothing to carry."]]);
});

test("a key at a level its setting was never read from has no place, and says the levels it was read from; a profile for the session of a lead that is no standing agent, which nothing ran on, has none either; where the lead stands, its pieces ran on it, and it has its place", async () => {
  // A profile's table is read from his own level's file alone: a chat's moves nothing, and is said so whole.
  const chat = level("chat", "config.yml", 'profile: "chatty"\nprofiles:\n  chatty:\n    "*":\n      effort: "high"\n');
  const character = level("character", "@character/config.yml", 'standing:\n  gm:\n    profile: "night"\n');
  expect(report([character, chat])).toEqual([
    ["@character/config.yml", 1, "standing", "`standing` is set here, at a level where it was never read: it was read from your own level's file and a chat's alone."],
    ["config.yml", 2, "profiles", "`profiles` is set here, at a level where it was never read: it was read from your own level's file alone."],
  ]);
  expect(unreadKeys([chat], [], NONE, undefined)).toEqual([{ level: "chat", path: "config.yml", line: 2, key: ["profiles"], value: { chatty: { "*": { effort: "high" } } }, none: "level", levels: ["global"] }]);
  // The lead, named by a name that moved, is the new one.
  const moves = movesOf({ definitions: { writer: "author" } });
  const global = level("global", "@global/config.yml", 'turn:\n  lead: "writer"\nstanding:\n  author:\n    profile: "night"\n  gm: ~\n');
  expect(leadOf([global], moves)).toBe("author");
  const lead = await leadAlone({ definition: async () => undefined }, [global], moves);
  expect(lead).toBe("author");
  expect(report([global], [], moves, lead)).toEqual([
    ["@global/config.yml", 4, "standing.author", "`standing.author` is set here, where it was never read: the lead of a turn ran on no session's profile, and `author` is no standing agent, so nothing else ran in that session."],
    ["@global/config.yml", 6, "standing.gm", "`standing.gm` is set here, where it is no longer read. Written as ~ it took back what your farther levels set there. In the agents' own files that is `session.gm.profile` in `_all/config.yml`, set to `~` at this level."],
  ]);
  // A lead that stands: the pieces of its own session ran on its session's profile, whoever led.
  const stands = await leadAlone({ definition: async () => ({ standing: true }) as unknown as AgentDefinition }, [global], moves);
  expect(stands).toBeUndefined();
  expect(unreadKeys([global], [], moves, stands)[0]).toMatchObject({ key: ["standing", "author", "profile"], places: [{ file: "_all/config.yml", key: "session.author.profile", value: "night" }] });
});

test("a value its setting does not take is carried nowhere, by the check the settings were read with: a whole value, and of skills, read entry by entry, each entry it does not take, the rest carried; a key read from more than one level says it no longer hides a farther level's, a profile's row does not, and the same key refused at two levels says so at each", () => {
  const chat = level("chat", "config.yml", 'agents:\n  scribe:\n    effort: "loud"\n    skills: "off"\n  keeper:\n    skills:\n      tides: "sometimes"\n      knots: "always"\n');
  const global = level("global", "@global/config.yml", 'profiles:\n  quiet:\n    "*":\n      effort: "loud"\n');
  expect(report([global, chat])).toEqual([
    ["@global/config.yml", 4, "profiles.quiet.*.effort", '`profiles.quiet.*.effort` is set here, where it is no longer read. "loud" is not a value it takes, so it is carried nowhere.'],
    ["config.yml", 3, "agents.scribe.effort", '`agents.scribe.effort` is set here, where it is no longer read. "loud" is not a value it takes, so it is carried nowhere. It no longer hides what a farther level sets for it.'],
    ["config.yml", 4, "agents.scribe.skills", '`agents.scribe.skills` is set here, where it is no longer read. "off" is not a value it takes, so it is carried nowhere. It no longer hides what a farther level sets for it.'],
    ["config.yml", 6, "agents.keeper.skills", "`agents.keeper.skills` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is `skills` in `keeper/skills.yml`, at this level."],
    ["config.yml", 7, "agents.keeper.skills.tides", '`agents.keeper.skills.tides` is set here, where it is no longer read. "sometimes" is not a value it takes, so it is carried nowhere. It no longer hides what a farther level sets for it.'],
  ]);
  // The entries it takes are carried; each it does not is its own key.
  expect(unreadKeys([chat], [], NONE, undefined).filter((one) => one.key[1] === "keeper").map((one) => [one.key.join("."), one.value, one.places, one.none])).toEqual([
    ["agents.keeper.skills", { knots: "always" }, [{ file: "keeper/skills.yml", key: "skills", value: { knots: "always" } }], undefined],
    ["agents.keeper.skills.tides", "sometimes", undefined, "refused"],
  ]);
  // The same key refused at two levels: each is said so, and neither is carried.
  const both = level("global", "@global/config.yml", 'agents:\n  scribe:\n    effort: "loud"\n');
  const nearer = level("chat", "config.yml", 'agents:\n  scribe:\n    effort: "loud"\n');
  expect(report([both, nearer]).map(([file, , , words]) => [file, words])).toEqual([
    ["@global/config.yml", '`agents.scribe.effort` is set here, where it is no longer read. "loud" is not a value it takes, so it is carried nowhere. It no longer hides what a farther level sets for it.'],
    ["config.yml", '`agents.scribe.effort` is set here, where it is no longer read. "loud" is not a value it takes, so it is carried nowhere. It no longer hides what a farther level sets for it.'],
  ]);
});

test("whether an agent hears words at work, and its sizes, were read from no level's config file, the agents' own files alone: each has no place and says so, and a sizes mapping written as no mapping likewise", () => {
  const chat = level("chat", "config.yml", "agents:\n  scribe:\n    hearsAtWork: true\n    sizes:\n      tellTokens: 5000\n  keeper:\n    sizes: ~\n");
  const never = (key: string) => `\`${key}\` is set here, at a level where it was never read: it was read from the agents' own files alone.`;
  expect(report([chat]).map(([, line, key, words]) => [line, key, words])).toEqual([
    [3, "agents.scribe.hearsAtWork", never("agents.scribe.hearsAtWork")],
    [5, "agents.scribe.sizes.tellTokens", never("agents.scribe.sizes.tellTokens")],
    [7, "agents.keeper.sizes", never("agents.keeper.sizes")],
  ]);
  expect(unreadKeys([chat], [], NONE, undefined).map((one) => [one.key.join("."), one.places, one.none, one.levels])).toEqual([
    ["agents.scribe.hearsAtWork", undefined, "level", undefined],
    ["agents.scribe.sizes.tellTokens", undefined, "level", undefined],
    ["agents.keeper.sizes", undefined, "level", undefined],
  ]);
});
