// An agent's folder (`4.01-definitions.md`, sections 2 and 2.1): one in each level's folder of agents
// for each agent, and beside them a folder for every agent (`_all`), for a tier (`_tier.<tier>`) and
// for a lane (`_lane.<lane>`), found at every level. YAML holds the mechanics, in six files, each read
// here with the keys of section 2.1 exactly; markdown holds the prose, its parts with no header. A
// truth value is `true` or `false`; a state is a quoted word; a key that is a setting today takes
// exactly what its setting takes, read from the setting's own declaration. What would be a list is a
// mapping from each name to its state, an entry a state or `{ state, before }`. Every file but
// `agent.yml` takes the sections `as.<way>`, `for.<purpose>` and `playing.user`, and `config.yml`
// `session.<key>` too (section 4). A wrong key, value or section is a problem of the file, at its
// line, and the rest of the file is read: a file that cannot be read at all is the only one none of
// which is read. The line of a nested key is found by reading the file's own lines.

import type { AgentWay, FileText, JsonValue, LayerLevel, SettingDef } from "../contract/index";
import { AGENTS } from "../harness/settings/agents";
import { CALLS } from "../harness/settings/calls";
import { PROFILES } from "../harness/settings/profiles";
import { checkSettingValue, valueWords } from "../harness/settings/check";
import type { Problem } from "./api";
import { NAME, SKILL_MODES } from "./api";
import type { At } from "./header";
import { isMapping, normalized, parseYaml, problemAt } from "./header";
import type { Moves } from "./moved";

/** The YAML files of an agent's folder, each `<kind>.yml` (section 2). */
export const FOLDER_FILES = ["agent", "config", "tools", "skills", "permissions", "context"] as const;
export type FolderFileKind = (typeof FOLDER_FILES)[number];

/** How an agent is run (section 4, `as.<way>`): the contract's `AgentWay`, each. */
export const WAYS = ["session", "helper", "fork", "job", "job-helper", "reader", "talk"] as const satisfies readonly AgentWay[];
export type Way = AgentWay;

/** The folder for every agent, and the starts of a tier's and a lane's (section 3.1). */
export const ALL_FOLDER = "_all";
export const TIER_FOLDER = "_tier.";
export const LANE_FOLDER = "_lane.";

/** Whether a folder of the agents' folder is one for many agents. */
export function isShared(folder: string): boolean {
  return folder === ALL_FOLDER || folder.startsWith(TIER_FOLDER) || folder.startsWith(LANE_FOLDER);
}

/** `"*"` in a mapping: every name the mapping does not name. */
export const EVERY = "*";

/** The parts of a prompt that are ours by name (section 3.3), and the entry of `prompt` that lays the user's own `<name>.md`. */
export const IDENTITY = "identity";
export const SYSTEM_PROMPT = "system-prompt";
export const OWN_PART = "own";

/** Whether a file of a folder of the agents' folder makes its folder an agent's (`agent.yml`, `identity.md`, `system-prompt.md`): any other markdown alone makes none. */
export function makesAgent(file: string): boolean {
  return file === "agent.yml" || file === `${IDENTITY}.md` || file === `${SYSTEM_PROMPT}.md`;
}

/** Whether a file is YAML by its name (`.yml`, `.yaml`). */
export function isYaml(file: string): boolean {
  return file.endsWith(".yml") || file.endsWith(".yaml");
}

/** What the names a key gives are, so a name that moved is read as the new one: a definition's, a skill's, a family's, a pattern of whom one speaks to, a window's. */
type Names = "definition" | "skill" | "family" | "pattern" | "window" | undefined;

/** What a key of a folder's file takes. */
type Takes =
  | { readonly type: "truth" }
  /** One line of prose, which a lead reads when it chooses whom to hand a task (`description`). */
  | { readonly type: "line" }
  /** One name as a quoted word, or `~`; `rule` holds it to the form a folder's name takes. */
  | { readonly type: "name"; readonly rule?: RegExp; readonly names?: "definition" }
  | { readonly type: "state"; readonly states: readonly string[] }
  /** What its setting takes, by the setting's own declaration. */
  | { readonly type: "setting"; readonly def: SettingDef }
  | { readonly type: "count"; readonly least: number; readonly none: boolean }
  /** A mapping of names to states; `"*"` takes `every`, and a mapping whose `every` is empty takes no `"*"`. `names` says what its names are, so a name that moved is read as the new one. */
  | { readonly type: "entries"; readonly states: readonly string[]; readonly every: readonly string[]; readonly names?: Names }
  /** A mapping of keys of its own (`limits`, `reply`). */
  | { readonly type: "keys"; readonly keys: Readonly<Record<string, Takes>> }
  /** Each tool's own settings, by the tool (`tools.yml`'s `settings`). */
  | { readonly type: "own" }
  /** Free text, as a profile's name is: one that is no text is said, a blank one is no value. */
  | { readonly type: "text" };

