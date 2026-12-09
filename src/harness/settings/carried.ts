// The per-agent keys of a config file, which no level's config file is read for any longer
// (`4.01-definitions.md`, section 8.1): `agents.<definition>.*`, a profile's table
// (`profiles.<profile>.<selector>.*`) and a session's profile (`standing.<key>.profile`). What an
// agent runs on is kept in its own files and in the profiles' folders now; the host carries each
// level's keys there and says which it carried (`FilesPort.carried`). A key a level's file sets that
// no record holds at that level with the value the file holds now is reported: logged, and, but at
// the shipped level, whose file is the host's to mend, a problem of the file at the key's line, which
// says where the key lives now. A carried key is neither. Where a key now lives is its setting's own
// declaration (`SettingDef.file`); a name that moved is the new name there, the key as he wrote it.
// A key with no single place now is said with why: a whole entry of settings written as no mapping
// (an agent's whole `agents.<name>`, a mapping whose keys went to more than one place), which names no
// one setting, or a key that never was a setting.

import type { CarriedKey, FileProblem, JsonObject, JsonValue, LayerLevel, Log, Scope, SettingDef, UserScope } from "../../contract";
import type { Guidance } from "../../files/api";
import { ALL_FOLDER, KeyLines, LANE_FOLDER, TIER_FOLDER } from "../../files/folder";
import type { Moves } from "../../files/moved";
import { AGENTS } from "./agents";
import { valueWords } from "./check";
import { CALLS } from "./calls";
import { DEFINITION, isNamed, KEY, PROFILE, SELECTOR } from "./entry";
import { type LevelConfig, settingLevels, type SettingsHost } from "./index";
import { PROFILES } from "./profiles";
import { STANDING } from "./standing";

/** The sections of a config file whose keys are no longer read. */
const ROOTS = ["agents", "profiles", "standing"] as const;

/** Each setting that now lives in an agent's files or a profile's folder, by the parts of its key. */
const DECLARED: readonly { parts: readonly string[]; file: NonNullable<SettingDef["file"]> }[] = ([...Object.values(AGENTS), ...Object.values(CALLS), ...Object.values(PROFILES), ...Object.values(STANDING)] as readonly SettingDef[]).flatMap((def) => (def.file === undefined ? [] : [{ parts: def.key.split("."), file: def.file }]));

const WORDS = {
  agent: (key: string, place: string, file: string) => `\`${key}\` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is \`${place}\` in \`${file}\`, at this level.`,
  profile: (key: string, field: string, folder: string) => `\`${key}\` is set here, where it is no longer read. A profile is a folder now, under \`.profiles/\` at your own level: this is \`${field}\` in its \`${folder}/config.yml\`.`,
  entry: (key: string, value: string) => `\`${key}\` is set here, where it is no longer read. Written as ${value} it names no one setting, so it has no place in the agents' own files or in a profile's folder.`,
  never: (key: string) => `\`${key}\` is set here, where it is no longer read, and it never was a setting.`,
  log: "A config file sets a key where it is no longer read.",
};

/** A key of a config file that is no longer read and no record holds: its level, its file and line, the key as written, its value, and where it lives now where it has one place; else why it has none. */
export interface Unread {
  readonly level: LayerLevel;
  readonly file: string;
  readonly line?: number;
  readonly key: readonly string[];
  readonly value: JsonValue;
  /** Its file under the agents' folder (`co-gm/config.yml`, `_all/config.yml`) and its key there with its section; for a profile's row, the profile, its row's folder's `config.yml` and the field. */
  readonly now?: { readonly file: string; readonly key: string; readonly profile?: string };
  /** Where it has no place: `entry`, a whole entry of settings written as no mapping (an agent's, `agents`, `jobs`, a profile's, a row, a session's), which names no one setting; `never`, a key that never was a setting. */
  readonly none?: "entry" | "never";
}

