// The comparison (`4.01-definitions.md`, section 8.1): for an agent and one run of it, what it runs
// on, its skills and its limits by the order of today and by the one order of its files, and where
// the two differ. The order of today is `settings/profiles.ts` with the settings it read: each
// level's config file (`agents.<definition>.*`, the profiles' tables, `standing.<key>.profile`,
// `profile`, `connections.<connection>.effort`) over the agent's header, which is ours as the files
// stand now (the shipped level, or a whole file read in its place), unless the caller gives the
// reference an ours of its own. A key kept under a name that moved is read as the new name's there,
// as a carry carries it. The one order is `runs-on.ts` over the agent's files and the profiles'
// folders. A host runs it at install (`DefinitionsApi.compare`, `compareAll`), and a test runs it over
// made-up configurations; nothing in a run calls the order of today.

import type { ConnectionList, DefinitionLimitsView, Effort, JsonObject, JsonValue, RunAs, RunsOnCompared, RunsOnResolved, RunSource, Scope, SkillMode, UserScope } from "../contract";
import type { DefinitionKeys, DefinitionLimits, Guidance, SettledEntry, SkillChoices } from "../files/api";
import { EVERY_SKILL } from "../files/definitions";
import { LIMITS, WAYS } from "../files/folder";
import type { Moves } from "../files/moved";
import { Keys } from "../files/order";
import type { ProfileFolder } from "../files/profiles";
import { connectionNamed } from "../model/runs-on";
import { type Order, runsOn } from "./runs-on";
import { AGENTS } from "./settings/agents";
import { CALLS } from "./settings/calls";
import { movedSession } from "./settings/carried";
import { type LevelConfig, mergedConfig, readModelSettings, settingLevels, type SettingsHost, type SettingsOf, settingsFrom } from "./settings/index";
import { agentConnection, agentEffort, agentModel, PROFILES, profileInForce, type RunAt, type RunOf } from "./settings/profiles";
import { STANDING } from "./settings/standing";

const RULES_READ = "rules";

function formatGivenEntry(entry: Pick<SettledEntry, "name" | "state">): string {
  return entry.state === "on" ? entry.name : `${entry.state}:${entry.name}`;
}

/** Collects `stack.off`, `stack.instructions`, and `stack.pins` from the scope's config files, as the old order reads them. */
function stackConfigOf(levels: readonly LevelConfig[], agent: string, moves: Moves): { off: boolean; instructionsForAll: string[]; instructionsForAgent: string[]; pins: string[] } {
  let off = false;
  const instructionsForAll: string[] = [];
  const instructionsForAgent: string[] = [];
  const pins: string[] = [];
  const agentKey = `agents/${agent}`;
  for (const level of levels) {
    const stack = level.config.stack;
    if (!isMapping(stack)) continue;
    if (Array.isArray(stack.off)) {
      for (const item of stack.off) {
        if (typeof item !== "string") continue;
        const clean = item.replace(/\.md$/, "");
        if (clean === agentKey || clean === `agents/${moves.definition(clean.replace(/^agents\//, ""))}`) off = true;
      }
    }
    if (Array.isArray(stack.instructions)) {
      for (const item of stack.instructions) if (typeof item === "string") instructionsForAll.push(item.replace(/\.md$/, ""));
    } else if (isMapping(stack.instructions)) {
      for (const [k, v] of Object.entries(stack.instructions)) {
        if (moves.definition(k) !== agent || !Array.isArray(v)) continue;
        for (const item of v) if (typeof item === "string") instructionsForAgent.push(item.replace(/\.md$/, ""));
      }
    }
    if (Array.isArray(stack.pins)) {
      for (const pin of stack.pins) {
        if (isMapping(pin) && typeof pin.file === "string" && typeof pin.agent === "string" && moves.definition(pin.agent) === agent) {
          pins.push(pin.file);
        }
      }
    }
  }
  return { off, instructionsForAll, instructionsForAgent, pins };
}