/** What a key's setting takes, by its path under `agents.<definition>` (`limits.calls`), from the declarations of the settings. */
const DECLARED: ReadonlyMap<string, SettingDef> = new Map(
  [...Object.values(AGENTS), ...Object.values(CALLS)].flatMap((def): [string, SettingDef][] => (def.key.startsWith("agents.<definition>.") ? [[def.key.slice("agents.<definition>.".length), def]] : [])),
);

function setting(path: string): Takes {
  const def = DECLARED.get(path);
  if (def === undefined) throw new Error(`No setting is declared for agents.<definition>.${path}.`);
  return { type: "setting", def };
}

export const LIMITS = ["calls", "tokensIn", "tokensOut", "seconds", "callTokensIn", "callTokensOut", "callSeconds", "toolRounds", "toolsPerAnswer", "toolsAtOnce", "messages"] as const;
export const SAMPLING = ["temperature", "topP", "topK", "frequencyPenalty", "presencePenalty", "repetitionPenalty"] as const;
const YES_NO = ["yes", "no"] as const;
const ON_OFF = ["on", "off"] as const;
const GIVEN_STATES = ["on", "off", "first", "at-hand", "first-at-hand"] as const;

const CONFIG: Readonly<Record<string, Takes>> = {
  connection: setting("connection"),
  model: setting("model"),
  effort: setting("effort"),
  sampling: { type: "keys", keys: Object.fromEntries(SAMPLING.map((key) => [key, setting(`sampling.${key}`)])) },
  cacheRetention: setting("cacheRetention"),
  deferred: setting("deferred"),
  toolsAs: { type: "state", states: ["auto", "native", "text"] },
  limits: { type: "keys", keys: Object.fromEntries(LIMITS.map((key) => [key, setting(`limits.${key}`)])) },
  jobs: { type: "keys", keys: { atOnce: setting("jobs.atOnce") } },
};

/** The keys each file takes at its top, which each of its sections takes too (section 2.1). */
const KEYS: Readonly<Record<FolderFileKind, Readonly<Record<string, Takes>>>> = {
  agent: {
    description: { type: "line" },
    tier: { type: "name", rule: NAME },
    lane: { type: "name", rule: NAME },
    standing: { type: "truth" },
    hearsAtWork: setting("hearsAtWork"),
    writer: { type: "name", names: "definition" },
    enabled: { type: "truth" },
  },
  config: CONFIG,
  tools: {
    // A tool's name is kept as written: only where a run's tools are known is a name no tool has read as an old one (`Registry`).
    tools: { type: "entries", states: ["held", "reach", "off"], every: ["reach", "off"] },
    // `families` takes no `"*"`: a tool stands by its own entry, then its family's, then `tools."*"`.
    families: { type: "entries", states: ["reach", "out"], every: [], names: "family" },
    settings: { type: "own" },
  },
  skills: { skills: { type: "entries", states: SKILL_MODES, every: SKILL_MODES, names: "skill" } },
  permissions: {
    speak: { type: "entries", states: YES_NO, every: YES_NO, names: "pattern" },
    start: { type: "entries", states: YES_NO, every: YES_NO, names: "definition" },
    windows: { type: "entries", states: ["read", "write", "lent"], every: ["read", "write", "lent"], names: "window" },
    reply: { type: "keys", keys: { mend: { type: "state", states: ["yes", "no", "lent"] }, release: { type: "state", states: YES_NO } } },
    sessions: { type: "keys", keys: { read: { type: "state", states: ["yes", "no", "own-table"] }, pause: { type: "state", states: ["yes", "no", "own-table"] }, stop: { type: "state", states: ["yes", "no", "own-table"] }, tidy: { type: "state", states: YES_NO } } },
    records: { type: "keys", keys: { world: { type: "state", states: [...YES_NO, "merge"] }, story: { type: "state", states: YES_NO }, cast: { type: "state", states: ["yes", "no", "own", "perceive"] } } },
    // 4.106: whether it may draw pictures (`picture_draw`), and send one with the reply; absent, it may not, and is neither handed the tool nor finds it.
    draw: { type: "state", states: ["no", "yes", "reply"] },
  },
  context: {
    prompt: { type: "entries", states: ON_OFF, every: ON_OFF },
    reads: { type: "entries", states: ON_OFF, every: ON_OFF },
    opening: { type: "entries", states: ON_OFF, every: ON_OFF },
    given: { type: "entries", states: GIVEN_STATES, every: GIVEN_STATES },
    pins: { type: "entries", states: ON_OFF, every: ON_OFF },
    sizes: {
      type: "keys",
      keys: {
        thinkingCrosses: setting("sizes.thinkingCrosses"),
        tellTokens: setting("sizes.tellTokens"),
        tellAtSceneEnd: setting("sizes.tellAtSceneEnd"),
        compactAtCloseTokens: setting("sizes.compactAtCloseTokens"),
        compactAtWorkTokens: setting("sizes.compactAtWorkTokens"),
      },
    },
  },
};

