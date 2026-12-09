// The per-agent keys of a config file, which no level's config file is read for any longer
// (`4.01-definitions.md`, section 8.1): `agents.<definition>.*`, a profile's table
// (`profiles.<profile>.<selector>.*`) and a session's profile (`standing.<key>.profile`). What an
// agent runs on is kept in its own files and in the profiles' folders now; the host carries each
// level's keys there by this list (`DefinitionsApi.unread`) and says which it carried
// (`FilesPort.carried`). A key a level's file sets that no record holds at that level with the value
// the file holds now is reported: logged once, and, but at the shipped level, whose file is the
// host's to mend, a problem of the file at the key's line, which says where the key lives now. A
// carried key is neither.
//
// Where a key now lives is its setting's own declaration (`SettingDef.file`); a name that moved is
// the new name there, the key as he wrote it. A key is carried as what it means today, `~` among
// them. A mapping written as no mapping took back what the farther levels set under it, and its
// places are what does so in the files, each `~`: a mapping of one file whole (`limits`,
// `sampling`), else each setting under it (`as.job.profile` and `jobs.atOnce` for an agent's
// `jobs`); `agents` and `standing` themselves, each key the farther levels set under them. A whole
// agent's model and effort have no such form, since `~` means another thing for each: said so.
// A key has no place where it was never read: at a level its setting is not read from; a key no
// level's config file was ever read for, the agents' own files alone holding it; a profile for the
// lead's own session, which no lead ran on; a key that never was a setting; and a profile's table or
// row written as no mapping, which takes nothing back, its table being read from his own level's
// file alone.

import type { CarriedKey, FileProblem, JsonObject, JsonValue, LayerLevel, Log, Scope, SettingDef, UnreadKey, UserScope } from "../../contract";
import type { Guidance } from "../../files/api";
import { ALL_FOLDER, KeyLines, LANE_FOLDER, TIER_FOLDER } from "../../files/folder";
import type { Moves } from "../../files/moved";
import { AGENTS } from "./agents";
import { checkSettingValue, valueWords } from "./check";
import { CALLS } from "./calls";
import { DEFINITION, isNamed, KEY, PROFILE, SELECTOR, type SettingEntry, type SettingWords } from "./entry";
import { type LevelConfig, settingLevels, settingsFrom, type SettingsHost } from "./index";
import { JOBS } from "./jobs";
import { PROFILES } from "./profiles";
import { STANDING } from "./standing";

/** The sections of a config file whose keys are no longer read. */
const ROOTS = ["agents", "profiles", "standing"] as const;

/** A setting that now lives in an agent's files or a profile's folder: its declaration and the parts of its key, where it lives, the levels it was read from (none: every level), whether a config file was ever read for it, and whether its `~` stands over the definition's own (`noneKept`: a model, an effort, a limit), so that it takes nothing back. */
interface Declared {
  readonly key: string;
  readonly def: SettingEntry & SettingWords;
  readonly parts: readonly string[];
  readonly file: NonNullable<SettingDef["file"]>;
  readonly levels?: readonly LayerLevel[];
  readonly filesOnly?: true;
  readonly noneKept?: true;
}

const DECLARED: readonly Declared[] = ([...Object.values(AGENTS), ...Object.values(CALLS), ...Object.values(PROFILES), ...Object.values(STANDING)] as readonly (SettingEntry & SettingWords)[]).flatMap((def) =>
  def.file === undefined ? [] : [{ key: def.key, def, parts: def.key.split("."), file: def.file, ...(def.levels !== undefined ? { levels: def.levels } : {}), ...(def.filesOnly === true ? { filesOnly: true as const } : {}), ...(def.noneKept === true ? { noneKept: true as const } : {}) }],
);

/** Each declared setting under `path`, whole or as its start. */
function under(path: readonly string[]): Declared[] {
  return DECLARED.filter((one) => one.parts.length > path.length && matches(one.parts, path));
}

