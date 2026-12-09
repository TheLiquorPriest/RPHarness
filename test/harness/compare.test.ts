// The comparison (`4.01-definitions.md`, section 8.1), run over made-up configurations: for each, the
// config files as a user kept them, and the files a carry makes of them by the harness's own list of
// where each key lives now (`DefinitionsApi.unread`: each place, written as it says, and nothing
// else), side by side as an install leaves them; and what the agent runs on by the order of today and
// by the one order agree, one configuration for every source and every meaning of `~`. Three do not,
// and each is named exactly: an agent's whole entry set to `~` over a farther level's model and
// effort, which no key of a file can take back; a session's profile that a run of the lead given a
// session would read, which today it never does; and a value its setting does not take, over a
// farther level's, which hid that one today and, carried nowhere, leaves it in force. The agents,
// profiles, connections and values here are invented.

import { afterEach, expect, test } from "bun:test";
import type { ConnectionList, ConnectionView, FilesPort, JsonObject, JsonValue, LayerLevel, Moved, RunAs } from "../../src/contract/index";
import { loadGuidance } from "../../src/files/index";
import { comparing, runsToCompare } from "../../src/harness/compare";
import { unreadOf } from "../../src/harness/settings/carried";
import { settingLevels } from "../../src/harness/settings/index";
import type { Bench, Files } from "../files/support";
import { bench, scope } from "../files/support";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

function connection(id: string, name: string, model: string, effort?: ConnectionView["effort"]): ConnectionView {
  return { id, name, provider: "deepseek", auth: "key", model, ...(effort !== undefined ? { effort } : {}), default: false, key: { set: true, waiting: false } };
}

/** Three connections, Harbour the default: Harbour has its own effort, the others none. */
const LIST: ConnectionList = { default: "c-harbour", providers: [], connections: [connection("c-harbour", "Harbour", "harbour-model", "medium"), connection("c-lantern", "Lantern", "lantern-model"), connection("c-tide", "Tide", "tide-model")] };

const quiet = (): void => {};
const LOG = { debug: quiet, info: quiet, warn: quiet, error: quiet };

/** Ours: the scribe as a shipped folder, the ferryman as a shipped whole file, and two skills. */
const OURS: Files["shipped"] = {
  ".agents/scribe/agent.yml": 'description: "Keeps the log of the watch."\ntier: "deck"\nlane: "watch"\n',
  ".agents/scribe/config.yml": 'connection: "Lantern"\neffort: "low"\nlimits:\n  calls: 9\n  seconds: 90\n',
  ".agents/scribe/skills.yml": 'skills:\n  tides: "always"\n  "*": "off"\n',
  ".agents/ferryman.md": "---\nname: ferryman\ndescription: Rows the ferry across.\ntier: deck\nmodel: Tide\neffort: medium\nlimits: { calls: 4 }\nskills: { ropes: always }\ntools: []\nreads: []\n---\nRow across.\n",
  ".agents/author.md": "---\nname: author\ndescription: Leads the turn.\ntools: []\nreads: []\n---\nLead the turn.\n",
  ".skills/tides/SKILL.md": "---\nname: tides\ndescription: The tides.\n---\nThe tides.\n",
  ".skills/ropes/SKILL.md": "---\nname: ropes\ndescription: The ropes.\n---\nThe ropes.\n",
  ".skills/table/SKILL.md": "---\nname: table\ndescription: The table.\n---\nThe table.\n",
};

/** A configuration as a user kept it: his global and chat config files, files of his own that no carry writes, and the names that moved. */
interface Configuration {
  global?: string;
  chat?: string;
  files?: Files;
  moved?: Moved;
}

