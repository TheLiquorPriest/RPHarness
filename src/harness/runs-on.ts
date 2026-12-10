// What an agent runs on, by the one order (`4.01-definitions.md`, sections 3.1 and 3.2): its
// connection, model and effort, how long its prompts are kept, its sampling, its limits, how many of
// its jobs run at once and how each skill stands, each read from its files for one run (its
// definition's `Keys`), with where it comes from by file and line. For the connection, the model and
// the effort, in turn:
// 1. a connection given outright (`RunAs.connection`: a resumed run's, `calls.refusalFallback`'s): the
//    connection, and its own model; its effort is found by the rest of the order, on it;
// 2. each section of the run, the most particular first: the key set outright there, at any level and
//    folder; then, for a run woken through a window made weighty, its purpose's `weightyProfile`; then
//    the profile that section names, at its nearest row that sets the field;
// 3. the user's own files' general keys, nearest first;
// 4. the profile in force (the setting `profile`), at its nearest row;
// 5. for the effort alone, the connection's effort setting (`connections.<connection>.effort`);
// 6. ours' general keys (the shipped level, or a whole file read in its place);
// 7. the user's default connection; the connection's own model and effort; the provider's.
// `~` means what section 3.1's table says: for the connection it takes back what the user's farther
// places set (the resolver passes over it); for the model, the connection's own; for the effort, on
// the connection (its effort setting, its own, the provider's), the profiles and ours passed over.
// `default` names the user's default connection. The rest is the order of section 3.1 alone, `~`
// taking back for a cache lifetime, a sampling value and `jobs.atOnce`, and lifting ours for a limit.
// Over the sampling stands the preset's (`reply.leadSampling`, the writer's run), at the runner;
// under the cache lifetime its connection's and `calls.cacheRetention`, in the model layer.
// The order of today stays in `settings/profiles.ts`, the comparison's reference alone.
//
// Pi has no levels, no sections by run and no profiles (a conversation is configured to one model and one
// thinking level, pi durable's stored choices stand over its host's settings): the order is the
// product's own. What it resolves is handed to Pi as before, through the model layer.

import type { ConnectionList, DefinitionLimitsView, Effort, RunAs, RunSource, RunsOnResolved, SkillMode } from "../contract";
import type { AgentDefinition, DefinitionKeys, Guidance, Settled } from "../files/api";
import { EVERY_SKILL } from "../files/definitions";
import { LIMITS, SAMPLING } from "../files/folder";
import { Keys, sectionsOf } from "../files/order";
import { type ProfileField, type ProfileFolder, profileRow } from "../files/profiles";
import { connectionNamed } from "../model/runs-on";
import type { RunConnection, Settings, Sourced } from "./settings";

/** What one run of an agent runs on is resolved from: its definition's keys for the run, the agent as a profile's rows select it, the run, the user's profiles, the profile in force and each connection's effort setting. */
export interface Order {
  readonly keys: DefinitionKeys;
  readonly agent: { readonly name: string; readonly lane?: string; readonly tier?: string };
  readonly run: RunAs;
  readonly profiles: ReadonlyMap<string, ProfileFolder>;
  /** The setting `profile`: the name of the profile in force. */
  readonly profile: string | null | undefined;
  /** `connections.<connection>.effort`, by the connection's name or id. */
  readonly efforts: Readonly<Record<string, Effort>>;
}

/** The order of one run of an agent, from its files as `guidance` reads them for that run, with its definition as read for it; an agent with no definition in force, on no keys. */
export async function readOrder(guidance: Guidance, agent: string, run: RunAs, settings: Pick<Settings, "profile" | "efforts">): Promise<{ order: Order; definition: AgentDefinition | undefined }> {
  const [definition, profiles] = await Promise.all([guidance.definition(agent, run), guidance.profiles()]);
  const of = definition === undefined ? { name: agent } : { name: definition.name, ...(definition.lane !== undefined ? { lane: definition.lane } : {}), ...(definition.tier !== undefined ? { tier: definition.tier } : {}) };
  return { order: { keys: definition?.keys ?? new Keys({ places: [] }, run), agent: of, run, profiles, profile: settings.profile, efforts: settings.efforts }, definition };
}

