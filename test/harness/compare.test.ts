// The comparison (`4.01-definitions.md`, section 8.1), run over made-up configurations: for each, the
// config files as a user kept them and the files a carry by section 8.1's table makes of them, side
// by side as an install leaves them, and what the agent runs on by the order of today and by the one
// order agree, one configuration for every source and every meaning of `~`. Two do not, and each is
// named exactly: an agent's whole entry set to `~` over a farther level's model and effort, which no
// key of a file can carry; and a session's profile that a run of the lead given a session would read,
// which today it never does. The agents, profiles, connections and values here are invented.

import { afterEach, expect, test } from "bun:test";
import type { ConnectionList, ConnectionView, Moved, RunAs } from "../../src/contract/index";
import { loadGuidance } from "../../src/files/index";
import { comparing, runsToCompare } from "../../src/harness/compare";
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

/** A configuration as an install leaves it: his config files as they were, and the carried files beside them. */
interface Configuration {
  global?: Record<string, string>;
  chat?: Record<string, string>;
  moved?: Moved;
}

/** Each run's differences of `agent` over a configuration. */
async function differences(config: Configuration, agent: string, runs: readonly RunAs[]): Promise<unknown[]> {
  b = await bench({ shipped: OURS, global: config.global ?? {}, chat: config.chat ?? {} });
  const files = config.moved === undefined ? b.host.files : { ...b.host.files, moved: async () => config.moved! };
  const compare = await comparing(loadGuidance(files, scope), { files, log: LOG }, scope, LIST);
  const out: unknown[] = [];
  for (const run of runs) {
    const result = await compare.one(agent, run);
    if (result.differ.length > 0) out.push({ run, differ: result.differ });
  }
  await b.close();
  b = undefined;
  return out;
}

const GENERAL: RunAs[] = [{}];
const MARA: RunAs = { session: "character:mara", ways: ["session"] };
const EVERY: RunAs[] = [{}, { ways: ["helper"] }, { ways: ["job"] }, { ways: ["fork"] }, MARA, { ...MARA, ways: ["session", "job"] }, { connection: "Tide" }, { ...MARA, connection: "Tide" }];

/** The profile `quiet` as a table and as the folder carried from it: every agent's row, a tier's, a lane's, and the scribe's, whose `~` leaves its field open and is not carried. */
const QUIET_TABLE = 'profiles:\n  quiet:\n    "*": { connection: "Tide", model: "tide-large", effort: "minimal" }\n    "tier:deck": { model: "deck-model" }\n    "lane:watch": { effort: "high" }\n    scribe: { connection: ~ }\n  night:\n    "*": { connection: "Harbour", model: "night-model", effort: "xhigh" }\n';
const QUIET_FOLDERS: Record<string, string> = {
  ".profiles/quiet/_all/config.yml": 'connection: "Tide"\nmodel: "tide-large"\neffort: "minimal"\n',
  ".profiles/quiet/_tier.deck/config.yml": 'model: "deck-model"\n',
  ".profiles/quiet/_lane.watch/config.yml": 'effort: "high"\n',
  ".profiles/night/_all/config.yml": 'connection: "Harbour"\nmodel: "night-model"\neffort: "xhigh"\n',
};

