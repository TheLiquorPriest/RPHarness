// Profiles (Q5: "connections agent/effort profiles, bulk edit for agents"): named tables in the global
// config file, `profiles.<profile>.<selector>.connection | model | effort`, each row for the agents it
// selects (a definition by its name, `lane:<lane>`, `tier:<tier>`, or `*` for every agent), and the
// setting `profile`, at every level, that names the one in force: in the global file for every chat,
// in a chat's for that chat alone. A name no table has is no profile. A host lists, writes, copies,
// renames and removes a profile by writing these keys in the config files, as it writes any setting.
//
// And the one order an agent's connection, model and effort are resolved by, field by field (a field
// left open falls to the next):
// - connection: `agents.<definition>.connection`; the profile in force, its nearest row that names one
//   (the definition's, its lane's, its tier's, then `*`'s); the header's `model:`; the user's default.
//   `default` as a value is the user's default connection.
// - model: `agents.<definition>.model`; the profile's nearest row that names one; the connection's own.
// - effort: `agents.<definition>.effort`; the profile's nearest row that names one;
//   `connections.<connection>.effort`; the header's `effort:`; the connection's own.
// `~` set for an agent's model or effort leaves it at its connection's, over the profile and the
// header (`agents.ts`); `~` in a profile's row leaves that field open, to the next row. A definition
// with no lane or tier (a header that has none) is selected by no `lane:` or `tier:` row.

import type { Effort, RunSource } from "../../contract";
import { EFFORTS } from "./agents";
import { PROFILE, SELECTOR, worded } from "./entry";
import type { Settings } from "./index";
import { PROFILES_WORDS } from "./profiles-words";

/** The level a profile's table is read from: the user's own, for every chat. */
const GLOBAL = ["global"] as const;

const ROW = `profiles.${PROFILE}.${SELECTOR}` as const;
const OPEN = "as the profile's next row says";

export const PROFILES = worded(
  {
    profile: { key: "profile", takes: { type: "text" }, default: null, orNone: true, none: "no profile", perConnection: false, at: "profile" },
    connection: { key: `${ROW}.connection`, takes: { type: "text" }, default: null, orNone: true, none: OPEN, perConnection: false, levels: GLOBAL, at: `${ROW}.connection` },
    model: { key: `${ROW}.model`, takes: { type: "text" }, default: null, orNone: true, none: OPEN, perConnection: false, levels: GLOBAL, at: `${ROW}.model` },
    effort: { key: `${ROW}.effort`, takes: { type: "oneOf", values: Object.keys(EFFORTS) as Effort[] }, default: null, orNone: true, none: OPEN, perConnection: false, levels: GLOBAL, at: `${ROW}.effort` },
  },
  PROFILES_WORDS,
);

/** What of a definition an agent's run is resolved by: its name, its header's `model:` and `effort:`, and its lane and tier where its header has them. */
export interface RunOf {
  readonly name?: string;
  readonly model?: string;
  readonly effort?: Effort;
  readonly lane?: string;
  readonly tier?: string;
}

/** A value of what an agent runs on, with where it comes from. */
export interface Sourced<T> {
  readonly value: T;
  readonly from: RunSource;
}

/** A connection as the resolution reads it: its id and name, where known, and its own model and effort. */
export interface RunConnection {
  readonly id: string | null;
  readonly name: string | null;
  readonly model?: string;
  readonly effort?: Effort;
}

type RunSettings = Pick<Settings, "agents" | "efforts" | "profile" | "profiles">;

/** The profile in force: the one `profile` names, where a table by that name is there; else null. */
export function profileInForce(settings: Pick<Settings, "profile" | "profiles">): string | null {
  const name = settings.profile;
  return name !== undefined && Object.hasOwn(settings.profiles, name) ? name : null;
}

/** The value of `field` in the nearest row of the profile in force that sets it, with that row. */
function profiled<F extends "connection" | "model" | "effort">(settings: Pick<Settings, "profile" | "profiles">, definition: RunOf, field: F): Sourced<NonNullable<Settings["profiles"][string][string][F]>> | undefined {
  const profile = profileInForce(settings);
  if (profile === null) return undefined;
  const rows = settings.profiles[profile]!;
  // Nearest first: the definition's own row, its lane's, its tier's, every agent's.
  const selectors = [definition.name, definition.lane === undefined ? undefined : `lane:${definition.lane}`, definition.tier === undefined ? undefined : `tier:${definition.tier}`, "*"];
  for (const selector of selectors) {
    if (selector === undefined) continue;
    const value = Object.hasOwn(rows, selector) ? rows[selector]![field] : undefined;
    if (value !== undefined && value !== null) return { value, from: { by: "profile", profile, selector } };
  }
  return undefined;
}

/** The definition's own settings (`agents.<definition>`), where a level sets any. */
function ownOf(settings: Pick<Settings, "agents">, definition: RunOf): Settings["agents"][string] | undefined {
  return definition.name !== undefined && Object.hasOwn(settings.agents, definition.name) ? settings.agents[definition.name] : undefined;
}

/** The connection an agent of the definition runs on, by its name or id; null for the user's default. */
export function agentConnection(settings: RunSettings, definition: RunOf): Sourced<string | null> {
  const own = ownOf(settings, definition)?.connection;
  const named = own !== undefined ? { value: own, from: { by: "setting" } as const } : (profiled(settings, definition, "connection") ?? (definition.model !== undefined ? { value: definition.model, from: { by: "definition" } as const } : undefined));
  if (named === undefined) return { value: null, from: { by: "default" } };
  return { value: named.value === "default" ? null : named.value, from: named.from };
}

/** The model an agent of the definition is sent on `connection`; null where neither a setting nor the profile names one and the connection has none of its own (or is not there). */
export function agentModel(settings: RunSettings, definition: RunOf, connection: Pick<RunConnection, "model"> | undefined): Sourced<string | null> {
  const ownModel: Sourced<string | null> = { value: connection?.model ?? null, from: { by: "connection" } };
  const own = ownOf(settings, definition);
  if (own !== undefined && Object.hasOwn(own, "model")) return own.model === null || own.model === undefined ? ownModel : { value: own.model, from: { by: "setting" } };
  return profiled(settings, definition, "model") ?? ownModel;
}

/** The effort an agent of the definition thinks at on `connection`; null for its provider's own. */
export function agentEffort(settings: RunSettings, definition: RunOf, connection: RunConnection | undefined): Sourced<Effort | null> {
  const keys = connection === undefined ? [] : [connection.id, connection.name].filter((key): key is string => key !== null);
  const set = keys.map((key) => (Object.hasOwn(settings.efforts, key) ? settings.efforts[key] : undefined)).find((effort) => effort !== undefined);
  const onConnection = (): Sourced<Effort | null> => (set !== undefined ? { value: set, from: { by: "connection-setting" } } : connection?.effort !== undefined ? { value: connection.effort, from: { by: "connection" } } : { value: null, from: { by: "provider" } });
  const own = ownOf(settings, definition);
  if (own !== undefined && Object.hasOwn(own, "effort")) return own.effort === null || own.effort === undefined ? onConnection() : { value: own.effort, from: { by: "setting" } };
  const fromProfile = profiled(settings, definition, "effort");
  if (fromProfile !== undefined) return fromProfile;
  if (set === undefined && definition.effort !== undefined) return { value: definition.effort, from: { by: "definition" } };
  return onConnection();
}

/** Whether a value is the connection's or the provider's own, which the model layer gives where the choice names none. */
export function isConnectionOwn(from: RunSource): boolean {
  return from.by === "connection" || from.by === "provider";
}