function keyed(settled: Settled): RunSource {
  return { by: "key", source: settled.source, ours: settled.ours };
}

/** `field` of the profile `name` names, at its nearest row that sets it, with where that is; none where no profile of that name is there. */
function profiled(o: Order, name: unknown, field: ProfileField, section?: string): Sourced<string> | undefined {
  const profile = typeof name === "string" ? o.profiles.get(name) : undefined;
  const found = profile === undefined ? undefined : profileRow(profile, field, o.agent);
  if (profile === undefined || found === undefined) return undefined;
  return { value: found.value, from: { by: "profile", profile: profile.name, selector: found.row.selector, ...(section !== undefined ? { section } : {}), path: found.row.path, ...(found.line !== undefined ? { line: found.line } : {}) } };
}

/** What the run's sections give `field`, the most particular first: the key set outright in a section, then its weighty profile for a weighty run, then its profile. */
function sectioned(o: Order, field: ProfileField): { set: Settled } | { profile: Sourced<string> } | undefined {
  for (const section of sectionsOf(o.run, "config")) {
    if (section === "") return undefined;
    const set = o.keys.key("config", field, section);
    if (set !== undefined) return { set };
    const weighty = o.run.weighty === true && section.startsWith("for.") ? profiled(o, o.keys.key("config", "weightyProfile", section)?.value, field, section) : undefined;
    const profile = weighty ?? profiled(o, o.keys.key("config", "profile", section)?.value, field, section);
    if (profile !== undefined) return { profile };
  }
  return undefined;
}

/** A connection as named: `default` is the user's default (null). */
function named(value: string, from: RunSource): Sourced<string | null> {
  return { value: value === "default" ? null : value, from };
}

/** The connection the run goes on, by its name or id; null for the user's default. */
export function runConnection(o: Order): Sourced<string | null> {
  if (o.run.connection !== undefined) return named(o.run.connection, { by: "given" });
  const fromSection = sectioned(o, "connection");
  if (fromSection !== undefined) return "set" in fromSection ? named(String(fromSection.set.value), keyed(fromSection.set)) : named(fromSection.profile.value, fromSection.profile.from);
  const general = o.keys.key("config", "connection", "");
  if (general !== undefined && !general.ours) return named(String(general.value), keyed(general));
  const inForce = profiled(o, o.profile, "connection");
  if (inForce !== undefined) return named(inForce.value, inForce.from);
  if (general !== undefined) return named(String(general.value), keyed(general));
  return { value: null, from: { by: "default" } };
}

/** The model the run is sent on `connection`; null where nothing names one and the connection has none of its own (or is not there). */
export function runModel(o: Order, connection: Pick<RunConnection, "model"> | undefined): Sourced<string | null> {
  const own: Sourced<string | null> = { value: connection?.model ?? null, from: { by: "connection" } };
  if (o.run.connection !== undefined) return own;
  const set = (settled: Settled): Sourced<string | null> => (settled.value === null ? own : { value: String(settled.value), from: keyed(settled) });
  const fromSection = sectioned(o, "model");
  if (fromSection !== undefined) return "set" in fromSection ? set(fromSection.set) : fromSection.profile;
  const general = o.keys.key("config", "model", "");
  if (general !== undefined && !general.ours) return set(general);
  const inForce = profiled(o, o.profile, "model");
  if (inForce !== undefined) return inForce;
  return general !== undefined ? set(general) : own;
}