/** What a section of `config.yml` takes beside its file's keys: the profile it runs on (section 3.2), and, for a purpose, the one for the people of a table that carries much. */
const SECTION_CONFIG: Readonly<Record<string, Takes>> = { ...CONFIG, profile: setting("jobs.profile") };
const PURPOSE_CONFIG: Readonly<Record<string, Takes>> = { ...SECTION_CONFIG, weightyProfile: { type: "name" } };

/** The keys of a profile's folder's files (`4.01-definitions.md`, section 3.2): a row's `config.yml` takes `connection`, `model` and `effort` as a profile's row takes them, and no section; `profile.yml` takes the profile's `name`. */
export const PROFILE_FILES = {
  config: { name: "config.yml", keys: { connection: { type: "setting", def: PROFILES.connection }, model: { type: "setting", def: PROFILES.model }, effort: { type: "setting", def: PROFILES.effort } } },
  profile: { name: "profile.yml", keys: { name: { type: "text" } } },
} as const satisfies Record<string, { name: string; keys: Readonly<Record<string, Takes>> }>;

/** The keys at a file's top that hold its sections, each `<top>.<name>`. */
const SECTIONS = ["as", "for", "playing", "session"] as const;

/** The keys a file's section of this kind takes (`as.job`, `for.table`, `playing.user`, `session.<key>`). */
function sectionKeys(kind: FolderFileKind, top: (typeof SECTIONS)[number]): Readonly<Record<string, Takes>> {
  if (kind !== "config") return KEYS[kind];
  return top === "for" ? PURPOSE_CONFIG : SECTION_CONFIG;
}

/** The keys at its top of the file of each kind, in the order a problem names them. */
export function keysOf(kind: FolderFileKind): readonly string[] {
  return Object.keys(KEYS[kind]);
}

// ---------------------------------------------------------------- the files as read

/** A value as a file writes it, `~` as null, at its line. */
export interface Written {
  readonly value: JsonValue;
  readonly line: number | undefined;
}

/** An entry of a mapping of names to states as a file writes it: its state, the entry it is laid before, and its line. */
export interface WrittenEntry {
  readonly state: string;
  readonly before?: string;
  readonly line: number | undefined;
}

/** What one section of a file sets: its general keys (`""`), or a section's. */
export interface SectionKeys {
  /** Each key it sets, by its path within the section (`effort`, `limits.calls`, `sizes.tellTokens`). */
  readonly keys: Map<string, Written>;
  /** Each mapping it sets to `~` whole (`limits`, `skills`, `tools`; one tool's settings as `settings.<tool>`), by its path: what the user's farther levels set of it is taken back. */
  readonly back: Map<string, Written>;
  /** Each mapping of names to states, by its path, its entries in the order written. */
  readonly entries: Map<string, Map<string, WrittenEntry>>;
  /** A tool's own settings (`settings`), by the tool. */
  readonly own: Map<string, Map<string, Written>>;
}

/** One YAML file of an agent's folder as read: its general keys and each section, by the section's name (`""`, `as.job`, `for.take-in`, `playing.user`, `session.<key>`). */
export interface FolderFile {
  readonly kind: FolderFileKind;
  readonly path: string;
  readonly level: LayerLevel;
  readonly sections: ReadonlyMap<string, SectionKeys>;
  /** Each tool and family of tools its mappings name (`tools.yml`), at its line: what is checked against the tools a run is given, which a read of the files does not know. */
  readonly tools: readonly { name: string; what: "tool" | "family"; mapping: string; line: number | undefined }[];
}

export function emptySection(): SectionKeys {
  return { keys: new Map(), back: new Map(), entries: new Map(), own: new Map() };
}

/** What a file is read against: whether it is in a folder for many agents, the names that moved, and the skills and the agents a key may name. */
export interface FolderReadContext {
  readonly shared: boolean;
  readonly moves: Moves;
  readonly skills: Pick<ReadonlySet<string>, "has">;
  readonly agents: Pick<ReadonlySet<string>, "has">;
}

