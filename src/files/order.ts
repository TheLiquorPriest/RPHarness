// The one order (`4.01-definitions.md`, section 3.1): for one key and one run of an agent, the first
// place that sets the key decides it, looked for in turn by the section, the most particular first
// (`session.<key>` in `config.yml`, `playing.user`, `for.<purpose>`, each `as.<way>` of the run, then
// the file's general keys); for one entry of a mapping, by the closest match (the entry's own name,
// a tool's family, for `speak` and `start` the matching pattern with the longest part that is not
// `*`, then `"*"`); by the level, the nearest first; and by the folder, the agent's own, its lane's,
// its tier's, every agent's. A section whose `"*"` is set takes nothing from the sections below it.
// `~` means what section 3.1's table says, key by key: for some a value of none, which decides; for
// the rest, and for a whole mapping, what the user's farther levels set is taken back and the next
// source decides. A whole file of the agent's name stands in the place of every folder of ours
// (section 8.2): the user's places are looked in before it, those of every level for a key that is a
// setting today, those at its level or nearer for a field that has none, and none for its rights,
// `standing`, `writer` and what it is given, which are its header's; a key of the user's it keeps
// from standing is listed as not in force.

import type { DefinitionKeySource, JsonValue, LayerLevel } from "../contract/index";
import type { DefinitionKeys, RunAs, Settled, SettledEntry, ToolStates } from "./api";
import { emptySection, EVERY, type FolderFile, type FolderFileKind, FOLDER_FILES, IDENTITY, isPattern, OWN_PART, pathText, SYSTEM_PROMPT, type WrittenEntry } from "./folder";
import { LEVEL_ORDER } from "./tree";

/** One folder of an agent's at one level, as the order walks them. */
export interface Place {
  readonly level: LayerLevel;
  /** Its name: the agent's own, `_lane.<lane>`, `_tier.<tier>` or `_all`. */
  readonly folder: string;
  /** The agent's own folder, or a whole file of its name. */
  readonly own: boolean;
  /** A whole file of the agent's name, read in the place of every folder of ours (section 8.2). */
  readonly whole?: true;
  readonly files: Partial<Record<FolderFileKind, FolderFile>>;
}

/** An agent's places, nearest first: at each level, the chat's first, its own folder, its lane's, its tier's, every agent's; a whole file of its name last, in ours' place. */
export interface Chain {
  readonly places: readonly Place[];
  /** The whole file in ours' place, where there is one: its level and its path. */
  readonly whole?: { readonly level: LayerLevel; readonly path: string };
}

/**
 * An agent's places with the three entries `prompt` has before any file sets one (section 3.3):
 * `identity`, `system-prompt` and `own`, each on, in that order, as though the farthest place set
 * them in its general keys, ours. Every place's entries stand over them as over any mapping's, and
 * an entry a level adds is laid after them unless it says `before`. No file writes them, so where
 * one of them decides, its source names no file.
 */
export function withPromptBase(chain: Chain): Chain {
  const general = emptySection();
  general.entries.set("prompt", new Map<string, WrittenEntry>([IDENTITY, SYSTEM_PROMPT, OWN_PART].map((name) => [name, { state: "on", line: undefined }])));
  const base: Place = { level: "shipped", folder: "", own: false, files: { context: { kind: "context", path: "", level: "shipped", sections: new Map([["", general]]), tools: [] } } };
  return { ...chain, places: [...chain.places, base] };
}

/** The keys whose `~` takes back what the user's farther levels set, so the next source decides (section 3.1's table); every other key's `~` is a value of none. */
const TAKEN_BACK: Readonly<Partial<Record<FolderFileKind, (path: string) => boolean>>> = {
  config: (path) => path === "connection" || path === "cacheRetention" || path === "deferred" || path.startsWith("sampling.") || path === "jobs.atOnce" || path === "profile" || path === "weightyProfile",
};