/** The effort the run thinks at on `connection`; null for its provider's own. */
export function runEffort(o: Order, connection: RunConnection | undefined): Sourced<Effort | null> {
  const names = connection === undefined ? [] : [connection.id, connection.name].filter((name): name is string => name !== null);
  const setting = names.map((name) => (Object.hasOwn(o.efforts, name) ? o.efforts[name] : undefined)).find((effort) => effort !== undefined);
  const onConnection: Sourced<Effort | null> = setting !== undefined ? { value: setting, from: { by: "connection-setting" } } : connection?.effort !== undefined ? { value: connection.effort, from: { by: "connection" } } : { value: null, from: { by: "provider" } };
  const set = (settled: Settled): Sourced<Effort | null> => (settled.value === null ? onConnection : { value: settled.value as Effort, from: keyed(settled) });
  const fromSection = sectioned(o, "effort");
  if (fromSection !== undefined) return "set" in fromSection ? set(fromSection.set) : { value: fromSection.profile.value as Effort, from: fromSection.profile.from };
  const general = o.keys.key("config", "effort", "");
  if (general !== undefined && !general.ours) return set(general);
  const inForce = profiled(o, o.profile, "effort");
  if (inForce !== undefined) return { value: inForce.value as Effort, from: inForce.from };
  if (setting !== undefined || general === undefined) return onConnection;
  return set(general);
}

/** Each limit of the run as its files write it (`time` and `callTime` in seconds), null where `~` lifts ours; one nothing sets is absent. */
export function runLimits(o: Order): RunsOnResolved["limits"] {
  const out: RunsOnResolved["limits"] = {};
  for (const written of LIMITS) {
    const settled = o.keys.key("config", `limits.${written}`);
    if (settled === undefined) continue;
    const limit: keyof DefinitionLimitsView = written === "seconds" ? "time" : written === "callSeconds" ? "callTime" : written;
    out[limit] = { value: typeof settled.value === "number" ? settled.value : null, from: keyed(settled) };
  }
  return out;
}

/** What an agent runs on in one run, among the user's connections (`list`; undefined where they could not be listed), each value with where it comes from. */
export function runsOn(o: Order, list: ConnectionList | undefined): RunsOnResolved {
  const connection = runConnection(o);
  const view = list === undefined ? undefined : connectionNamed(list, connection.value);
  const on: RunConnection = { id: view?.id ?? connection.value, name: view?.name ?? connection.value, ...(view?.effort !== undefined ? { effort: view.effort } : {}) };
  const sampling: RunsOnResolved["sampling"] = {};
  for (const key of SAMPLING) {
    const settled = o.keys.key("config", `sampling.${key}`);
    if (typeof settled?.value === "number") sampling[key] = { value: settled.value, from: keyed(settled) };
  }
  const skills: RunsOnResolved["skills"] = {};
  for (const entry of [...o.keys.entries("skills", "skills"), ...[o.keys.entry("skills", "skills", [EVERY_SKILL])].filter((one) => one !== undefined)]) {
    skills[entry.name] = { mode: entry.state as SkillMode, from: { by: "key", source: entry.source, ours: entry.ours } };
  }
  const cache = o.keys.key("config", "cacheRetention");
  const deferred = o.keys.key("config", "deferred");
  const atOnce = o.keys.key("config", "jobs.atOnce");
  const inForce = typeof o.profile === "string" && o.profiles.has(o.profile) ? o.profile : null;
  return {
    connection: { named: connection.value, value: view === undefined ? null : { id: view.id, name: view.name }, from: connection.from },
    model: runModel(o, view),
    effort: runEffort(o, on),
    ...(typeof cache?.value === "string" ? { cacheRetention: { value: cache.value as NonNullable<RunsOnResolved["cacheRetention"]>["value"], from: keyed(cache) } } : {}),
    ...(deferred !== undefined ? { deferred: { value: (deferred.value === "on" || deferred.value === "off" ? deferred.value : null), from: keyed(deferred) } } : {}),
    sampling,
    limits: runLimits(o),
    ...(typeof atOnce?.value === "number" ? { jobsAtOnce: { value: atOnce.value, from: keyed(atOnce) } } : {}),
    skills,
    profile: inForce,
  };
}