// ---------------------------------------------------------------- the words of its problems

/** A key's path as a problem names it: dotted, a part that is not one word in quotes (`given."story:brief"`). */
export function pathText(path: readonly string[]): string {
  return path.map((part) => (/^[A-Za-z0-9_-]+$/.test(part) ? part : JSON.stringify(part))).join(".");
}

/** A value as a problem names it: as a file writes it, `~` for none. */
function shown(value: JsonValue | undefined): string {
  return value === null || value === undefined ? "~" : valueWords(value);
}

/** Names joined as a sentence lists them: `a, b and c`, or with `or` before the last. */
function listed(names: readonly string[], last: "and" | "or"): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1) ?? ""}`;
}

const states = (all: readonly string[]): string => listed(all.map((state) => JSON.stringify(state)), "or");
const keys = (all: readonly string[]): string => listed(all.map((key) => `\`${key}\``), "and");

/** The sentence of a missing description, as the header's reader has it. */
export const NEEDS_DESCRIPTION = "It needs a description: one line on what the agent is for, which is what a lead reads when it chooses whom to hand a task.";

const WORDS = {
  noMapping: (file: string) => `\`${file}\` holds keys, each \`name: value\` on a line of its own or nested under one. As written, none of it is read.`,
  noKey: (path: string, file: string, parent: string | undefined, takes: readonly string[]) => `\`${path}\` is no key of \`${file}\`: ${parent === undefined ? "at its top" : `under \`${parent}\``} it takes ${keys(takes)}. It is left out.`,
  state: (path: string, all: readonly string[], value: JsonValue | undefined) => `\`${path}\` is one of ${states(all)}, as a quoted word; ${shown(value)} is not, so it is left out.`,
  truth: (path: string, value: JsonValue | undefined) => `\`${path}\` is true or false; ${shown(value)} is neither, so it is left out.`,
  whole: (path: string, least: number, none: boolean, value: JsonValue | undefined) => `\`${path}\` is a whole number of ${least} or more${none ? ", or `~` for none" : ""}; ${shown(value)} is not, so it is left out.`,
  number: (path: string, bound: string, value: JsonValue | undefined) => `\`${path}\` is a number${bound}, or \`~\` for none; ${shown(value)} is not, so it is left out.`,
  name: (path: string, value: JsonValue | undefined) => `\`${path}\` is one name, as a quoted word, or \`~\`; ${shown(value)} is not, so it is left out.`,
  maps: (path: string) => `\`${path}\` maps each name to its state, one \`name: "state"\` line each. As written it is left out.`,
  form: (path: string) => `\`${path}\` is a state as a quoted word, or \`{ state: "on", before: <name> }\`. As written it is left out.`,
  section: (section: string, file: string) => `\`${section}\` is no section of \`${file}\`. Its sections are \`as.<way>\` (session, helper, fork, job, job-helper, reader or talk), \`for.<purpose>\` and \`playing.user\`${file === "config.yml" ? ", and `session.<key>` in `config.yml` alone" : ""}. It is left out.`,
  agentSection: (section: string) => `\`agent.yml\` takes no sections: what kind of agent this is does not change with how it is run. \`${section}\` is left out.`,
  sharedKey: (key: string) => `\`${key}\` is read from an agent's own folder alone, since it says which shared folders are that agent's. Here it is left out.`,
  nothing: (mapping: string, name: string, what: string) => `\`${mapping}\` names ${name}, and there is no ${what} of that name. It is left out.`,
  holdsKeys: (path: string) => `\`${path}\` holds keys of its own, each on a line under it. As written it is left out.`,
  unnamed: (mapping: string) => `\`${mapping}\` has an entry with no name. It is left out.`,
};

/** The sentence of a `tools` entry that names code mode where the owner has not switched it on (4.96), `state` where it stands. */
export function codemodeNotOn(mapping: string, name: string, state: "waiting" | "off"): string {
  return state === "waiting" ? `\`${mapping}\` names ${name}, which runs scripts the agent writes, and it is not switched on yet. It is left out until the owner of the server switches it on.` : `\`${mapping}\` names ${name}, which runs scripts the agent writes, and it is switched off. It is left out until the owner of the server switches it on.`;
}

/** The sentence of a `before:` that names no entry of its mapping. */
export function beforeNothing(name: string, mapping: string): string {
  return `\`before: ${name}\` names no entry of \`${mapping}\`, so this entry is laid in its own place.`;
}

/** The sentence of a markdown file in a folder for many agents. */
export function sharedMarkdown(folder: string, file: string): string {
  return `\`${folder}\` is a folder for many agents and holds YAML alone. \`${file}\` is not read.`;
}

