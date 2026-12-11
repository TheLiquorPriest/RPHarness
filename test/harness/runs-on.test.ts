// What an agent runs on by the one order (`4.01-definitions.md`, sections 3.1 and 3.2): a connection
// given outright; each section of the run, its key set outright, then for a weighty run its weighty
// profile, then its profile; the user's own files; the profile in force; for the effort the
// connection's effort setting; ours; the user's default and the connection's own. Each `~` as
// section 3.1's table has it, and each value with its file and line. The agents, profiles,
// connections and every line of the files here are invented.

import { afterEach, expect, test } from "bun:test";
import type { ConnectionList, ConnectionView, Effort, RunAs, RunSource } from "../../src/contract/index";
import { loadGuidance } from "../../src/files/index";
import { readOrder, runsOn } from "../../src/harness/runs-on";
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

/** A source as a test reads it: whose, where, and which key; a profile's row; else what it is. */
function src(from: RunSource): string {
  if (from.by === "key") return `${from.ours ? "ours" : "his"} ${from.source.path}:${from.source.line ?? "-"} ${from.source.key}`;
  if (from.by === "profile") return `profile ${from.profile} ${from.selector}${from.section !== undefined ? ` in ${from.section}` : ""} ${from.path ?? ""}:${from.line ?? "-"}`;
  return from.by;
}

const SCRIBE = 'description: "Keeps the log of the watch."\ntier: "deck"\nlane: "watch"\n';
const PROFILES: Files["global"] = {
  ".profiles/quiet/profile.yml": 'name: "quiet"\n',
  ".profiles/quiet/_all/config.yml": 'connection: "Tide"\nmodel: "tide-large"\neffort: "minimal"\n',
  ".profiles/night/_tier.deck/config.yml": 'connection: "Lantern"\nmodel: "lantern-night"\neffort: "xhigh"\n',
};

/** The three of what `scribe` runs on in `run`, each with its source, over these files, with `profile` in force and these effort settings. */
async function on(run: RunAs = {}, settings: { profile?: string; efforts?: Record<string, Effort> } = {}): Promise<[string | null, string, string | null, string, Effort | null, string]> {
  const read = await readOrder(loadGuidance(b!.host.files, scope), "scribe", run, { ...(settings.profile !== undefined ? { profile: settings.profile } : {}), efforts: settings.efforts ?? {} });
  const r = runsOn(read!.order, LIST);
  return [r.connection.value?.name ?? null, src(r.connection.from), r.model.value, src(r.model.from), r.effort.value, src(r.effort.from)];
}

test("the connection: one given outright, a section's, the user's own, the profile in force, ours, else the user's default; ~ takes back his farther levels'", async () => {
  b = await bench({ shipped: { ".agents/scribe/agent.yml": SCRIBE, ".agents/scribe/config.yml": 'connection: "Lantern"\n' }, global: PROFILES });
  const [connection, from] = (await on()).slice(0, 2);
  expect([connection, from]).toEqual(["Lantern", "ours @shipped/.agents/scribe/config.yml:1 connection"]);
  // The profile in force stands over ours.
  expect((await on({}, { profile: "quiet" })).slice(0, 2)).toEqual(["Tide", "profile quiet * @global/.profiles/quiet/_all/config.yml:1"]);
  // The user's own stands over the profile in force.
  await b.put("global", ".agents/scribe/config.yml", 'connection: "c-harbour"\n');
  expect((await on({}, { profile: "quiet" })).slice(0, 2)).toEqual(["Harbour", "his @global/.agents/scribe/config.yml:1 connection"]);
  // `~` in a chat takes back his global one: the profile in force decides, else ours.
  await b.put("chat", "agents/scribe/config.yml", "connection: ~\n");
  expect((await on({}, { profile: "quiet" })).slice(0, 2)).toEqual(["Tide", "profile quiet * @global/.profiles/quiet/_all/config.yml:1"]);
  expect((await on()).slice(0, 2)).toEqual(["Lantern", "ours @shipped/.agents/scribe/config.yml:1 connection"]);
  // A section of the run stands over all of them; `default` names his default connection.
  await b.put("chat", "agents/scribe/config.yml", 'connection: ~\nas:\n  job:\n    connection: "default"\n');
  expect((await on({ ways: ["job"] }, { profile: "quiet" })).slice(0, 2)).toEqual(["Harbour", "his agents/scribe/config.yml:4 as.job.connection"]);
  // One given outright stands over the section, on its own model.
  expect((await on({ ways: ["job"], connection: "Tide" }, { profile: "quiet" })).slice(0, 4)).toEqual(["Tide", "given", "tide-model", "connection"]);
  await b.drop("shipped", ".agents/scribe/config.yml");
  expect((await on()).slice(0, 2)).toEqual(["Harbour", "default"]);
});