function isMapping(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Where a level keeps the agents' folder and the profiles' in the bench. */
function folderAt(level: LayerLevel, profile: string | undefined): string {
  if (profile !== undefined) return `.profiles/${profile}/`;
  return level === "chat" ? "agents/" : ".agents/";
}

/**
 * The carry an install makes, by the harness's own list (`unreadOf`): each place of each unread key
 * written at its level, as it says, a profile's name in its `profile.yml`; nothing the list does not
 * say. His config files stay as they were.
 */
async function carry(bench: Bench, files: FilesPort): Promise<void> {
  const unread = await unreadOf(loadGuidance(files, scope), { files, log: LOG }, scope);
  const written = new Map<string, { level: LayerLevel; path: string; doc: JsonObject }>();
  const doc = (level: LayerLevel, path: string): JsonObject => {
    const id = `${level}\n${path}`;
    const held = written.get(id) ?? { level, path, doc: {} };
    written.set(id, held);
    return held.doc;
  };
  for (const one of unread) {
    for (const place of one.places ?? []) {
      const folder = folderAt(one.level, place.profile);
      if (place.profile !== undefined) doc(one.level, `${folder}profile.yml`)["name"] = place.profile;
      let at = doc(one.level, `${folder}${place.file}`);
      const parts = place.key.split(".");
      for (const part of parts.slice(0, -1)) {
        if (!isMapping(at[part])) at[part] = {};
        at = at[part] as JsonObject;
      }
      at[parts.at(-1)!] = place.value;
    }
  }
  for (const { level, path, doc: text } of written.values()) await bench.put(level, path, `${JSON.stringify(text)}\n`);
}

/** The bench over a configuration, carried as an install carries it; `more`, files of the user's that no carry writes. */
async function staged(config: Configuration, more: Files = config.files ?? {}): Promise<{ bench: Bench; files: FilesPort }> {
  const made = await bench({
    shipped: OURS,
    global: { ...(config.global !== undefined ? { "config.yml": config.global } : {}), ...more.global },
    chat: { ...(config.chat !== undefined ? { "config.yml": config.chat } : {}), ...more.chat },
  });
  b = made;
  const files = config.moved === undefined ? made.host.files : { ...made.host.files, moved: async () => config.moved! };
  await carry(made, files);
  return { bench: made, files };
}

/** Each run's differences of `agent` over a configuration. */
async function differences(config: Configuration, agent: string, runs: readonly RunAs[]): Promise<unknown[]> {
  const { bench: made, files } = await staged(config);
  const compare = await comparing(loadGuidance(files, scope), { files, log: LOG }, scope, LIST);
  const out: unknown[] = [];
  for (const run of runs) {
    const result = await compare.one(agent, run);
    if (result.differ.length > 0) out.push({ run, differ: result.differ });
  }
  await made.close();
  b = undefined;
  return out;
}

const MARA: RunAs = { session: "character:mara", ways: ["session"] };
const EVERY: RunAs[] = [{}, { ways: ["helper"] }, { ways: ["job"] }, { ways: ["fork"] }, { ways: ["talk"] }, MARA, { ...MARA, ways: ["session", "job"] }, { connection: "Tide" }, { ...MARA, connection: "Tide" }];

/** The profile `quiet` as a table: every agent's row, a tier's, a lane's, and the scribe's, whose `~` leaves its field open; and `night`. */
const QUIET_TABLE = 'profiles:\n  quiet:\n    "*": { connection: "Tide", model: "tide-large", effort: "minimal" }\n    "tier:deck": { model: "deck-model" }\n    "lane:watch": { effort: "high" }\n    scribe: { connection: ~ }\n  night:\n    "*": { connection: "Harbour", model: "night-model", effort: "xhigh" }\n';
const MARA_NIGHT = 'standing:\n  "character:mara":\n    profile: night\n';

const CASES: [string, Configuration, string, readonly RunAs[]][] = [
  ["nothing of his: ours alone", {}, "scribe", EVERY],
  ["his connection, model and effort at his own level", { global: 'agents:\n  scribe:\n    connection: "Tide"\n    model: "own-model"\n    effort: "high"\n' }, "scribe", EVERY],
  ["a chat's over his own level's", { global: 'agents:\n  scribe:\n    effort: "high"\n', chat: 'agents:\n  scribe:\n    effort: "max"\n' }, "scribe", EVERY],
  ["the connection given as default, his default connection", { global: 'agents:\n  scribe:\n    connection: "default"\n' }, "scribe", EVERY],
  ["the profile in force, every row of it, a row's ~ open to the next", { global: `profile: quiet\n${QUIET_TABLE}` }, "scribe", EVERY],
  ["the profile in force named in a chat, over the global one", { global: `profile: night\n${QUIET_TABLE}`, chat: "profile: quiet\n" }, "scribe", EVERY],
  ["a profile named that no table has is no profile", { global: `profile: nowhere\n${QUIET_TABLE}` }, "scribe", EVERY],
  ["the connection's ~ in a chat: the profile in force, else ours", { global: `profile: quiet\n${QUIET_TABLE}agents:\n  scribe:\n    connection: "Harbour"\n`, chat: "agents:\n  scribe:\n    connection: ~\n" }, "scribe", EVERY],
  ["the connection's ~ with no profile in force: ours", { global: 'agents:\n  scribe:\n    connection: "Harbour"\n', chat: "agents:\n  scribe:\n    connection: ~\n" }, "scribe", EVERY],
  ["the model's ~: the connection's own, over the profile in force", { global: `profile: quiet\n${QUIET_TABLE}agents:\n  scribe:\n    model: "own-model"\n`, chat: "agents:\n  scribe:\n    model: ~\n" }, "scribe", EVERY],
  ["the effort's ~: the connection's effort setting, its own, the provider's", { global: `profile: quiet\n${QUIET_TABLE}connections:\n  Lantern:\n    effort: "high"\nagents:\n  scribe:\n    effort: "max"\n`, chat: "agents:\n  scribe:\n    effort: ~\n" }, "scribe", EVERY],
  ["the connection's effort setting over ours", { global: 'connections:\n  c-lantern:\n    effort: "xhigh"\n' }, "scribe", EVERY],
  ["a session's profile", { global: `${QUIET_TABLE}${MARA_NIGHT}` }, "scribe", EVERY],
  ["a session's profile's ~ in a chat", { global: `${QUIET_TABLE}${MARA_NIGHT}`, chat: 'standing:\n  "character:mara":\n    profile: ~\n' }, "scribe", EVERY],
  ["a session written as ~ in a chat", { global: `${QUIET_TABLE}${MARA_NIGHT}`, chat: 'standing:\n  "character:mara": ~\n' }, "scribe", EVERY],
  ["a job's profile, after a session's, over his own keys and the profile in force", { global: `profile: quiet\n${QUIET_TABLE}standing:\n  "character:mara":\n    profile: quiet\nagents:\n  scribe:\n    effort: "max"\n    jobs:\n      profile: night\n` }, "scribe", EVERY],
  ["a job's profile's ~ in a chat", { global: `${QUIET_TABLE}agents:\n  scribe:\n    jobs:\n      profile: night\n`, chat: "agents:\n  scribe:\n    jobs:\n      profile: ~\n" }, "scribe", EVERY],
  ["an agent's jobs written as ~ in a chat", { global: `${QUIET_TABLE}agents:\n  scribe:\n    jobs:\n      profile: night\n      atOnce: 2\n`, chat: "agents:\n  scribe:\n    jobs: ~\n" }, "scribe", EVERY],
  [
    "the cache lifetime, each sampling value and the jobs at once, each ~ in a chat taking his global one back",
    {
      global: "agents:\n  scribe:\n    cacheRetention: long\n    sampling: { temperature: 0.7, topP: 0.9, topK: 40, frequencyPenalty: 0.2, presencePenalty: 0.1, repetitionPenalty: 1.1 }\n    jobs:\n      atOnce: 2\n",
      chat: "agents:\n  scribe:\n    cacheRetention: ~\n    sampling: { temperature: ~ }\n    jobs:\n      atOnce: ~\n",
    },
    "scribe",
    EVERY,
  ],
  ["a whole sampling's ~ in a chat", { global: "agents:\n  scribe:\n    sampling: { temperature: 0.7 }\n", chat: "agents:\n  scribe:\n    sampling: ~\n" }, "scribe", EVERY],
  [
    "each limit of his over ours, a limit's ~ lifting ours",
    { global: "agents:\n  scribe:\n    limits: { calls: 4, tokensIn: 1000, tokensOut: 500, seconds: 30, callTokensIn: 800, callTokensOut: 400, callSeconds: 20, toolRounds: 3, toolsPerAnswer: 2, toolsAtOnce: 1, messages: 0 }\n", chat: "agents:\n  scribe:\n    limits: { seconds: ~, toolsAtOnce: ~ }\n" },
    "scribe",
    EVERY,
  ],
  ["a whole limits' ~ gives ours back", { global: "agents:\n  scribe:\n    limits: { calls: 4 }\n", chat: "agents:\n  scribe:\n    limits: ~\n" }, "scribe", EVERY],
  ["his skills at two levels over ours, a skill's own entry before * at any", { global: 'agents:\n  scribe:\n    skills: { "*": listed, ropes: brief }\n', chat: "agents:\n  scribe:\n    skills: { tides: when }\n" }, "scribe", EVERY],
  ["a whole skills' ~ in a chat gives ours back", { global: "agents:\n  scribe:\n    skills: { tides: off }\n", chat: "agents:\n  scribe:\n    skills: ~\n" }, "scribe", EVERY],
  ["agents written as ~ in a chat, over his connection, limits and skills", { global: 'agents:\n  scribe:\n    connection: "Tide"\n    limits: { calls: 4 }\n    skills: { tides: off }\n', chat: "agents: ~\n" }, "scribe", EVERY],
  ["a chat's profile table, never read, moves nothing", { chat: 'profile: chatty\nprofiles:\n  chatty:\n    "*": { connection: "Tide", effort: "max" }\n' }, "scribe", EVERY],
  ["values their settings do not take, set at one level alone: carried nowhere, as today's reader passed them over", { chat: 'agents:\n  scribe:\n    effort: "loud"\n    skills: "off"\n' }, "scribe", EVERY],
  [
    "a session's profile where the lead is a standing agent: carried, and the pieces of its session agree",
    { global: `turn:\n  lead: warden\n${QUIET_TABLE}standing:\n  warden:\n    profile: night\n`, files: { global: { ".agents/warden/agent.yml": 'description: "Keeps the tower."\nstanding: true\n' } } },
    "warden",
    [{ session: "warden", ways: ["session"] }, { session: "warden", ways: ["session", "job"] }],
  ],
  ["a whole file of ours: his keys over it, the profile in force and the connection's effort setting over its header", { global: `profile: quiet\n${QUIET_TABLE}connections:\n  Tide:\n    effort: "low"\nagents:\n  ferryman:\n    limits: { calls: 2 }\n    skills: { tides: always }\n` }, "ferryman", EVERY],
  ["a whole file of ours with no profile in force: the connection's effort setting over its effort", { global: 'connections:\n  Tide:\n    effort: "low"\n' }, "ferryman", EVERY],
  [
    "keys and a row kept under names that moved, and a skill's old name in his skills, read as the new ones",
    { moved: { definitions: { scrivener: "scribe" }, skills: { knots: "table" } }, global: 'profile: quiet\nprofiles:\n  quiet:\n    scrivener: { effort: "high" }\nagents:\n  scrivener:\n    model: "old-model"\n    skills: { knots: always }\n' },
    "scribe",
    EVERY,
  ],
];

for (const [name, config, agent, runs] of CASES) {
  test(`the two orders agree: ${name}`, async () => {
    expect(await differences(config, agent, runs)).toEqual([]);
  });
}

test("an agent's whole entry set to ~ in a chat over his global keys: what has a form in the files is taken back there, and they agree on it; his model and effort fall today to the profile in force, which no key of a file can do, so the two differ there alone, and the comparison says so", async () => {
  const config: Configuration = {
    global: `profile: quiet\n${QUIET_TABLE}agents:\n  scribe:\n    connection: "Harbour"\n    model: "own-model"\n    effort: "max"\n    cacheRetention: long\n    limits: { calls: 2 }\n    jobs: { atOnce: 2, profile: night }\n    skills: { tides: off }\n    sampling: { temperature: 0.3 }\n`,
    chat: "agents:\n  scribe: ~\n",
  };
  // On a connection given outright the model is the connection's own on both sides: the effort differs there alone.
  const model = { key: "model", today: "deck-model", now: "own-model" };
  const effort = { key: "effort", today: "high", now: "max" };
  expect(await differences(config, "scribe", EVERY)).toEqual(EVERY.map((run) => ({ run, differ: run.connection !== undefined ? [effort] : [model, effort] })));
});

test("a value its setting does not take, at a chat over a farther level's, for a scalar and for skills written as a word: today it hid the farther value and the default held; carried nowhere, the farther value is in force, and the comparison names the difference", async () => {
  const config: Configuration = { global: 'agents:\n  scribe:\n    effort: "high"\n    skills: { tides: off }\n', chat: 'agents:\n  scribe:\n    effort: "loud"\n    skills: "off"\n' };
  const differ = [
    { key: "effort", today: "low", now: "high" },
    { key: "skills.tides", today: "always", now: "off" },
  ];
  expect(await differences(config, "scribe", EVERY)).toEqual(EVERY.map((run) => ({ run, differ })));
});

test("the lead given a session reads its session's profile, which today it never does: the comparison names the difference; as a piece of that session the two agree", async () => {
  const config: Configuration = { global: `${QUIET_TABLE}standing:\n  author:\n    profile: night\n` };
  expect(await differences(config, "author", [{ session: "author", ways: ["session"] }])).toEqual([]);
  expect(await differences(config, "author", [{ session: "author" }])).toEqual([
    {
      run: { session: "author" },
      differ: [
        { key: "connection", today: null, now: "Harbour" },
        { key: "model", today: "harbour-model", now: "night-model" },
        { key: "effort", today: "medium", now: "xhigh" },
      ],
    },
  ]);
});

test("a talk is one run, for the agent the user talks with and for the connection its run's limits are read from: its agent's connection, model and effort agree, and a job's profile bears on neither", async () => {
  // Today the agent the user talks with was made in the general run, while the connection its run's limits were read from was
  // resolved as a job's first agent's, so a job's profile bore on the limits of a connection the agent might not run on. The one
  // run of a talk reads no `as.job`: that no longer applies.
  const config: Configuration = { global: `${QUIET_TABLE}agents:\n  scribe:\n    jobs:\n      profile: night\n` };
  expect(await differences(config, "scribe", [{ ways: ["talk"] }])).toEqual([]);
  const { files } = await staged(config);
  const compare = await comparing(loadGuidance(files, scope), { files, log: LOG }, scope, LIST);
  const on = async (run: RunAs) => {
    const { now } = await compare.one("scribe", run);
    return [now.connection.value?.name ?? null, now.model.value, now.effort.value];
  };
  expect(await on({ ways: ["talk"] })).toEqual(["Lantern", "lantern-model", "low"]);
  expect(await on({ ways: ["job"] })).toEqual(["Harbour", "night-model", "xhigh"]);
});

test("every run either order reads a source of its own in is compared: the general run, each way, each session key and as a job's, each purpose, playing the user, a weighty purpose, each on the fallback connection; of those, only the runs of keys today has no form for differ, each named", async () => {
  // A weighty purpose's profile and a key for playing the user are his own new keys, which no carry writes.
  const { files } = await staged({ global: `calls:\n  refusalFallback: Tide\n${QUIET_TABLE}${MARA_NIGHT}` }, { global: { ".agents/scribe/config.yml": 'for:\n  table:\n    weightyProfile: "night"\nplaying:\n  user:\n    effort: "high"\n' } });
  const guidance = loadGuidance(files, scope);
  const scribe = await guidance.definition("scribe");
  const runs = runsToCompare(scribe!.keys, await settingLevels(guidance, { files, log: LOG }, scope), await guidance.moved(), "Tide");
  const plain: RunAs[] = [
    {},
    { ways: ["session"] },
    { ways: ["helper"] },
    { ways: ["fork"] },
    { ways: ["job"] },
    { ways: ["job-helper"] },
    { ways: ["reader"] },
    { ways: ["talk"] },
    { session: "character:mara", ways: ["session"] },
    { session: "character:mara", ways: ["session", "job"] },
    { purpose: "table" },
    { purpose: "table", weighty: true },
    { playsUser: true },
  ];
  expect(runs).toEqual([...plain, ...plain.map((run) => ({ ...run, connection: "Tide" }))]);
  const all = await (await comparing(guidance, { files, log: LOG }, scope, LIST)).all();
  // A weighty purpose's profile and a key set for playing the user have no form today: those runs differ, and are named.
  expect(all.differing.map((one) => [one.agent, one.run, one.differ.map((d) => d.key)])).toEqual([
    ["scribe", { purpose: "table", weighty: true }, ["connection", "model", "effort"]],
    ["scribe", { playsUser: true }, ["effort"]],
    ["scribe", { purpose: "table", weighty: true, connection: "Tide" }, ["effort"]],
    ["scribe", { playsUser: true, connection: "Tide" }, ["effort"]],
  ]);
  // The scribe's 26 runs; the ferryman's and the author's, each the general run, the seven ways and the session's two, on their own connection and on the fallback's.
  expect(all.compared).toBe(26 + 20 + 20);
});