/** Which of the user's places stand over a whole file for a key (section 8.2): every level's, those at its level or nearer, or none. */
function over(kind: FolderFileKind, path: string): "every" | "near" | "none" {
  const top = path.split(".")[0] ?? "";
  if (kind === "config" || kind === "skills") return "every";
  if (kind === "tools") return "near";
  if (kind === "permissions") return "none";
  if (kind === "agent") return top === "enabled" ? "every" : top === "standing" || top === "writer" ? "none" : "near";
  return top === "reads" || top === "pins" ? "every" : top === "given" || top === "opening" ? "none" : "near";
}

/** A place of the user's own: not ours, and not a whole file read in ours' place. */
function isUsers(place: Place): boolean {
  return place.level !== "shipped" && place.whole !== true;
}

/** The sections a run reads in a file of this kind, the most particular first, the general keys (`""`) last. */
export function sectionsOf(run: RunAs, kind: FolderFileKind): string[] {
  if (kind === "agent") return [""];
  return [
    ...(run.session !== undefined && kind === "config" ? [`session.${run.session}`] : []),
    ...(run.playsUser === true ? ["playing.user"] : []),
    ...(run.purpose !== undefined ? [`for.${run.purpose}`] : []),
    ...(run.ways ?? []).map((way) => `as.${way}`),
    "",
  ];
}

/** A section's name as the parts of a key's path (`as.job` as `as`, `job`). */
function sectionParts(section: string): string[] {
  if (section === "") return [];
  const dot = section.indexOf(".");
  return [section.slice(0, dot), section.slice(dot + 1)];
}