test("a section's key set outright stands before the profile it names, and a section's profile before every less particular section and his general keys; a session's profile is found in _all as in the agent's own folder", async () => {
  b = await bench({
    shipped: { ".agents/scribe/agent.yml": SCRIBE },
    global: { ...PROFILES, ".agents/scribe/config.yml": 'effort: "max"\nmodel: "own-model"\n', ".agents/_all/config.yml": 'session:\n  "character:mara":\n    profile: "night"\n' },
  });
  const mara: RunAs = { ways: ["session"], session: "character:mara" };
  expect(await on(mara)).toEqual(["Lantern", "profile night tier:deck in session.character:mara @global/.profiles/night/_tier.deck/config.yml:1", "lantern-night", "profile night tier:deck in session.character:mara @global/.profiles/night/_tier.deck/config.yml:2", "xhigh", "profile night tier:deck in session.character:mara @global/.profiles/night/_tier.deck/config.yml:3"]);
  // Another session's run, and the general run, read none of it.
  expect((await on({ ways: ["session"], session: "gm" })).slice(4)).toEqual(["max", "his @global/.agents/scribe/config.yml:1 effort"]);
  // A key set outright in the session's section, in the agent's own folder, stands before the profile that section names.
  await b.put("chat", "agents/scribe/config.yml", 'session:\n  "character:mara":\n    effort: "low"\n');
  expect((await on(mara)).slice(4)).toEqual(["low", 'his agents/scribe/config.yml:3 session."character:mara".effort']);
  // As a job's: the session's section first, then the job's.
  await b.put("chat", "agents/scribe/config.yml", 'as:\n  job:\n    profile: "quiet"\n');
  expect((await on({ ways: ["session", "job"], session: "character:mara" })).slice(4)).toEqual(["xhigh", "profile night tier:deck in session.character:mara @global/.profiles/night/_tier.deck/config.yml:3"]);
  expect((await on({ ways: ["job"] })).slice(4)).toEqual(["minimal", "profile quiet * in as.job @global/.profiles/quiet/_all/config.yml:3"]);
  // A session's profile set to `~` in a chat takes back his global one; a name no profile has is no profile.
  await b.put("chat", "agents/_all/config.yml", 'session:\n  "character:mara":\n    profile: ~\n');
  expect((await on(mara)).slice(4)).toEqual(["max", "his @global/.agents/scribe/config.yml:1 effort"]);
  await b.put("chat", "agents/_all/config.yml", 'session:\n  "character:mara":\n    profile: "nowhere"\n');
  expect((await on(mara)).slice(4)).toEqual(["max", "his @global/.agents/scribe/config.yml:1 effort"]);
});

test("a run woken through a window made weighty reads its purpose's weightyProfile, after a key set outright there and before that section's profile; any other run does not", async () => {
  b = await bench({
    shipped: { ".agents/scribe/agent.yml": SCRIBE },
    global: { ...PROFILES, ".agents/scribe/config.yml": 'for:\n  table:\n    weightyProfile: "night"\n    profile: "quiet"\n' },
  });
  expect((await on({ purpose: "table" })).slice(4)).toEqual(["minimal", "profile quiet * in for.table @global/.profiles/quiet/_all/config.yml:3"]);
  expect((await on({ purpose: "table", weighty: true })).slice(4)).toEqual(["xhigh", "profile night tier:deck in for.table @global/.profiles/night/_tier.deck/config.yml:3"]);
  await b.put("chat", "agents/scribe/config.yml", 'for:\n  table:\n    effort: "low"\n');
  expect((await on({ purpose: "table", weighty: true })).slice(4)).toEqual(["low", "his agents/scribe/config.yml:3 for.table.effort"]);
});