const WORDS = {
  agent: (key: string, place: string, file: string) => `\`${key}\` is set here, where it is no longer read. What an agent runs on is kept in the agents' own files now: this is \`${place}\` in \`${file}\`, at this level.`,
  profile: (key: string, field: string, folder: string) => `\`${key}\` is set here, where it is no longer read. A profile is a folder now, under \`.profiles/\` at your own level: this is \`${field}\` in its \`${folder}/config.yml\`.`,
  entry: (key: string, value: string) => `\`${key}\` is set here, where it is no longer read. Written as ${value} it names no one setting, so it has no place in the agents' own files or in a profile's folder.`,
  never: (key: string) => `\`${key}\` is set here, where it is no longer read, and it never was a setting.`,
  taken: (key: string, value: string, places: string, each: string) => `\`${key}\` is set here, where it is no longer read. Written as ${value} it took back what your farther levels set there. In the agents' own files that is ${places}, ${each} to \`~\` at this level.`,
  noForm: "Its model and its effort have no such form, since ~ means something else for each: what a farther level set for them stands until you set them here.",
  noFormAll: "An agent's model and its effort have no such form, since ~ means something else for each: what a farther level set for them stands until you set them here.",
  takenAll: (key: string, value: string, places: string, each: string) => `\`${key}\` is set here, where it is no longer read. Written as ${value} it took back everything your farther levels set under it. In the agents' own files that is ${places}, ${each} to \`~\` at this level.`,
  takenAllBare: (key: string, value: string) => `\`${key}\` is set here, where it is no longer read. Written as ${value} it took back everything your farther levels set under it.`,
  takenNothing: (key: string, value: string) => `\`${key}\` is set here, where it is no longer read. Written as ${value} it took back everything your farther levels set under it, and they set nothing there: there is nothing to carry.`,
  set: "set",
  eachSet: "each set",
  refused: (key: string, value: string) => `\`${key}\` is set here, where it is no longer read. ${value} is not a value it takes, so it is carried nowhere.`,
  fartherHidden: "It no longer hides what a farther level sets for it.",
  level: (key: string, levels: string) => `\`${key}\` is set here, at a level where it was never read: it was read from ${levels} alone.`,
  lead: (key: string, lead: string) => `\`${key}\` is set here, where it was never read: the lead of a turn ran on no session's profile, and \`${lead}\` is no standing agent, so nothing else ran in that session.`,
  ownLevel: "your own level's file",
  agentsFiles: "the agents' own files",
  ownLevelAndChat: "your own level's file and a chat's",
  log: "A config file sets a key where it is no longer read.",
};

type Place = NonNullable<UnreadKey["places"]>[number];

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

/** Where a setting, or a mapping of settings, written at `path` lives now with `value`: `key` its key in its file, whose named parts the written names fill. */
function placeOf(declared: Declared, key: readonly string[], path: readonly string[], value: JsonValue, moves: Moves): Place {
  const names = new Map<string, string>();
  declared.parts.forEach((part, i) => {
    const written = path[i];
    if (isNamed(part) && written !== undefined) names.set(part, part === KEY ? movedSession(written, moves) : written);
  });
  const filled = key.map((part) => names.get(part) ?? part).join(".");
  if (declared.file.file === "profile") return { file: `${folderOf(names.get(SELECTOR) ?? "*", moves)}/config.yml`, key: filled, value, profile: names.get(PROFILE) ?? "" };
  const definition = names.get(DEFINITION);
  return { file: `${definition === undefined ? ALL_FOLDER : moves.definition(definition)}/${declared.file.file}`, key: filled, value };
}

/** The one mapping of one file that every setting of `under` went to, below `path` (`limits`, `sampling`), where they all went to one with no named part; none otherwise. */
function wholeOf(path: readonly string[], under: readonly Declared[]): { declared: Declared; stem: string[] } | undefined {
  const stems = under.map((one) => {
    const tail = one.parts.slice(path.length);
    const key = one.file.key.split(".");
    const fits = tail.length < key.length && tail.every((part, i) => key[key.length - tail.length + i] === part);
    return fits ? key.slice(0, key.length - tail.length) : undefined;
  });
  const first = stems[0];
  if (first === undefined || first.some(isNamed) || under[0] === undefined) return undefined;
  return stems.every((stem, i) => stem !== undefined && stem.join(".") === first.join(".") && under[i]?.file.file === under[0]?.file.file) ? { declared: under[0], stem: first } : undefined;
}

/** What a mapping at `path` written as no mapping took back, as the files take it back: each place set to `~`; and whether some of it (an agent's model or effort) has no such form. */
function takenBack(path: readonly string[], under: readonly Declared[], moves: Moves): { places: Place[]; noForm: boolean } {
  const whole = wholeOf(path, under);
  if (whole !== undefined) return { places: [placeOf(whole.declared, whole.stem, path, null, moves)], noForm: false };
  const places: Place[] = [];
  let noForm = false;
  const heads = [...new Set(under.map((one) => one.parts[path.length] ?? ""))];
  for (const head of heads) {
    const group = under.filter((one) => one.parts[path.length] === head);
    const at = [...path, head];
    const one = group.length === 1 && group[0]!.parts.length === at.length ? group[0]! : undefined;
    if (one !== undefined && one.noneKept === true) noForm = true;
    else if (one !== undefined) places.push(placeOf(one, one.file.key.split("."), at, null, moves));
    else {
      const inner = wholeOf(at, group);
      if (inner !== undefined) places.push(placeOf(inner.declared, inner.stem, at, null, moves));
      else for (const each of group) places.push(placeOf(each, each.file.key.split("."), at, null, moves));
    }
  }
  return { places, noForm };
}