/** The sentence of a part of an agent's folder that opens with a header. */
export function partHeader(file: string): string {
  return `\`${file}\` opens with a header between two \`---\` lines. A part of an agent's folder is prose alone, and what a header set is a key of the folder's YAML files. The header is not read.`;
}

/** The sentence of a `prompt` entry no level has a file for. */
export function promptNothing(name: string): string {
  return `\`prompt\` names ${name}, and no level has a \`${name}.md\` in this agent's folder. It is left out.`;
}

/** The sentence of a folder of keys that belongs to no agent. */
export function keysForNobody(folder: string): string {
  return `\`${folder}\` holds keys and belongs to no agent: no level has an \`agent.yml\`, an \`identity.md\`, a \`system-prompt.md\` or a whole file of that name. None of it is read.`;
}

/** The sentence of a YAML file in an agent's folder, or in a folder for many agents, that is none of the six. */
export function notAFolderFile(file: string): string {
  return `\`${file}\` is no file of an agent's folder: its YAML files are \`agent.yml\`, \`config.yml\`, \`tools.yml\`, \`skills.yml\`, \`permissions.yml\` and \`context.yml\`. It is not read.`;
}

/** The sentence of a file kept under a name that moved, where one of the new name stands at the same level. */
export function keptUnderOld(file: string, old: string, now: string, other: string): string {
  return `\`${file}\` is kept under ${old}, which is ${now} now, and \`${other}\` stands at the same level. This one is not read.`;
}

/** The sentence of a profile's folder that comes to the same name as another, said at the one not read. */
export function sameName(folder: string, name: string, other: string): string {
  return `\`${folder}\` is named ${name}, as \`${other}\` is. \`${other}\` is the one read, and this one is not.`;
}

/** What a number's setting declares it takes, as the number sentence says it: from its least to its most, either alone, or nothing. */
function boundOf(least: number | undefined, most: number | undefined): string {
  if (least !== undefined && most !== undefined) return ` from ${least} to ${most}`;
  if (least !== undefined) return ` of ${least} or more`;
  return most !== undefined ? ` of ${most} or less` : "";
}

/** The sentence of a key that names a tool, a family of tools, a skill or an agent there is none of. */
export function namesNothing(mapping: string, name: string, what: "tool" | "family of tools" | "skill" | "agent"): string {
  return WORDS.nothing(mapping, name, what);
}

// ---------------------------------------------------------------- the lines of its keys

/** The file's line of each key, by its path: found by reading the lines as written, each indented key under the one above it, the keys of a mapping written on one line (`{ a: x }`) at that line. A config file's problems are said at them too. */
export class KeyLines {
  readonly #at = new Map<string, number>();

  constructor(lines: readonly string[]) {
    const open: { indent: number; path: string[] }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i] ?? "";
      const trimmed = text.trimStart();
      if (trimmed === "" || trimmed.startsWith("#") || trimmed === "-" || trimmed.startsWith("- ")) continue;
      const indent = text.length - trimmed.length;
      const key = keyAt(trimmed);
      if (key === undefined) continue;
      while ((open.at(-1)?.indent ?? -1) >= indent) open.pop();
      const path = [...(open.at(-1)?.path ?? []), key.key];
      this.#set(path, i + 1);
      const rest = key.rest.trim();
      if (rest === "" || rest.startsWith("#")) open.push({ indent, path });
      else if (rest.startsWith("{")) this.#flow(lines, i, text.length - key.rest.length + (key.rest.length - key.rest.trimStart().length), path);
    }
  }

  #set(path: readonly string[], line: number): void {
    const key = JSON.stringify(path);
    if (!this.#at.has(key)) this.#at.set(key, line);
  }

  /** The keys of a mapping written in braces from column `at` of line `row`, onto the lines after it where it goes on, each at its own line. */
  #flow(lines: readonly string[], row: number, at: number, base: readonly string[]): void {
    const open: string[][] = [];
    let path: readonly string[] = base;
    let expectKey = false;
    let quote: string | undefined;
    for (let n = row; n < lines.length; n++) {
      const line = lines[n] ?? "";
      for (let i = n === row ? at : 0; i < line.length; i++) {
        const c = line.charAt(i);
        if (quote !== undefined) {
          if (quote === '"' && c === "\\") i++;
          else if (c === quote) quote = undefined;
          continue;
        }
        if (c === "#" && (i === 0 || /\s/.test(line.charAt(i - 1)))) break;
        if (c === "{") {
          open.push([...path]);
          expectKey = true;
          continue;
        }
        if (c === "}") {
          const closed = open.pop();
          if (open.length === 0) return;
          path = closed === undefined ? base : closed.slice(0, -1);
          expectKey = false;
          continue;
        }
        if (c === "," && open.length > 0) {
          path = open.at(-1) ?? base;
          expectKey = true;
          continue;
        }
        if (c === "[") {
          // A list inside: no key of it is a mapping's, and it is passed over to its close.
          let depth = 0;
          for (; i < line.length; i++) {
            const d = line.charAt(i);
            if (d === "[") depth++;
            else if (d === "]" && --depth === 0) break;
          }
          continue;
        }
        if (/\s/.test(c)) continue;
        if (!expectKey) {
          if (c === '"' || c === "'") quote = c;
          continue;
        }
        const key = keyAt(line.slice(i), true);
        if (key === undefined) {
          expectKey = false;
          continue;
        }
        const inner = [...(open.at(-1) ?? base), key.key];
        this.#set(inner, n + 1);
        path = inner;
        expectKey = false;
        i = line.length - key.rest.length - 1;
      }
    }
  }

  /** The line of a key, or of the nearest key above it whose line is known. */
  line(path: readonly string[]): number | undefined {
    for (let n = path.length; n > 0; n--) {
      const at = this.#at.get(JSON.stringify(path.slice(0, n)));
      if (at !== undefined) return at;
    }
    return undefined;
  }
}