test("the model: ~ of his is the connection's own over the profile in force, though not over a section's profile; else the profile in force, ours, the connection's own", async () => {
  b = await bench({ shipped: { ".agents/scribe/agent.yml": SCRIBE, ".agents/scribe/config.yml": 'model: "ours-model"\n' }, global: { ...PROFILES, ".agents/scribe/config.yml": "model: ~\n" } });
  expect((await on({}, { profile: "quiet" })).slice(0, 4)).toEqual(["Tide", "profile quiet * @global/.profiles/quiet/_all/config.yml:1", "tide-model", "connection"]);
  expect((await on({ ways: ["job"] }, { profile: "quiet" })).slice(2, 4)).toEqual(["tide-model", "connection"]);
  await b.put("chat", "agents/scribe/config.yml", 'as:\n  job:\n    profile: "night"\n');
  expect((await on({ ways: ["job"] }, { profile: "quiet" })).slice(2, 4)).toEqual(["lantern-night", "profile night tier:deck in as.job @global/.profiles/night/_tier.deck/config.yml:2"]);
  await b.drop("global", ".agents/scribe/config.yml");
  expect((await on({}, { profile: "quiet" })).slice(2, 4)).toEqual(["tide-large", "profile quiet * @global/.profiles/quiet/_all/config.yml:2"]);
  expect((await on()).slice(2, 4)).toEqual(["ours-model", "ours @shipped/.agents/scribe/config.yml:1 model"]);
  await b.drop("shipped", ".agents/scribe/config.yml");
  expect((await on()).slice(2, 4)).toEqual(["harbour-model", "connection"]);
});

test("the effort: his, the profile in force, the connection's effort setting (by its id or its name), ours, the connection's own, the provider's; ~ of his is on the connection, the profile and ours passed over", async () => {
  b = await bench({ shipped: { ".agents/scribe/agent.yml": SCRIBE, ".agents/scribe/config.yml": 'connection: "Lantern"\neffort: "high"\n' }, global: PROFILES });
  expect((await on()).slice(4)).toEqual(["high", "ours @shipped/.agents/scribe/config.yml:2 effort"]);
  // The connection's effort setting stands over ours, the profile in force over it.
  expect((await on({}, { efforts: { "c-lantern": "low" } })).slice(4)).toEqual(["low", "connection-setting"]);
  expect((await on({}, { efforts: { Lantern: "low" } })).slice(4)).toEqual(["low", "connection-setting"]);
  expect((await on({}, { profile: "night", efforts: { Lantern: "low" } })).slice(4)).toEqual(["xhigh", "profile night tier:deck @global/.profiles/night/_tier.deck/config.yml:3"]);
  // His own stands over all of them; his `~` is on the connection: its effort setting, its own, the provider's.
  await b.put("global", ".agents/scribe/config.yml", 'effort: "max"\n');
  expect((await on({}, { profile: "night", efforts: { Lantern: "low" } })).slice(4)).toEqual(["max", "his @global/.agents/scribe/config.yml:1 effort"]);
  await b.put("chat", "agents/scribe/config.yml", "effort: ~\n");
  expect((await on({}, { profile: "night", efforts: { Lantern: "low" } })).slice(4)).toEqual(["low", "connection-setting"]);
  expect((await on({}, { profile: "night" })).slice(4)).toEqual([null, "provider"]);
  await b.put("chat", "agents/scribe/config.yml", 'effort: ~\nconnection: "Harbour"\n');
  expect((await on({}, { profile: "night" })).slice(4)).toEqual(["medium", "connection"]);
  // A connection given outright fixes the connection and its model; the effort is found by the rest of the order, on it.
  await b.drop("chat", "agents/scribe/config.yml");
  expect(await on({ connection: "Tide" }, { profile: "night" })).toEqual(["Tide", "given", "tide-model", "connection", "max", "his @global/.agents/scribe/config.yml:1 effort"]);
});