/** Whether a pattern of `speak` or `start` (`@character:*`) matches a name; `*` any run of characters. */
function matches(pattern: string, name: string): boolean {
  return new RegExp(`^${pattern.split("*").map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name);
}

/** The mappings whose entries a pattern matches (section 3.1, point 2). */
function patterned(kind: FolderFileKind, mapping: string): boolean {
  return kind === "permissions" && (mapping === "speak" || mapping === "start" || mapping === "windows");
}

/** An entry for one run, with the section it is set in, whether the agent's own folder (or a whole file of its) sets it, and the entry it is laid before where its file says. */
export interface Ordered extends SettledEntry {
  section: string;
  own: boolean;
  before?: string;
}

/** What a run of an agent's keys found wrong: a `before:` that names no entry, at the entry's line. */
export interface OrderProblem {
  name: string;
  mapping: string;
  source: DefinitionKeySource;
}

/** An agent's keys for one run, by the one order over its places. */
export class Keys implements DefinitionKeys {
  readonly #chain: Chain;
  readonly #run: RunAs;
  /** Each `before:` that named no entry, as the entries were laid. */
  readonly misplaced: OrderProblem[] = [];

  constructor(chain: Chain, run: RunAs) {
    this.#chain = chain;
    this.#run = run;
  }

  /** The places looked in for a key, nearest first: with a whole file, those of the user's that stand over it for that key, and the whole file. */
  #places(kind: FolderFileKind, path: string): readonly Place[] {
    const whole = this.#chain.whole;
    if (whole === undefined) return this.#chain.places;
    const reach = over(kind, path);
    const rank = LEVEL_ORDER.indexOf(whole.level);
    return this.#chain.places.filter((place) => !isUsers(place) || reach === "every" || (reach === "near" && LEVEL_ORDER.indexOf(place.level) >= rank));
  }

  #source(place: Place, kind: FolderFileKind, section: string, path: readonly string[], line: number | undefined, value?: JsonValue): DefinitionKeySource {
    const file = place.files[kind];
    return { key: pathText([...sectionParts(section), ...path]), path: file?.path ?? "", level: place.level, ...(line !== undefined ? { line } : {}), ...(value !== undefined ? { value } : {}) };
  }

  #settled(place: Place, kind: FolderFileKind, section: string, path: string, value: JsonValue, line: number | undefined): Settled {
    return { value, source: this.#source(place, kind, section, path.split("."), line, value), ours: !isUsers(place), section };
  }

  /** A key's value for this run by the one order; with `only`, in that one section of the run's alone (`""` its general keys), as a section's own key is put before the profile it names. */
  key(kind: FolderFileKind, path: string, only?: string): Settled | undefined {
    const back = TAKEN_BACK[kind]?.(path) === true;
    const dot = path.lastIndexOf(".");
    const parent = dot < 0 ? undefined : path.slice(0, dot);
    for (const section of only === undefined ? sectionsOf(this.#run, kind) : [only]) {
      let passed = false;
      for (const place of this.#places(kind, path)) {
        if (passed && isUsers(place)) continue;
        const keys = place.files[kind]?.sections.get(section);
        if (keys === undefined) continue;
        if (parent !== undefined && keys.back.has(parent)) {
          if (isUsers(place)) passed = true;
          continue;
        }
        const written = keys.keys.get(path);
        if (written === undefined) continue;
        if (written.value === null && back) {
          if (isUsers(place)) passed = true;
          continue;
        }
        return this.#settled(place, kind, section, path, written.value, written.line);
      }
    }
    return undefined;
  }

  /** The first place, nearest first, whose mapping in `section` names one of `names`; a whole `~` of the user's passes over his farther places. */
  #first(kind: FolderFileKind, mapping: string, section: string, names: readonly string[]): Ordered | undefined {
    let passed = false;
    for (const place of this.#places(kind, mapping)) {
      if (passed && isUsers(place)) continue;
      const keys = place.files[kind]?.sections.get(section);
      if (keys === undefined) continue;
      if (keys.back.has(mapping)) {
        if (isUsers(place)) passed = true;
        continue;
      }
      const entries = keys.entries.get(mapping);
      for (const name of names) {
        const written = entries?.get(name);
        if (written !== undefined) return this.#entry(place, kind, section, mapping, name, written);
      }
    }
    return undefined;
  }

  #entry(place: Place, kind: FolderFileKind, section: string, mapping: string, name: string, written: WrittenEntry): Ordered {
    return { name, state: written.state, source: this.#source(place, kind, section, [...mapping.split("."), name], written.line, written.state), ours: !isUsers(place), section, own: place.own, ...(written.before !== undefined ? { before: written.before } : {}) };
  }

  /** The pattern of `speak` or `start` in `section` that matches one of `names` with the longest part that is not `*`, the nearer first between two as long. */
  #patterned(kind: FolderFileKind, mapping: string, section: string, names: readonly string[]): Ordered | undefined {
    let passed = false;
    let best: { length: number; entry: Ordered } | undefined;
    for (const place of this.#places(kind, mapping)) {
      if (passed && isUsers(place)) continue;
      const keys = place.files[kind]?.sections.get(section);
      if (keys === undefined) continue;
      if (keys.back.has(mapping)) {
        if (isUsers(place)) passed = true;
        continue;
      }
      for (const [pattern, written] of keys.entries.get(mapping) ?? []) {
        if (!isPattern(pattern) || !names.some((name) => matches(pattern, name))) continue;
        const length = pattern.replaceAll("*", "").length;
        if (best === undefined || length > best.length) best = { length, entry: this.#entry(place, kind, section, mapping, pattern, written) };
      }
    }
    return best?.entry;
  }

  entry(kind: FolderFileKind, mapping: string, names: readonly string[], family?: string): Ordered | undefined {
    for (const section of sectionsOf(this.#run, kind)) {
      const found =
        this.#first(kind, mapping, section, names) ??
        (family !== undefined ? this.#first(kind, "families", section, [family]) : undefined) ??
        (patterned(kind, mapping) ? this.#patterned(kind, mapping, section, names) : undefined) ??
        this.#first(kind, mapping, section, [EVERY]);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  entries(kind: FolderFileKind, mapping: string): Ordered[] {
    const sections = sectionsOf(this.#run, kind);
    const places = this.#places(kind, mapping);
    // The names each section in force gives, down to the first whose `"*"` is set.
    const named = new Set<string>();
    for (const section of sections) {
      let passed = false;
      let every = false;
      for (const place of places) {
        if (passed && isUsers(place)) continue;
        const keys = place.files[kind]?.sections.get(section);
        if (keys === undefined) continue;
        if (keys.back.has(mapping)) {
          if (isUsers(place)) passed = true;
          continue;
        }
        for (const name of keys.entries.get(mapping)?.keys() ?? []) {
          if (name === EVERY) every = true;
          else named.add(name);
        }
      }
      if (every) break;
    }
    // In the order they are laid: by level, the farthest first, within a level every agent's folder, the tier's, the lane's, the agent's own; the general keys before a section's.
    const order: string[] = [];
    for (const place of [...places].reverse()) {
      for (const section of [...sections].reverse()) {
        for (const name of place.files[kind]?.sections.get(section)?.entries.get(mapping)?.keys() ?? []) {
          if (named.has(name) && !order.includes(name)) order.push(name);
        }
      }
    }
    const laid = order.flatMap((name) => {
      const entry = this.entry(kind, mapping, [name]);
      return entry === undefined || entry.name !== name ? [] : [entry];
    });
    // An entry that says where it stands is laid before the entry it names; one that names none stays in its own place.
    for (const entry of [...laid]) {
      if (entry.before === undefined) continue;
      const at = laid.findIndex((one) => one.name === entry.before);
      if (at === -1) {
        const named = pathText([...sectionParts(entry.section), ...mapping.split(".")]);
        if (!this.misplaced.some((one) => one.name === entry.before && one.source.key === entry.source.key && one.source.path === entry.source.path)) this.misplaced.push({ name: entry.before, mapping: named, source: entry.source });
        continue;
      }
      laid.splice(laid.indexOf(entry), 1);
      laid.splice(laid.findIndex((one) => one.name === entry.before), 0, entry);
    }
    return laid;
  }

  /**
   * Whether a place looked in for a key or a mapping sets anything of it (a value, an entry, `~`) in a
   * section of this run: any place, or with `users` a place of the user's alone.
   */
  sets(kind: FolderFileKind, path: string, users = false): boolean {
    const sections = sectionsOf(this.#run, kind);
    return this.#places(kind, path).some((place) => {
      if (users && !isUsers(place)) return false;
      const file = place.files[kind];
      return sections.some((section) => {
        const keys = file?.sections.get(section);
        if (keys === undefined) return false;
        if (keys.back.has(path) || keys.entries.has(path) || (keys.own.size > 0 && path === "settings")) return true;
        return [...keys.keys.keys()].some((key) => key === path || key.startsWith(`${path}.`));
      });
    });
  }

  /** Where each key and each entry in force for this run is set: for each one any place sets, the place that decides it. */
  sources(): DefinitionKeySource[] {
    const out: DefinitionKeySource[] = [];
    const seen = new Set<string>();
    const add = (source: DefinitionKeySource | undefined): void => {
      if (source === undefined || source.path === "") return;
      const id = `${source.key}\n${source.path}`;
      if (seen.has(id)) return;
      seen.add(id);
      out.push(source);
    };
    for (const kind of FOLDER_FILES) {
      const paths = new Set<string>();
      const mappings = new Set<string>();
      for (const place of this.#chain.places) {
        for (const section of sectionsOf(this.#run, kind)) {
          const keys = place.files[kind]?.sections.get(section);
          for (const path of keys?.keys.keys() ?? []) paths.add(path);
          for (const mapping of keys?.entries.keys() ?? []) mappings.add(mapping);
        }
      }
      for (const path of paths) add(this.key(kind, path)?.source);
      for (const mapping of mappings) {
        for (const entry of this.entries(kind, mapping)) add(entry.source);
        add(this.entry(kind, mapping, [EVERY])?.source);
      }
    }
    return out;
  }

  own(tool: string): ReadonlyMap<string, Settled> {
    const out = new Map<string, Settled>();
    for (const section of sectionsOf(this.#run, "tools")) {
      let passed = false;
      for (const place of this.#places("tools", "settings")) {
        if (passed && isUsers(place)) continue;
        const keys = place.files.tools?.sections.get(section);
        if (keys === undefined) continue;
        if (keys.back.has("settings") || keys.back.has(`settings.${tool}`)) {
          if (isUsers(place)) passed = true;
          continue;
        }
        for (const [key, written] of keys.own.get(tool) ?? []) if (!out.has(key)) out.set(key, this.#settled(place, "tools", section, `settings.${tool}.${key}`, written.value, written.line));
      }
    }
    return out;
  }

  /**
   * Where each tool stands for this run beyond the held ones, section by section, the more
   * particular first: each tool its mapping names, each family, and what `tools."*"` gives.
   */
  toolStates(): ToolStates {
    const sections = sectionsOf(this.#run, "tools").map((section) => {
      const tools: Record<string, "held" | "reach" | "off"> = {};
      const families: Record<string, "reach" | "out"> = {};
      for (const mapping of ["tools", "families"] as const) {
        for (const place of this.#places("tools", mapping)) {
          for (const name of place.files.tools?.sections.get(section)?.entries.get(mapping)?.keys() ?? []) {
            if (name === EVERY || (mapping === "tools" ? Object.hasOwn(tools, name) : Object.hasOwn(families, name))) continue;
            const found = this.#first("tools", mapping, section, [name]);
            if (found === undefined || found.name !== name) continue;
            if (mapping === "tools") tools[name] = found.state as "held" | "reach" | "off";
            else families[name] = found.state as "reach" | "out";
          }
        }
      }
      const all = this.#first("tools", "tools", section, [EVERY]);
      return { tools, families, ...(all !== undefined ? { every: all.state as "reach" | "off" } : {}) };
    });
    return { sections: sections.filter((one) => Object.keys(one.tools).length > 0 || Object.keys(one.families).length > 0 || one.every !== undefined) };
  }

  /** Every section any place sets in a file of this kind (`as.job`, `for.table`, `session.<key>`), whatever this run reads: the runs in which the files read a source of their own. */
  sections(kind: FolderFileKind): string[] {
    const out = new Set<string>();
    for (const place of this.#chain.places) for (const section of place.files[kind]?.sections.keys() ?? []) if (section !== "") out.add(section);
    return [...out];
  }

  /** These places' ours alone (the shipped level, or a whole file read in its place), for the general run: what an agent's header said, as the order of today reads it. */
  ours(): Keys {
    return new Keys({ places: this.#chain.places.filter((place) => !isUsers(place)), ...(this.#chain.whole !== undefined ? { whole: this.#chain.whole } : {}) }, {});
  }

  /** Each key the user set that a whole file keeps from standing (section 8.2), with where it is set: listed, not in force. */
  held(): DefinitionKeySource[] {
    const whole = this.#chain.whole;
    if (whole === undefined) return [];
    const out: DefinitionKeySource[] = [];
    for (const place of this.#chain.places) {
      if (!isUsers(place)) continue;
      for (const kind of FOLDER_FILES) {
        const file = place.files[kind];
        if (file === undefined) continue;
        for (const [section, keys] of file.sections) {
          for (const [path, written] of keys.keys) if (!this.#places(kind, path).includes(place)) out.push({ ...this.#source(place, kind, section, path.split("."), written.line, written.value), heldBy: whole.path });
          for (const [path, written] of keys.back) if (!this.#places(kind, path).includes(place)) out.push({ ...this.#source(place, kind, section, path.split("."), written.line, null), heldBy: whole.path });
          for (const [mapping, entries] of keys.entries) {
            if (this.#places(kind, mapping).includes(place)) continue;
            for (const [name, written] of entries) out.push({ ...this.#source(place, kind, section, [...mapping.split("."), name], written.line, written.state), heldBy: whole.path });
          }
          if (keys.own.size > 0 && !this.#places(kind, "settings").includes(place)) {
            for (const [tool, settings] of keys.own) for (const [key, written] of settings) out.push({ ...this.#source(place, kind, section, ["settings", tool, key], written.line, written.value), heldBy: whole.path });
          }
        }
      }
    }
    return out;
  }
}