/** The key a line or a mapping's entry starts with, quoted or plain, and what follows its colon. */
function keyAt(text: string, inFlow = false): { key: string; rest: string } | undefined {
  const first = text.charAt(0);
  if (first === '"' || first === "'") {
    let key = "";
    let i = 1;
    for (; i < text.length; i++) {
      const c = text.charAt(i);
      if (first === '"' && c === "\\") {
        key += text.charAt(i + 1);
        i++;
        continue;
      }
      if (c === first) {
        if (first === "'" && text.charAt(i + 1) === "'") {
          key += "'";
          i++;
          continue;
        }
        break;
      }
      key += c;
    }
    const colon = /^[ \t]*:(?=[ \t,}]|$)/.exec(text.slice(i + 1));
    return colon === null ? undefined : { key, rest: text.slice(i + 1 + colon[0].length) };
  }
  if (/^[[{\-?|>!&*%@`]/.test(first) && !(first === "-" && /^-[^ \t]/.test(text))) return undefined;
  const end = text.search(inFlow ? /:(?=[ \t,}]|$)|[,}]/ : /:(?=[ \t]|$)/);
  if (end <= 0 || text.charAt(end) !== ":") return undefined;
  const key = text.slice(0, end).trimEnd();
  return key === "" ? undefined : { key, rest: text.slice(end + 1) };
}

// ---------------------------------------------------------------- the reader

/** What a value is, as one of a mapping's entries is written: a state, or `{ state, before }`. */
function entryOf(value: unknown): { state: unknown; before?: string } | undefined {
  if (typeof value === "string") return { state: value };
  if (!isMapping(value) || !Object.hasOwn(value, "state") || Object.keys(value).some((key) => key !== "state" && key !== "before")) return undefined;
  const before = value["before"];
  if (before !== undefined && (typeof before !== "string" || before.trim() === "")) return undefined;
  return { state: value["state"], ...(typeof before === "string" ? { before: before.trim() } : {}) };
}

/** Whether a name is a pattern (`@character:*`), not one name or `"*"`. */
export function isPattern(name: string): boolean {
  return name !== EVERY && name.includes("*");
}

/**
 * One YAML file of an agent's folder (`<kind>.yml`), read with the keys of section 2.1 exactly: its
 * general keys and each section, with every problem at its line. A name a key gives that moved is
 * read as the new one; a skill, an agent or a writer named that is none is left out and said. With
 * `alone`, a file of those keys alone and of no section, by that name (a profile's `config.yml` or
 * `profile.yml`, `PROFILE_FILES`): a section written there is a key the file does not take.
 */
export function readFolderFile(file: FileText, kind: FolderFileKind, ctx: FolderReadContext, alone?: { readonly name: string; readonly keys: Readonly<Record<string, Takes>> }): { read: FolderFile; problems: Problem[] } {
  const name = alone?.name ?? `${kind}.yml`;
  const at: At = { path: file.path, level: file.level };
  const sections = new Map<string, SectionKeys>();
  const tools: FolderFile["tools"][number][] = [];
  const read: FolderFile = { kind, path: file.path, level: file.level, sections, tools };
  const problems: Problem[] = [];
  const lines = normalized(file.text).split("\n");
  const parsed = parseYaml(lines, 1, at, name);
  if ("problem" in parsed) return { read, problems: [parsed.problem] };
  if (parsed.value === null || parsed.value === undefined) return { read, problems };
  if (!isMapping(parsed.value)) return { read, problems: [problemAt(at, 1, WORDS.noMapping(name))] };
  const index = new KeyLines(lines);
  const say = (path: readonly string[], message: string): void => {
    problems.push(problemAt(at, index.line(path), message));
  };
  const { moves } = ctx;
  const moved = (names: Names, one: string): string =>
    names === "definition" ? moves.definition(one) : names === "skill" ? moves.skill(one) : names === "family" ? moves.family(one) : names === "pattern" ? moves.pattern(one) : names === "window" ? moves.window(one) : one;

  /** One key's value, `full` its path in the file and `own` its path within its section. */
  const value = (full: readonly string[], own: readonly string[], given: unknown, takes: Takes, into: SectionKeys): void => {
    const path = pathText(full);
    const key = own.join(".");
    const line = index.line(full);
    const set = (v: JsonValue): void => {
      into.keys.set(key, { value: v, line });
    };
    switch (takes.type) {
      case "truth":
        if (typeof given === "boolean") set(given);
        else say(full, WORDS.truth(path, given as JsonValue));
        return;
      case "line":
        if (typeof given === "string" && given.trim() !== "") set(given.trim());
        else say(full, NEEDS_DESCRIPTION);
        return;
      case "name": {
        if (given === null) return set(null);
        const one = typeof given === "string" ? given.trim() : "";
        if (one === "" || (takes.rule !== undefined && !takes.rule.test(one))) return say(full, WORDS.name(path, given as JsonValue));
        const named = moved(takes.names, one);
        if (takes.names === "definition" && !ctx.agents.has(named)) return say(full, WORDS.nothing(path, named, "agent"));
        return set(named);
      }
      case "state":
        if (typeof given === "string" && takes.states.includes(given)) set(given);
        else say(full, WORDS.state(path, takes.states, given as JsonValue));
        return;
      case "setting": {
        const checked = checkSettingValue(takes.def, given as JsonValue);
        if (checked.ok) return set(checked.value);
        const t = takes.def.takes;
        if (t.type === "whole") return say(full, WORDS.whole(path, t.least, takes.def.orNone === true, given as JsonValue));
        if (t.type === "number") return say(full, WORDS.number(path, boundOf(t.least, t.most), given as JsonValue));
        if (t.type === "oneOf") return say(full, WORDS.state(path, t.values, given as JsonValue));
        if (t.type === "yesNo") return say(full, WORDS.truth(path, given as JsonValue));
        return say(full, WORDS.name(path, given as JsonValue));
      }
      case "count":
        if ((given === null && takes.none) || (typeof given === "number" && Number.isInteger(given) && given >= takes.least)) set(given);
        else say(full, WORDS.whole(path, takes.least, takes.none, given as JsonValue));
        return;
      case "entries": {
        if (given === null) {
          into.back.set(key, { value: null, line });
          return;
        }
        if (!isMapping(given)) return say(full, WORDS.maps(path));
        const entries = into.entries.get(key) ?? new Map<string, WrittenEntry>();
        into.entries.set(key, entries);
        for (const [written, raw] of Object.entries(given)) {
          const trimmed = written.trim();
          const entryPath = [...full, written];
          if (trimmed === "") {
            say(entryPath, WORDS.unnamed(path));
            continue;
          }
          const entryLine = index.line(entryPath);
          const entry = entryOf(raw);
          if (entry === undefined) {
            say(entryPath, WORDS.form(pathText(entryPath)));
            continue;
          }
          // A mapping that takes no `"*"` (`families`) says one written there names nothing, as it names no family of tools.
          if (trimmed === EVERY && takes.every.length === 0) {
            say(entryPath, WORDS.nothing(path, JSON.stringify(EVERY), "family of tools"));
            continue;
          }
          const allowed = trimmed === EVERY ? takes.every : takes.states;
          if (typeof entry.state !== "string" || !allowed.includes(entry.state)) {
            say(entryPath, WORDS.state(pathText(entryPath), allowed, entry.state as JsonValue));
            continue;
          }
          const named = trimmed === EVERY || (isPattern(trimmed) && takes.names !== "pattern") ? trimmed : moved(takes.names, trimmed);
          if (named !== EVERY && takes.names === "skill" && !ctx.skills.has(named)) {
            say(entryPath, WORDS.nothing(path, named, "skill"));
            continue;
          }
          if (named !== EVERY && takes.names === "definition" && !isPattern(named) && !ctx.agents.has(named)) {
            say(entryPath, WORDS.nothing(path, named, "agent"));
            continue;
          }
          if (named !== EVERY && kind === "tools" && !isPattern(named)) tools.push({ name: named, what: takes.names === "family" ? "family" : "tool", mapping: path, line: entryLine });
          entries.set(named, { state: entry.state, ...(entry.before !== undefined ? { before: entry.before } : {}), line: entryLine });
        }
        return;
      }
      case "keys": {
        if (given === null) {
          into.back.set(key, { value: null, line });
          return;
        }
        if (!isMapping(given)) return say(full, WORDS.holdsKeys(path));
        for (const [sub, inner] of Object.entries(given)) {
          const of = takes.keys[sub];
          if (of === undefined) say([...full, sub], WORDS.noKey(pathText([...full, sub]), name, path, Object.keys(takes.keys)));
          else value([...full, sub], [...own, sub], inner, of, into);
        }
        return;
      }
      case "text":
        if (typeof given === "string") {
          if (given.trim() !== "") set(given.trim());
        } else if (given !== null) say(full, WORDS.name(path, given as JsonValue));
        return;
      case "own": {
        if (given === null) {
          into.back.set(key, { value: null, line });
          return;
        }
        if (!isMapping(given)) return say(full, WORDS.holdsKeys(path));
        for (const [tool, settings] of Object.entries(given)) {
          const toolPath = [...full, tool];
          // A tool named here is checked against the tools a run is given, as one named under `tools` is.
          tools.push({ name: tool, what: "tool", mapping: path, line: index.line(toolPath) });
          // One tool's own settings set to `~` take back what the user's farther levels set of them.
          if (settings === null) {
            into.back.set(`${key}.${tool}`, { value: null, line: index.line(toolPath) });
            continue;
          }
          if (!isMapping(settings)) {
            say(toolPath, WORDS.holdsKeys(pathText(toolPath)));
            continue;
          }
          const kept = into.own.get(tool) ?? new Map<string, Written>();
          into.own.set(tool, kept);
          for (const [sub, inner] of Object.entries(settings)) kept.set(sub, { value: inner as JsonValue, line: index.line([...toolPath, sub]) });
        }
        return;
      }
    }
  };

  /** The keys of one section, or of the file's top (`section` empty). */
  const section = (prefix: readonly string[], given: Record<string, unknown>, takes: Readonly<Record<string, Takes>>, into: SectionKeys): void => {
    for (const [key, inner] of Object.entries(given)) {
      const full = [...prefix, key];
      if (prefix.length === 0 && alone === undefined && (SECTIONS as readonly string[]).includes(key)) continue;
      const of = takes[key];
      if (of === undefined) {
        say(full, WORDS.noKey(pathText(full), name, prefix.length === 0 ? undefined : pathText(prefix), Object.keys(takes)));
        continue;
      }
      if (ctx.shared && kind === "agent" && (key === "tier" || key === "lane")) {
        say(full, WORDS.sharedKey(key));
        continue;
      }
      value(full, [key], inner, of, into);
    }
  };

  const general = emptySection();
  sections.set("", general);
  section([], parsed.value, alone?.keys ?? KEYS[kind], general);
  for (const top of alone === undefined ? SECTIONS : []) {
    if (!Object.hasOwn(parsed.value, top)) continue;
    const given = parsed.value[top];
    if (kind === "agent") {
      for (const inner of isMapping(given) ? Object.keys(given) : [""]) say(inner === "" ? [top] : [top, inner], WORDS.agentSection(pathText(inner === "" ? [top] : [top, inner])));
      continue;
    }
    // `session.<key>` is a section of `config.yml` alone: in another file `session` is said as no section, whatever it holds.
    if (top === "session" && kind !== "config") {
      for (const inner of isMapping(given) ? Object.keys(given) : [""]) say(inner === "" ? [top] : [top, inner], WORDS.section(pathText(inner === "" ? [top] : [top, inner]), name));
      continue;
    }
    if (!isMapping(given)) {
      say([top], WORDS.holdsKeys(top));
      continue;
    }
    for (const [sub, inner] of Object.entries(given)) {
      const taken = top === "for" ? sub.trim() !== "" : top === "as" ? (WAYS as readonly string[]).includes(sub) : top === "playing" ? sub === "user" : sub.trim() !== "";
      if (!taken) {
        say([top, sub], WORDS.section(pathText([top, sub]), name));
        continue;
      }
      if (!isMapping(inner)) {
        say([top, sub], WORDS.holdsKeys(pathText([top, sub])));
        continue;
      }
      const into = sections.get(`${top}.${sub}`) ?? emptySection();
      sections.set(`${top}.${sub}`, into);
      section([top, sub], inner, sectionKeys(kind, top), into);
    }
  }
  return { read, problems };
}