function isMapping(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a declared key's parts match a written path, whole or as its start. */
function matches(parts: readonly string[], path: readonly string[]): boolean {
  return path.every((part, i) => i < parts.length && (isNamed(parts[i]) || parts[i] === part));
}

/** A standing session's key as it is now: one that is a definition's name (`gm`), where that name moved, the new one; one that names who it plays (`character:<id>`) as it is. */
export function movedSession(key: string, moves: Pick<Moves, "definition">): string {
  return key.includes(":") ? key : moves.definition(key);
}

/** The folder of a profile's row, from its selector as a profile's table wrote it. */
function folderOf(selector: string, moves: Pick<Moves, "definition">): string {
  if (selector === "*") return ALL_FOLDER;
  if (selector.startsWith("lane:")) return `${LANE_FOLDER}${selector.slice("lane:".length)}`;
  if (selector.startsWith("tier:")) return `${TIER_FOLDER}${selector.slice("tier:".length)}`;
  return moves.definition(selector);
}

/** Where a key, or a mapping of keys, written at `path` lives now: `parts` the declared key's (or the mapping's keys'), `key` its key in its file, whose named parts the written names fill. */
function placeOf(parts: readonly string[], file: NonNullable<SettingDef["file"]>, key: readonly string[], path: readonly string[], moves: Moves): Unread["now"] {
  const names = new Map<string, string>();
  parts.forEach((part, i) => {
    const written = path[i];
    if (isNamed(part) && written !== undefined) names.set(part, part === KEY ? movedSession(written, moves) : written);
  });
  const filled = key.map((part) => names.get(part) ?? part).join(".");
  if (file.file === "profile") return { profile: names.get(PROFILE) ?? "", file: `${folderOf(names.get(SELECTOR) ?? "*", moves)}/config.yml`, key: filled };
  const definition = names.get(DEFINITION);
  return { file: `${definition === undefined ? ALL_FOLDER : moves.definition(definition)}/${file.file}`, key: filled };
}

/** Whether a record holds `value` at `path` of `level`: one of the path or a mapping above it that holds the same, or, for a mapping, each of its keys so held. */
function carriedAt(records: readonly CarriedKey[], level: LayerLevel, path: readonly string[], value: JsonValue): boolean {
  const held = records.some((record) => {
    if (record.level !== level || record.key.length > path.length || !record.key.every((part, i) => part === path[i])) return false;
    let at: JsonValue | undefined = record.value;
    for (const part of path.slice(record.key.length)) at = isMapping(at) && Object.hasOwn(at, part) ? at[part] : undefined;
    return at !== undefined && Bun.deepEquals(at, value);
  });
  if (held) return true;
  return isMapping(value) && Object.keys(value).length > 0 && Object.entries(value).every(([key, inner]) => carriedAt(records, level, [...path, key], inner));
}

/** Each per-agent key the levels' config files set that no record holds at its level with the value it has now, by level, in the order the files write them. */
export function unreadKeys(levels: readonly LevelConfig[], carried: readonly CarriedKey[], moves: Moves): Unread[] {
  const out: Unread[] = [];
  for (const level of levels) {
    const lines = new KeyLines(level.lines);
    const unit = (path: readonly string[], value: JsonValue, now: Unread["now"], none?: Unread["none"]): void => {
      if (carriedAt(carried, level.level, path, value)) return;
      const line = lines.line(path);
      out.push({ level: level.level, file: level.path, ...(line !== undefined ? { line } : {}), key: path, value, ...(now !== undefined ? { now } : none !== undefined ? { none } : {}) });
    };
    const walk = (path: readonly string[], value: JsonValue): void => {
      const exact = DECLARED.find((one) => one.parts.length === path.length && matches(one.parts, path));
      if (exact !== undefined) return unit(path, value, placeOf(exact.parts, exact.file, exact.file.key.split("."), path, moves));
      const under = DECLARED.filter((one) => one.parts.length > path.length && matches(one.parts, path));
      if (under.length > 0 && isMapping(value)) {
        for (const [key, inner] of Object.entries(value)) walk([...path, key], inner);
        return;
      }
      if (under.length === 0) return unit(path, value, undefined, "never");
      // A mapping of keys whose keys all went to one mapping of one file (`limits`, `sampling`) is taken back there whole by its `~`.
      const stems = under.map((one) => {
        const tail = one.parts.slice(path.length);
        const key = one.file.key.split(".");
        const fits = tail.length < key.length && tail.every((part, i) => key[key.length - tail.length + i] === part);
        return fits ? { file: one.file, stem: key.slice(0, key.length - tail.length) } : undefined;
      });
      const first = stems[0];
      const one = value === null && first !== undefined && !first.stem.some(isNamed) && stems.every((s) => s !== undefined && s.file.file === first.file.file && s.stem.join(".") === first.stem.join("."));
      if (one && under[0] !== undefined) return unit(path, value, placeOf(under[0].parts, first.file, first.stem, path, moves));
      unit(path, value, undefined, "entry");
    };
    for (const root of ROOTS) {
      const value = level.config[root];
      if (value !== undefined) walk([root], value);
    }
  }
  return out;
}

/** An unread key as the Files page shows it: at its file and line, saying where it lives now, or why it has no place. None at the shipped level, whose file is the host's to mend. */
export function unreadProblem(one: Unread): FileProblem | undefined {
  if (one.level === "shipped") return undefined;
  const key = one.key.join(".");
  const message =
    one.now === undefined ? (one.none === "never" ? WORDS.never(key) : WORDS.entry(key, one.value === null ? "~" : valueWords(one.value))) : one.now.profile !== undefined ? WORDS.profile(key, one.now.key, one.now.file.slice(0, -"/config.yml".length)) : WORDS.agent(key, one.now.key, one.now.file);
  return { path: one.file, level: one.level, ...(one.line !== undefined ? { line: one.line } : {}), message };
}

/** The unread keys each log was told of, by file and key: each is said once to a log, not at every read of the settings. */
const said = new WeakMap<Log, Set<string>>();

/** Each unread key not yet told to `log`, logged once with its key as written, its value, its file and where it lives now. */
export function logUnread(log: Log, unread: readonly Unread[]): void {
  let told = said.get(log);
  if (told === undefined) said.set(log, (told = new Set()));
  for (const one of unread) {
    const key = `${one.level}\n${one.file}\n${one.key.join(".")}`;
    if (told.has(key)) continue;
    told.add(key);
    log.warn(WORDS.log, { setting: one.key.join("."), value: one.value, file: one.file, ...(one.now !== undefined ? { now: one.now } : {}) });
  }
}

/** The unread keys of a scope's config files, by what its host carried. */
export async function unreadOf(guidance: Guidance, host: Pick<SettingsHost, "files" | "log">, scope: Scope | UserScope): Promise<Unread[]> {
  const [levels, carried, moves] = await Promise.all([settingLevels(guidance, host, scope), host.files.carried?.(scope) ?? [], guidance.moved()]);
  return unreadKeys(levels, carried, moves);
}

/** The problems of a scope's config files: each key a level sets where it is no longer read, and no record holds. */
export async function unreadProblems(guidance: Guidance, host: Pick<SettingsHost, "files" | "log">, scope: Scope | UserScope): Promise<FileProblem[]> {
  return (await unreadOf(guidance, host, scope)).flatMap((one) => unreadProblem(one) ?? []);
}