/** The mapping of one file a setting whose `~` takes nothing back is taken back by (a limit by `limits`); none for a model or an effort, which have no such form. */
function keptBy(path: readonly string[]): { declared: Declared; stem: string[] } | undefined {
  return wholeOf(path.slice(0, -1), under(path.slice(0, -1)).filter((each) => each.filesOnly !== true));
}

/** A key a level writes, as walked: where it lives now, or why it has none; and the setting it is, where it is one. */
interface Walked {
  readonly path: readonly string[];
  readonly value: JsonValue;
  readonly places?: readonly Place[];
  readonly none?: NonNullable<UnreadKey["none"]>;
  readonly levels?: readonly LayerLevel[];
  readonly exact?: Declared;
}

/** Each per-agent key `levels[at]` writes, walked: `levels` farthest first, `lead` the definition the settings name the turn's lead, as it is now, where it is no standing agent (none where they name none, or it stands). */
function walkLevel(levels: readonly LevelConfig[], at: number, moves: Moves, lead: string | undefined): Walked[] {
  const level = levels[at]!;
  const out: Walked[] = [];
  const isLeads = (path: readonly string[]): boolean => path[0] === "standing" && path[1] !== undefined && lead !== undefined && movedSession(path[1], moves) === lead;
  const walk = (path: readonly string[], value: JsonValue): void => {
    const exact = DECLARED.find((one) => one.parts.length === path.length && matches(one.parts, path));
    const all = exact !== undefined ? [exact] : DECLARED.filter((one) => one.parts.length > path.length && matches(one.parts, path));
    if (all.length === 0) return void out.push({ path, value, none: "never" });
    const read = all.filter((one) => one.levels === undefined || one.levels.includes(level.level));
    if (read.length === 0) return void out.push({ path, value, none: "level", levels: all[0]?.levels ?? [] });
    // A key no level's config file was ever read for, the agents' own files alone holding it, has no place; a mapping of such keys alone, written as no mapping, likewise.
    if (read.every((one) => one.filesOnly === true) && (exact !== undefined || !isMapping(value))) return void out.push({ path, value, none: "level" });
    if (isLeads(path)) return void out.push({ path, value, none: "lead" });
    if (exact !== undefined) {
      // A value the setting does not take, by today's reader's own check, is carried nowhere; a mapping it reads entry by entry (`skills`) carries the entries it takes, and each it does not is its own key.
      const check = checkSettingValue(exact.def, value, exact.parts.flatMap((part, i) => (isNamed(part) ? [path[i] ?? ""] : [])));
      if (check.ok) return void out.push({ path, value, places: [placeOf(exact, exact.file.key.split("."), path, value, moves)], exact });
      if (check.kept === undefined || !isMapping(value) || !isMapping(check.kept)) return void out.push({ path, value, none: "refused" });
      const kept = check.kept;
      if (Object.keys(kept).length > 0) out.push({ path, value: kept, places: [placeOf(exact, exact.file.key.split("."), path, kept, moves)], exact });
      for (const [name, entry] of Object.entries(value)) if (!Object.hasOwn(kept, name)) out.push({ path: [...path, name], value: entry, none: "refused" });
      return;
    }
    if (isMapping(value)) {
      for (const [key, inner] of Object.entries(value)) walk([...path, key], inner);
      return;
    }
    // A profile's table is read from his own level's file alone: written as no mapping there, it takes nothing back.
    if (path[0] === "profiles") return void out.push({ path, value, none: "entry" });
    if (path.length === 1) return void out.push({ path, value, ...takenAll(path[0]!) });
    const { places, noForm } = takenBack(path, read.filter((one) => one.filesOnly !== true), moves);
    out.push({ path, value, ...(places.length > 0 ? { places } : {}), ...(noForm && fartherFormless(path) ? { none: "agent" as const } : {}) });
  };
  /** Whether a farther level set a model or an effort under `path`, an agent's (under the name it has now), which no key of a file takes back; a farther whole agent written as `~` set neither. */
  const fartherFormless = (path: readonly string[]): boolean => {
    const named = (key: readonly string[]): readonly string[] => (key[0] === "agents" && key[1] !== undefined ? ["agents", moves.definition(key[1]), ...key.slice(2)] : key);
    const under_ = named(path);
    for (let farther = 0; farther < at; farther += 1) {
      for (const one of walkLevel(levels, farther, moves, lead)) {
        const key = named(one.path);
        if (key.length > under_.length && under_.every((part, i) => part === key[i]) && one.exact?.noneKept === true && keptBy(one.path) === undefined) return true;
      }
    }
    return false;
  };
  /** What `agents` or `standing` written as no mapping took back: each key the farther levels set under it, by its own place, `~`; and whether a farther level set a model or an effort, which has no such form (a farther whole agent written as `~` set neither). */
  const takenAll = (root: string): { places?: Place[]; none?: "agent" } => {
    const places: Place[] = [];
    let noForm = false;
    for (let farther = 0; farther < at; farther += 1) {
      for (const one of walkLevel(levels, farther, moves, lead)) {
        if (one.path[0] !== root) continue;
        const kept = one.exact?.noneKept === true ? keptBy(one.path) : undefined;
        if (one.exact?.noneKept === true && kept === undefined) {
          noForm = true;
          continue;
        }
        const taken = kept !== undefined ? [placeOf(kept.declared, kept.stem, one.path.slice(0, -1), null, moves)] : (one.places ?? []);
        for (const place of taken) {
          if (!places.some((held) => held.file === place.file && held.key === place.key && held.profile === place.profile)) places.push({ ...place, value: null });
        }
      }
    }
    return { ...(places.length > 0 ? { places } : {}), ...(noForm ? { none: "agent" as const } : {}) };
  };
  for (const root of ROOTS) {
    const value = level.config[root];
    if (value !== undefined) walk([root], value);
  }
  return out;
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

/** Each per-agent key the levels' config files set that no record holds at its level with the value it has now, by level, in the order the files write them; `lead` the definition the settings name the turn's lead, as it is now, where it is no standing agent (`leadAlone`). */
export function unreadKeys(levels: readonly LevelConfig[], carried: readonly CarriedKey[], moves: Moves, lead: string | undefined): UnreadKey[] {
  return levels.flatMap((level, at) => {
    const lines = new KeyLines(level.lines);
    return walkLevel(levels, at, moves, lead).flatMap((one): UnreadKey[] => {
      if (carriedAt(carried, level.level, one.path, one.value)) return [];
      const line = lines.line(one.path);
      return [{ level: level.level, path: level.path, ...(line !== undefined ? { line } : {}), key: one.path, value: one.value, ...(one.places !== undefined ? { places: one.places } : {}), ...(one.none !== undefined ? { none: one.none } : {}), ...(one.levels !== undefined ? { levels: one.levels } : {}) }];
    });
  });
}

/** Places as a sentence says them: each file's keys in backticks, then the file; one file's after another's. */
function placesWords(places: readonly Place[]): string {
  const files = [...new Set(places.map((place) => place.file))];
  return files
    .map((file) => {
      const keys = places.filter((place) => place.file === file).map((place) => `\`${place.key}\``);
      const listed = keys.length > 1 ? `${keys.slice(0, -1).join(", ")} and ${keys.at(-1)}` : (keys[0] ?? "");
      return `${listed} in \`${file}\``;
    })
    .join("; ");
}

/** The setting a key is, or, for an entry of a mapping read entry by entry, the setting it is an entry of. */
function declaredFor(key: readonly string[]): Declared | undefined {
  return DECLARED.find((one) => one.parts.length === key.length && matches(one.parts, key)) ?? DECLARED.find((one) => one.parts.length === key.length - 1 && matches(one.parts, key.slice(0, -1)));
}

/** An unread key as the Files page shows it: at its file and line, saying where it lives now, or why it has no place; `lead` as `unreadKeys` was given it. None at the shipped level, whose file is the host's to mend. */
export function unreadProblem(one: UnreadKey, lead: string | undefined): FileProblem | undefined {
  if (one.level === "shipped") return undefined;
  const key = one.key.join(".");
  const value = one.value === null ? "~" : valueWords(one.value);
  const places = one.places ?? [];
  const listed = placesWords(places);
  const each = places.length === 1 ? WORDS.set : WORDS.eachSet;
  const noForm = one.none === "agent" ? ` ${WORDS.noForm}` : "";
  const noFormAll = one.none === "agent" ? ` ${WORDS.noFormAll}` : "";
  // A mapping written as no mapping took back what its settings held; a setting is carried as it is.
  const setting = DECLARED.some((declared) => declared.parts.length === one.key.length && matches(declared.parts, one.key));
  // A refused value hid what a farther level set for its key, where the key is read from more than one level.
  const levels = declaredFor(one.key)?.levels;
  const farther = levels === undefined || levels.length > 1 ? ` ${WORDS.fartherHidden}` : "";
  const single = places[0];
  const message =
    one.none === "never"
      ? WORDS.never(key)
      : one.none === "entry"
        ? WORDS.entry(key, value)
        : one.none === "refused"
          ? `${WORDS.refused(key, value)}${farther}`
          : one.none === "level"
            ? WORDS.level(key, one.levels === undefined ? WORDS.agentsFiles : one.levels.includes("chat") ? WORDS.ownLevelAndChat : WORDS.ownLevel)
            : one.none === "lead"
              ? WORDS.lead(key, lead ?? "")
              : one.key.length === 1
                ? places.length > 0
                  ? `${WORDS.takenAll(key, value, listed, each)}${noFormAll}`
                  : one.none === "agent"
                    ? `${WORDS.takenAllBare(key, value)}${noFormAll}`
                    : WORDS.takenNothing(key, value)
                : !setting
                  ? `${WORDS.taken(key, value, listed, each)}${noForm}`
                  : single?.profile !== undefined
                    ? WORDS.profile(key, single.key, single.file.slice(0, -"/config.yml".length))
                    : WORDS.agent(key, single?.key ?? "", single?.file ?? "");
  return { path: one.path, level: one.level, ...(one.line !== undefined ? { line: one.line } : {}), message };
}

/** The unread keys each log was told of, by level, file and key: each is said once to a log, not at every read of the settings. */
const said = new WeakMap<Log, Set<string>>();

/** Each unread key not yet told to `log`, logged once with its key as written, its value, its file, and where it lives now or why it has no place. */
export function logUnread(log: Log, unread: readonly UnreadKey[]): void {
  let told = said.get(log);
  if (told === undefined) said.set(log, (told = new Set()));
  for (const one of unread) {
    const key = `${one.level}\n${one.path}\n${one.key.join(".")}`;
    if (told.has(key)) continue;
    told.add(key);
    log.warn(WORDS.log, { setting: one.key.join("."), value: one.value, file: one.path, ...(one.places !== undefined ? { places: one.places.map((place) => ({ ...place })) } : {}), ...(one.none !== undefined ? { none: one.none } : {}) });
  }
}

/** The definition the levels' settings name the turn's lead, as it is now; none where they name none. */
export function leadOf(levels: readonly LevelConfig[], moves: Pick<Moves, "definition">): string | undefined {
  const { lead } = settingsFrom([JOBS] as const, levels);
  return typeof lead === "string" ? moves.definition(lead) : undefined;
}

/**
 * The turn's lead the levels' settings name, as it is now, where it is no standing agent: nothing
 * ran on its session's profile. None where they name none, or it stands: the pieces of its own
 * session ran on that profile, whoever led.
 */
export async function leadAlone(guidance: Pick<Guidance, "definition">, levels: readonly LevelConfig[], moves: Pick<Moves, "definition">): Promise<string | undefined> {
  const lead = leadOf(levels, moves);
  if (lead === undefined) return undefined;
  return (await guidance.definition(lead))?.standing === true ? undefined : lead;
}

/** The unread keys of a scope's config files, by what its host carried, with the lead that stands not (`leadAlone`). */
async function unreadWith(guidance: Guidance, host: Pick<SettingsHost, "files" | "log">, scope: Scope | UserScope): Promise<{ unread: UnreadKey[]; lead: string | undefined }> {
  const [levels, carried, moves] = await Promise.all([settingLevels(guidance, host, scope), host.files.carried?.(scope) ?? [], guidance.moved()]);
  const lead = await leadAlone(guidance, levels, moves);
  return { unread: unreadKeys(levels, carried, moves, lead), lead };
}

/** The unread keys of a scope's config files, by what its host carried. */
export async function unreadOf(guidance: Guidance, host: Pick<SettingsHost, "files" | "log">, scope: Scope | UserScope): Promise<UnreadKey[]> {
  return (await unreadWith(guidance, host, scope)).unread;
}

/** The problems of a scope's config files: each key a level sets where it is no longer read, and no record holds. */
export async function unreadProblems(guidance: Guidance, host: Pick<SettingsHost, "files" | "log">, scope: Scope | UserScope): Promise<FileProblem[]> {
  const { unread, lead } = await unreadWith(guidance, host, scope);
  return unread.flatMap((one) => unreadProblem(one, lead) ?? []);
}