test("a whole file is ours: the profile in force and the connection's effort setting stand over its model: and effort:, his own files over the profile", async () => {
  b = await bench({ shipped: { ".agents/scribe.md": "---\nname: scribe\ndescription: Keeps the log of the watch.\ntier: deck\nlane: watch\nmodel: Lantern\neffort: low\ntools: []\nreads: []\n---\nKeep the log.\n" }, global: PROFILES });
  expect(await on()).toEqual(["Lantern", "ours @shipped/.agents/scribe.md:6 connection", "lantern-model", "connection", "low", "ours @shipped/.agents/scribe.md:7 effort"]);
  expect((await on({}, { efforts: { Lantern: "high" } })).slice(4)).toEqual(["high", "connection-setting"]);
  expect((await on({}, { profile: "night" })).slice(0, 2)).toEqual(["Lantern", "profile night tier:deck @global/.profiles/night/_tier.deck/config.yml:1"]);
  await b.put("chat", "agents/scribe/config.yml", 'effort: "minimal"\n');
  expect((await on({}, { profile: "night" })).slice(4)).toEqual(["minimal", "his agents/scribe/config.yml:1 effort"]);
});

test("the cache lifetime, the sampling and the jobs at once: his over ours, his ~ taking back his farther levels'; a limit's ~ lifts ours, a whole mapping's ~ gives ours back; a skill's own entry at any level stands before * at any", async () => {
  b = await bench({
    shipped: { ".agents/scribe/agent.yml": SCRIBE, ".agents/scribe/config.yml": 'cacheRetention: "short"\nlimits:\n  calls: 9\n  seconds: 90\n', ".agents/scribe/skills.yml": 'skills:\n  tides: "always"\n  "*": "off"\n', ".skills/tides/SKILL.md": "---\nname: tides\ndescription: The tides.\n---\nThe tides.\n", ".skills/ropes/SKILL.md": "---\nname: ropes\ndescription: The ropes.\n---\nThe ropes.\n" },
    global: { ".agents/scribe/config.yml": 'cacheRetention: "long"\nsampling:\n  temperature: 0.7\n  topP: 0.9\njobs:\n  atOnce: 2\nlimits:\n  calls: 4\n', ".agents/scribe/skills.yml": 'skills:\n  "*": "listed"\n' },
    chat: { "agents/scribe/config.yml": 'cacheRetention: ~\nsampling:\n  temperature: ~\njobs:\n  atOnce: ~\nlimits:\n  seconds: ~\n' },
  });
  const read = await readOrder(loadGuidance(b.host.files, scope), "scribe", {}, { efforts: {} });
  const r = runsOn(read!.order, LIST);
  expect(r.cacheRetention).toEqual({ value: "short", from: { by: "key", ours: true, source: { key: "cacheRetention", path: "@shipped/.agents/scribe/config.yml", level: "shipped", line: 1, value: "short" } } });
  expect(Object.fromEntries(Object.entries(r.sampling).map(([key, one]) => [key, [one.value, src(one.from)]]))).toEqual({ topP: [0.9, "his @global/.agents/scribe/config.yml:4 sampling.topP"] });
  expect(r.jobsAtOnce).toBeUndefined();
  expect(Object.fromEntries(Object.entries(r.limits).map(([key, one]) => [key, [one.value, src(one.from)]]))).toEqual({ calls: [4, "his @global/.agents/scribe/config.yml:8 limits.calls"], time: [null, "his agents/scribe/config.yml:7 limits.seconds"] });
  expect(Object.fromEntries(Object.entries(r.skills).map(([key, one]) => [key, [one.mode, src(one.from)]]))).toEqual({ tides: ["always", "ours @shipped/.agents/scribe/skills.yml:2 skills.tides"], "*": ["listed", 'his @global/.agents/scribe/skills.yml:2 skills."*"'] });
  // A whole mapping's `~` gives ours back.
  await b.put("chat", "agents/scribe/config.yml", "limits: ~\n");
  const back = runsOn((await readOrder(loadGuidance(b.host.files, scope), "scribe", {}, { efforts: {} }))!.order, LIST);
  expect(Object.fromEntries(Object.entries(back.limits).map(([key, one]) => [key, one.value]))).toEqual({ calls: 9, time: 90 });
});