const CASES: [string, Configuration, string, readonly RunAs[]][] = [
  ["nothing of his: ours alone", {}, "scribe", EVERY],
  ["his connection, model and effort at his own level", { global: { "config.yml": 'agents:\n  scribe:\n    connection: "Tide"\n    model: "own-model"\n    effort: "high"\n', ".agents/scribe/config.yml": 'connection: "Tide"\nmodel: "own-model"\neffort: "high"\n' } }, "scribe", EVERY],
  ["a chat's over his own level's", { global: { "config.yml": 'agents:\n  scribe:\n    effort: "high"\n', ".agents/scribe/config.yml": 'effort: "high"\n' }, chat: { "config.yml": 'agents:\n  scribe:\n    effort: "max"\n', "agents/scribe/config.yml": 'effort: "max"\n' } }, "scribe", EVERY],
  ["the connection given as default, his default connection", { global: { "config.yml": 'agents:\n  scribe:\n    connection: "default"\n', ".agents/scribe/config.yml": 'connection: "default"\n' } }, "scribe", EVERY],
  ["the profile in force, every row of it, a row's ~ open to the next", { global: { "config.yml": `profile: quiet\n${QUIET_TABLE}`, ...QUIET_FOLDERS } }, "scribe", EVERY],
  ["the profile in force named in a chat, over the global one", { global: { "config.yml": `profile: night\n${QUIET_TABLE}`, ...QUIET_FOLDERS }, chat: { "config.yml": "profile: quiet\n" } }, "scribe", EVERY],
  ["a profile named that no table has is no profile", { global: { "config.yml": `profile: nowhere\n${QUIET_TABLE}`, ...QUIET_FOLDERS } }, "scribe", EVERY],
  ["the connection's ~ in a chat: the profile in force, else ours", { global: { "config.yml": `profile: quiet\n${QUIET_TABLE}agents:\n  scribe:\n    connection: "Harbour"\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'connection: "Harbour"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    connection: ~\n", "agents/scribe/config.yml": "connection: ~\n" } }, "scribe", EVERY],
  ["the connection's ~ with no profile in force: ours", { global: { "config.yml": 'agents:\n  scribe:\n    connection: "Harbour"\n', ".agents/scribe/config.yml": 'connection: "Harbour"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    connection: ~\n", "agents/scribe/config.yml": "connection: ~\n" } }, "scribe", EVERY],
  ["the model's ~: the connection's own, over the profile in force", { global: { "config.yml": `profile: quiet\n${QUIET_TABLE}agents:\n  scribe:\n    model: "own-model"\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'model: "own-model"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    model: ~\n", "agents/scribe/config.yml": "model: ~\n" } }, "scribe", EVERY],
  ["the effort's ~: the connection's effort setting, its own, the provider's", { global: { "config.yml": `profile: quiet\n${QUIET_TABLE}connections:\n  Lantern:\n    effort: "high"\nagents:\n  scribe:\n    effort: "max"\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'effort: "max"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    effort: ~\n", "agents/scribe/config.yml": "effort: ~\n" } }, "scribe", EVERY],
  ["the connection's effort setting over ours", { global: { "config.yml": 'connections:\n  c-lantern:\n    effort: "xhigh"\n' } }, "scribe", EVERY],
  ["a session's profile, kept in _all, its ~ in a chat taking it back", { global: { "config.yml": `${QUIET_TABLE}standing:\n  "character:mara":\n    profile: night\n`, ...QUIET_FOLDERS, ".agents/_all/config.yml": 'session:\n  "character:mara":\n    profile: "night"\n' } }, "scribe", EVERY],
  ["a session's profile lifted in a chat", { global: { "config.yml": `${QUIET_TABLE}standing:\n  "character:mara":\n    profile: night\n`, ...QUIET_FOLDERS, ".agents/_all/config.yml": 'session:\n  "character:mara":\n    profile: "night"\n' }, chat: { "config.yml": 'standing:\n  "character:mara":\n    profile: ~\n', "agents/_all/config.yml": 'session:\n  "character:mara":\n    profile: ~\n' } }, "scribe", EVERY],
  ["a session's profile in the agent's own config.yml", { global: { "config.yml": `${QUIET_TABLE}standing:\n  "character:mara":\n    profile: night\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'session:\n  "character:mara":\n    profile: "night"\n' } }, "scribe", EVERY],
  ["a job's profile, after a session's, over his own keys and the profile in force", { global: { "config.yml": `profile: quiet\n${QUIET_TABLE}standing:\n  "character:mara":\n    profile: quiet\nagents:\n  scribe:\n    effort: "max"\n    jobs:\n      profile: night\n`, ...QUIET_FOLDERS, ".agents/_all/config.yml": 'session:\n  "character:mara":\n    profile: "quiet"\n', ".agents/scribe/config.yml": 'effort: "max"\nas:\n  job:\n    profile: "night"\n' } }, "scribe", EVERY],
  ["a job's profile's ~ in a chat", { global: { "config.yml": `${QUIET_TABLE}agents:\n  scribe:\n    jobs:\n      profile: night\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'as:\n  job:\n    profile: "night"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    jobs:\n      profile: ~\n", "agents/scribe/config.yml": "as:\n  job:\n    profile: ~\n" } }, "scribe", EVERY],
  ["the cache lifetime, each sampling value and the jobs at once, each ~ in a chat taking his global one back", {
    global: { "config.yml": 'agents:\n  scribe:\n    cacheRetention: long\n    sampling: { temperature: 0.7, topP: 0.9, topK: 40, frequencyPenalty: 0.2, presencePenalty: 0.1, repetitionPenalty: 1.1 }\n    jobs:\n      atOnce: 2\n', ".agents/scribe/config.yml": 'cacheRetention: "long"\nsampling: { temperature: 0.7, topP: 0.9, topK: 40, frequencyPenalty: 0.2, presencePenalty: 0.1, repetitionPenalty: 1.1 }\njobs:\n  atOnce: 2\n' },
    chat: { "config.yml": "agents:\n  scribe:\n    cacheRetention: ~\n    sampling: { temperature: ~ }\n    jobs:\n      atOnce: ~\n", "agents/scribe/config.yml": "cacheRetention: ~\nsampling: { temperature: ~ }\njobs:\n  atOnce: ~\n" },
  }, "scribe", EVERY],
  ["a whole sampling's ~ in a chat", { global: { "config.yml": "agents:\n  scribe:\n    sampling: { temperature: 0.7 }\n", ".agents/scribe/config.yml": "sampling: { temperature: 0.7 }\n" }, chat: { "config.yml": "agents:\n  scribe:\n    sampling: ~\n", "agents/scribe/config.yml": "sampling: ~\n" } }, "scribe", EVERY],
  ["each limit of his over ours, a limit's ~ lifting ours", {
    global: { "config.yml": "agents:\n  scribe:\n    limits: { calls: 4, tokensIn: 1000, tokensOut: 500, seconds: 30, callTokensIn: 800, callTokensOut: 400, callSeconds: 20, toolRounds: 3, toolsPerAnswer: 2, toolsAtOnce: 1, messages: 0 }\n", ".agents/scribe/config.yml": "limits: { calls: 4, tokensIn: 1000, tokensOut: 500, seconds: 30, callTokensIn: 800, callTokensOut: 400, callSeconds: 20, toolRounds: 3, toolsPerAnswer: 2, toolsAtOnce: 1, messages: 0 }\n" },
    chat: { "config.yml": "agents:\n  scribe:\n    limits: { seconds: ~, toolsAtOnce: ~ }\n", "agents/scribe/config.yml": "limits: { seconds: ~, toolsAtOnce: ~ }\n" },
  }, "scribe", EVERY],
  ["a whole limits' ~ gives ours back", { global: { "config.yml": "agents:\n  scribe:\n    limits: { calls: 4 }\n", ".agents/scribe/config.yml": "limits: { calls: 4 }\n" }, chat: { "config.yml": "agents:\n  scribe:\n    limits: ~\n", "agents/scribe/config.yml": "limits: ~\n" } }, "scribe", EVERY],
  ["his skills at two levels over ours, a skill's own entry before * at any", { global: { "config.yml": 'agents:\n  scribe:\n    skills: { "*": listed, ropes: brief }\n', ".agents/scribe/skills.yml": 'skills:\n  "*": "listed"\n  ropes: "brief"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    skills: { tides: when }\n", "agents/scribe/skills.yml": 'skills:\n  tides: "when"\n' } }, "scribe", EVERY],
  ["a whole skills' ~ in a chat gives ours back", { global: { "config.yml": "agents:\n  scribe:\n    skills: { tides: off }\n", ".agents/scribe/skills.yml": 'skills:\n  tides: "off"\n' }, chat: { "config.yml": "agents:\n  scribe:\n    skills: ~\n", "agents/scribe/skills.yml": "skills: ~\n" } }, "scribe", EVERY],
  ["a whole file of ours: his keys over it, the profile in force and the connection's effort setting over its header", { global: { "config.yml": `profile: quiet\n${QUIET_TABLE}connections:\n  Tide:\n    effort: "low"\nagents:\n  ferryman:\n    limits: { calls: 2 }\n    skills: { tides: always }\n`, ...QUIET_FOLDERS, ".agents/ferryman/config.yml": "limits: { calls: 2 }\n", ".agents/ferryman/skills.yml": 'skills:\n  tides: "always"\n' } }, "ferryman", EVERY],
  ["a whole file of ours with no profile in force: the connection's effort setting over its effort", { global: { "config.yml": 'connections:\n  Tide:\n    effort: "low"\n' } }, "ferryman", EVERY],
  [
    "keys and a row kept under names that moved, and a skill's old name in his skills, read as the new ones",
    {
      moved: { definitions: { scrivener: "scribe" }, skills: { knots: "table" } },
      global: { "config.yml": `profile: quiet\nprofiles:\n  quiet:\n    scrivener: { effort: "high" }\nagents:\n  scrivener:\n    model: "old-model"\n    skills: { knots: always }\n`, ".profiles/quiet/scribe/config.yml": 'effort: "high"\n', ".agents/scribe/config.yml": 'model: "old-model"\n', ".agents/scribe/skills.yml": 'skills:\n  table: "always"\n' },
    },
    "scribe",
    EVERY,
  ],
];

for (const [name, config, agent, runs] of CASES) {
  test(`the two orders agree: ${name}`, async () => {
    expect(await differences(config, agent, runs)).toEqual([]);
  });
}

test("an agent's whole entry set to ~ in a chat over his global model and effort: today they fall to the profile in force; no key of a file takes them back, so the two differ there alone, and the comparison says so", async () => {
  const config: Configuration = {
    global: { "config.yml": `profile: quiet\n${QUIET_TABLE}agents:\n  scribe:\n    connection: "Harbour"\n    model: "own-model"\n    effort: "max"\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'connection: "Harbour"\nmodel: "own-model"\neffort: "max"\n' },
    // What has an exact form is carried so: the connection's `~`.
    chat: { "config.yml": "agents:\n  scribe: ~\n", "agents/scribe/config.yml": "connection: ~\n" },
  };
  expect(await differences(config, "scribe", GENERAL)).toEqual([
    {
      run: {},
      differ: [
        { key: "model", today: "deck-model", now: "own-model" },
        { key: "effort", today: "high", now: "max" },
      ],
    },
  ]);
});

test("the lead given a session reads its session's profile, which today it never does: the comparison names the difference; as a piece of that session the two agree", async () => {
  const config: Configuration = { global: { "config.yml": `${QUIET_TABLE}standing:\n  author:\n    profile: night\n`, ...QUIET_FOLDERS, ".agents/_all/config.yml": 'session:\n  author:\n    profile: "night"\n' } };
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
  const global = { "config.yml": `${QUIET_TABLE}agents:\n  scribe:\n    jobs:\n      profile: night\n`, ...QUIET_FOLDERS, ".agents/scribe/config.yml": 'as:\n  job:\n    profile: "night"\n' };
  expect(await differences({ global }, "scribe", [{ ways: ["talk"] }])).toEqual([]);
  b = await bench({ shipped: OURS, global });
  const compare = await comparing(loadGuidance(b.host.files, scope), { files: b.host.files, log: LOG }, scope, LIST);
  const on = async (run: RunAs) => {
    const { now } = await compare.one("scribe", run);
    return [now.connection.value?.name ?? null, now.model.value, now.effort.value];
  };
  expect(await on({ ways: ["talk"] })).toEqual(["Lantern", "lantern-model", "low"]);
  expect(await on({ ways: ["job"] })).toEqual(["Harbour", "night-model", "xhigh"]);
});

test("every run either order reads a source of its own in is compared: the general run, each way, each session key and as a job's, each purpose, playing the user, a weighty purpose, each on the fallback connection; of those, only the runs of keys today has no form for differ, each named", async () => {
  b = await bench({
    shipped: OURS,
    global: {
      "config.yml": `calls:\n  refusalFallback: Tide\n${QUIET_TABLE}standing:\n  "character:mara":\n    profile: night\n`,
      ...QUIET_FOLDERS,
      ".agents/_all/config.yml": 'session:\n  "character:mara":\n    profile: "night"\n',
      ".agents/scribe/config.yml": 'for:\n  table:\n    weightyProfile: "night"\nplaying:\n  user:\n    effort: "high"\n',
    },
  });
  const guidance = loadGuidance(b.host.files, scope);
  const scribe = await guidance.definition("scribe");
  const runs = runsToCompare(scribe!.keys, await settingLevels(guidance, { files: b.host.files, log: LOG }, scope), await guidance.moved(), "Tide");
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
  const all = await (await comparing(guidance, { files: b.host.files, log: LOG }, scope, LIST)).all();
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