function dedupe(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/** What an agent is laid (`enabled`, `reads`, `opening`, `given`, `pins`) under a given `DefinitionKeys` view plus config `stack.*`. */
function laidFrom(keys: DefinitionKeys, levels: readonly LevelConfig[], agent: string, moves: Moves): NonNullable<RunsOnResolved["laid"]> {
  const cfg = stackConfigOf(levels, agent, moves);
  const enabled = !cfg.off && keys.key("agent", "enabled")?.value !== false;
  const rawReads = keys.entries("context", "reads").filter((e) => e.state === "on").map((e) => e.name.replace(/\.md$/, ""));
  const readsInstruction = rawReads.some((r) => r !== RULES_READ);
  const reads = dedupe([...rawReads, ...(readsInstruction ? cfg.instructionsForAll : []), ...cfg.instructionsForAgent]);
  const opening = dedupe(keys.entries("context", "opening").filter((e) => e.state === "on").map((e) => e.name));
  const given = dedupe(keys.entries("context", "given").filter((e) => e.state !== "off").map(formatGivenEntry));
  const folderPins = keys.entries("context", "pins").filter((e) => e.state === "on").map((e) => e.name);
  const configPins = cfg.pins.filter((file) => keys.entry("context", "pins", [file])?.state !== "off");
  const pins = dedupe([...configPins, ...folderPins]);
  return { enabled, reads, opening, given, pins };
}

/** The groups the order of today reads an agent's run by. */
const TODAY = [AGENTS, CALLS, PROFILES, STANDING] as const;

/** A limit's name as a file writes it (`seconds`) and as the harness holds it (`time`, in milliseconds). */
const LIMIT_NAMES: ReadonlyMap<(typeof LIMITS)[number], keyof DefinitionLimits> = new Map(LIMITS.map((written) => [written, written === "seconds" ? "time" : written === "callSeconds" ? "callTime" : written]));

/** A sampling value's name where the harness keeps it (`top_p`), to its name in a file (`topP`). */
const SAMPLED: ReadonlyMap<string, string> = new Map(
  Object.values(CALLS).flatMap((def) => (def.key.startsWith("agents.<definition>.sampling.") ? [[def.at.split(".").at(-1) ?? "", def.key.split(".").at(-1) ?? ""] as const] : [])),
);

/** The header the order of today reads under an agent's settings: its connection (`model:`), its effort, its limits (in milliseconds) and how its skills stand. */
export interface TodayOurs {
  readonly connection?: string;
  readonly effort?: Effort;
  readonly limits: DefinitionLimits;
  readonly skills?: SkillChoices;
}

/** Ours as the files stand now, read as a header: the shipped level's, or a whole file's read in its place. */
export function oursOf(keys: DefinitionKeys): TodayOurs {
  const ours = keys.ours();
  const connection = ours.key("config", "connection")?.value;
  const effort = ours.key("config", "effort")?.value;
  const limits: Record<string, number> = {};
  for (const [written, held] of LIMIT_NAMES) {
    const value = ours.key("config", `limits.${written}`)?.value;
    if (typeof value === "number") limits[held] = held === "time" || held === "callTime" ? value * 1000 : value;
  }
  const named = ours.entries("skills", "skills");
  const every = ours.entry("skills", "skills", [EVERY_SKILL]);
  const skills = named.length > 0 || every !== undefined ? (Object.fromEntries([...named.map((entry) => [entry.name, entry.state]), ...(every !== undefined ? [[EVERY_SKILL, every.state]] : [])]) as SkillChoices) : undefined;
  return { ...(typeof connection === "string" ? { connection } : {}), ...(typeof effort === "string" ? { effort: effort as Effort } : {}), limits, ...(skills !== undefined ? { skills } : {}) };
}

function isMapping(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A mapping's names read through `rename`, the keys a name has now standing over those kept under a name it bore before. */
function renamed(mapping: JsonObject, rename: (name: string) => string, inner: (value: JsonValue) => JsonValue = (value) => value): JsonObject {
  const out: JsonObject = {};
  for (const [name, written] of Object.entries(mapping)) {
    const now = rename(name);
    const value = inner(written);
    const before = out[now];
    out[now] = before === undefined ? value : isMapping(before) && isMapping(value) ? (name === now ? mergedConfig(before, value) : mergedConfig(value, before)) : name === now ? value : before;
  }
  return out;
}

/** A level's config with every name that moved read as the new one: an agent's keys, a skill's under them, a profile's row and a session's key, as a carry carries them. */
function movedConfig(config: JsonObject, moves: Moves): JsonObject {
  if (moves.none) return config;
  const out: JsonObject = { ...config };
  const skillsOf = (value: JsonValue): JsonValue => (isMapping(value) && isMapping(value.skills) ? { ...value, skills: renamed(value.skills, (skill) => (skill === EVERY_SKILL ? skill : moves.skill(skill))) } : value);
  if (isMapping(config.agents)) out.agents = renamed(config.agents, (name) => moves.definition(name), skillsOf);
  if (isMapping(config.profiles)) out.profiles = Object.fromEntries(Object.entries(config.profiles).map(([name, rows]) => [name, isMapping(rows) ? renamed(rows, (selector) => (selector === "*" || selector.includes(":") ? selector : moves.definition(selector))) : rows]));
  if (isMapping(config.standing)) out.standing = renamed(config.standing, (key) => movedSession(key, moves));
  return out;
}

/** What the comparison is given: the agent as a profile's rows select it, its keys for the run, the run, each level's config file, the user's profiles, his connections, the names that moved, and, where the caller gives one, the reference's own ours. */
export interface Comparing {
  readonly agent: Order["agent"];
  readonly keys: DefinitionKeys;
  readonly run: RunAs;
  readonly levels: readonly LevelConfig[];
  readonly profiles: ReadonlyMap<string, ProfileFolder>;
  readonly connections: ConnectionList | undefined;
  readonly moves: Moves;
  readonly ours?: TodayOurs;
}

/** What the order of today gives one run: the settings over the header, with where each comes from. */
function today(input: Comparing, settings: SettingsOf<typeof TODAY>): RunsOnResolved {
  const ours = input.ours ?? oursOf(input.keys);
  const { name } = input.agent;
  const of: RunOf = { name, ...(ours.connection !== undefined ? { model: ours.connection } : {}), ...(ours.effort !== undefined ? { effort: ours.effort } : {}), ...(input.agent.lane !== undefined ? { lane: input.agent.lane } : {}), ...(input.agent.tier !== undefined ? { tier: input.agent.tier } : {}) };
  // A run's session's profile is a stretch's, a job's profile a job's first agent's, as today's callers give them.
  const ways = input.run.ways ?? [];
  const at: RunAt = { ...(ways.includes("session") && input.run.session !== undefined ? { key: input.run.session } : {}), ...(ways.includes("job") ? { job: true as const } : {}) };
  const given = input.run.connection;
  const connection = given !== undefined ? { value: given === "default" ? null : given, from: { by: "given" } as RunSource } : agentConnection(settings, of, at);
  const view = input.connections === undefined ? undefined : connectionNamed(input.connections, connection.value);
  const model = given !== undefined ? { value: view?.model ?? null, from: { by: "connection" } as RunSource } : agentModel(settings, of, view, at);
  const effort = agentEffort(settings, of, { id: view?.id ?? connection.value, name: view?.name ?? connection.value, ...(view?.effort !== undefined ? { effort: view.effort } : {}) }, at);
  const own = Object.hasOwn(settings.agents, name) ? settings.agents[name] : undefined;
  const setting: RunSource = { by: "setting" };
  const header: RunSource = { by: "definition" };
  const limits: RunsOnResolved["limits"] = {};
  for (const held of LIMIT_NAMES.values()) {
    const written = own?.limits !== undefined && Object.hasOwn(own.limits, held) ? own.limits[held] : undefined;
    const value = written !== undefined ? written : ours.limits[held];
    if (value === undefined) continue;
    const view: keyof DefinitionLimitsView = held;
    limits[view] = { value: value === null ? null : held === "time" || held === "callTime" ? value / 1000 : value, from: written !== undefined ? setting : header };
  }
  const sampling: RunsOnResolved["sampling"] = {};
  const sampled = Object.hasOwn(settings.sampling, name) ? settings.sampling[name] : undefined;
  for (const [landed, value] of Object.entries(sampled ?? {})) if (typeof value === "number") sampling[SAMPLED.get(landed) ?? landed] = { value, from: setting };
  const skills: RunsOnResolved["skills"] = {};
  for (const [skill, mode] of Object.entries(ours.skills ?? {})) skills[skill] = { mode, from: header };
  for (const [skill, mode] of Object.entries(own?.skills ?? {})) skills[skill] = { mode: mode as SkillMode, from: setting };
  const cache = own?.cacheRetention;
  const atOnce = own?.jobs?.atOnce;
  return {
    connection: { named: connection.value, value: view === undefined ? null : { id: view.id, name: view.name }, from: connection.from },
    model,
    effort,
    ...(cache !== undefined && cache !== null ? { cacheRetention: { value: cache, from: setting } } : {}),
    sampling,
    limits,
    ...(typeof atOnce === "number" ? { jobsAtOnce: { value: atOnce, from: setting } } : {}),
    skills,
    laid: laidFrom(input.keys.ours(), input.levels, name, input.moves),
    profile: profileInForce(settings),
  };
}

/** Each value of a run, by its key under the agent as its files write it, a value nothing sets as null. */
function flat(r: RunsOnResolved): Map<string, JsonValue> {
  const out = new Map<string, JsonValue>([
    ["connection", r.connection.named],
    ["model", r.model.value],
    ["effort", r.effort.value],
    ["cacheRetention", r.cacheRetention?.value ?? null],
  ]);
  for (const [key, one] of Object.entries(r.sampling)) out.set(`sampling.${key}`, one.value);
  for (const [written, held] of LIMIT_NAMES) {
    const one = r.limits[held as keyof DefinitionLimitsView];
    if (one !== undefined) out.set(`limits.${written}`, one.value);
  }
  out.set("jobs.atOnce", r.jobsAtOnce?.value ?? null);
  for (const [skill, one] of Object.entries(r.skills)) out.set(`skills.${skill}`, one.mode);
  if (r.laid !== undefined) {
    out.set("enabled", r.laid.enabled);
    out.set("reads", r.laid.reads);
    out.set("opening", r.laid.opening);
    out.set("given", r.laid.given);
    out.set("pins", r.laid.pins);
  }
  out.set("profile", r.profile);
  return out;
}

/** What an agent runs on in one run by the order of today and by the one order, and each value that differs. */
export function compareRunsOn(input: Comparing): RunsOnCompared {
  const settings = settingsFrom(TODAY, input.levels.map((level) => ({ ...level, config: movedConfig(level.config, input.moves) })));
  const before = today(input, settings);
  const nowBase = runsOn({ keys: input.keys, agent: input.agent, run: input.run, profiles: input.profiles, profile: settings.profile, efforts: settings.efforts }, input.connections);
  const now: RunsOnResolved = { ...nowBase, laid: laidFrom(input.keys, input.levels, input.agent.name, input.moves) };
  const a = flat(before);
  const b = flat(now);
  const differ: RunsOnCompared["differ"] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(key) ?? null;
    const is = b.get(key) ?? null;
    if (!Bun.deepEquals(was, is)) differ.push({ key, today: was, now: is });
  }
  return { agent: input.agent.name, run: input.run, today: before, now, differ };
}

/**
 * Every run of an agent in which either order reads a source of its own: the general run; each way;
 * each session key a config file's `standing.<key>.profile` or a `session.<key>` section names, as
 * a piece of that session and as a job's first agent that is one; each purpose and `playing.user`
 * a section of its `config.yml` or `skills.yml` names, and a purpose's weighty run where its section
 * names a `weightyProfile`; and each of those on the connection `calls.refusalFallback` names.
 */
export function runsToCompare(keys: DefinitionKeys, levels: readonly LevelConfig[], moves: Moves, fallback: string | null | undefined): RunAs[] {
  const runs: RunAs[] = [{}, ...WAYS.map((way): RunAs => ({ ways: [way] }))];
  const sessions = new Set<string>();
  for (const level of levels) if (isMapping(level.config.standing)) for (const key of Object.keys(level.config.standing)) sessions.add(movedSession(key, moves));
  const sections = [...keys.sections("config"), ...keys.sections("skills"), ...keys.sections("context"), ...keys.sections("tools"), ...keys.sections("permissions")];
  for (const section of sections) if (section.startsWith("session.")) sessions.add(section.slice("session.".length));
  for (const session of sessions) runs.push({ session, ways: ["session"] }, { session, ways: ["session", "job"] });
  for (const section of new Set(sections)) {
    if (section === "playing.user") runs.push({ playsUser: true });
    if (!section.startsWith("for.")) continue;
    const purpose = section.slice("for.".length);
    runs.push({ purpose });
    if (keys.key("config", "weightyProfile", section) !== undefined) runs.push({ purpose, weighty: true });
  }
  const seen = new Set<string>();
  const out = runs.filter((run) => {
    const id = JSON.stringify(run);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return fallback === null || fallback === undefined || fallback.trim() === "" ? out : [...out, ...out.map((run) => ({ ...run, connection: fallback }))];
}

/** The comparison over a scope's files: one agent in one run, and every agent in every run either order reads a source of its own in, with how many runs that was. */
export async function comparing(guidance: Guidance, host: Pick<SettingsHost, "files" | "log">, scope: Scope | UserScope, connections: ConnectionList | undefined): Promise<{ one(agent: string, run?: RunAs): Promise<RunsOnCompared>; all(): Promise<{ compared: number; differing: RunsOnCompared[] }> }> {
  const [levels, profiles, moves] = await Promise.all([settingLevels(guidance, host, scope), guidance.profiles(), guidance.moved()]);
  const one = async (agent: string, run: RunAs = {}): Promise<RunsOnCompared> => {
    const definition = await guidance.definition(agent, run);
    // An agent with no definition in force is compared on the config files' keys alone.
    const keys = definition?.keys ?? new Keys({ places: [] }, run);
    const of = { name: definition?.name ?? moves.definition(agent), ...(definition?.lane !== undefined ? { lane: definition.lane } : {}), ...(definition?.tier !== undefined ? { tier: definition.tier } : {}) };
    return compareRunsOn({ agent: of, keys, run, levels, profiles, connections, moves });
  };
  const all = async (): Promise<{ compared: number; differing: RunsOnCompared[] }> => {
    const [views, model] = await Promise.all([guidance.definitions(), readModelSettings(host.files, scope, host.log)]);
    const differing: RunsOnCompared[] = [];
    let compared = 0;
    for (const view of views) {
      const general = await guidance.definition(view.name);
      if (general === undefined) continue;
      for (const run of runsToCompare(general.keys, levels, moves, model.refusalFallback)) {
        compared += 1;
        const result = await one(view.name, run);
        if (result.differ.length > 0) differing.push(result);
      }
    }
    return { compared, differing };
  };
  return { one, all };
}
