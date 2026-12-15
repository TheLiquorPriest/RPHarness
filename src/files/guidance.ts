// The guidance of one scope (§5): every kind of file, read through the host's `FilesPort` at its
// levels, the nearest of a name in force and what config switches off kept off; and from them an
// agent's definition and stack, the files pinned for it, the skills' index, prompt parts, tool
// descriptions, the rules as the Rules page lists them, and one run's rule engine. Each file is read
// and parsed once. A definition is a folder of its own (`4.01-definitions.md`, section 2), its keys
// found by the one order over its folders and the levels (section 3.1), or a whole file of its name
// read in the place of every folder of ours (section 8.2); a name that moved is read as the new one.

import type { DefinitionView, FileRead, FileText, FilesPort, Found as FoundFiles, LayerLevel, Refused, RuleView, Scope, StackLeft, SwitchesPort, UserScope } from "../contract/index";
import type { AgentDefinition, Fields, Guidance, GuidanceOptions, LoadGuidance, ManifestRead, PartKind, Problem, PromptPart, Replaced, RuleRun, RuleRunOptions, RunAs, Skill, SkillEntry, Stack, StackEntry, ToolManifest, Workflow, WorkflowEntry } from "./api";
import { definitionOf, headerPlace, limitsWritten, movedHeader, parseDefinition } from "./definitions";
import { createRuleRun } from "./engine";
import type { HookEntry } from "../external/hooks";
import { ALL_FOLDER, FOLDER_FILES, type FolderFile, type FolderFileKind, isShared, isYaml, keysForNobody, LANE_FOLDER, makesAgent, notAFolderFile, readFolderFile, sharedMarkdown, TIER_FOLDER } from "./folder";
import { normalized, problemAt, splitHeader, WrittenItems } from "./header";
import { HOOKS_FILE, parseHooks } from "./hooks";
import { parseManifest } from "./manifest";
import { type McpRead, namespaceOf, parseMcp, sameNamespace } from "./mcp";
import type { Moves } from "./moved";
import { type Chain, Keys, type Place } from "./order";
import { type ProfileFolder, readProfiles } from "./profiles";
import { mergedLines, parsePart } from "./parts";
import { ownName, wordingOf } from "./worded";
import type { ReadRule, Rule } from "./rules";
import { parseRule } from "./rules";
import { parseSkill, skillsText, withSkills } from "./skills";
import { holdsNothing } from "./stack";
import type { FileRef, InstructionsList, Listing, TreeWatchProbe } from "./tree";
import { itemKey, LEVEL_ORDER, stoppedWhy, Tree, treeScopeKey, treeWatchProbe, writtenKey } from "./tree";
import { parseWorkflow, workflowText } from "./workflows";

/** The general run of an agent: its files' general keys alone. */
const GENERAL: RunAs = {};

/** A run as the key its definition is read once under. */
function runKey(run: RunAs): string {
  return JSON.stringify([run.ways ?? [], run.purpose ?? null, run.playsUser === true, run.session ?? null]);
}

/** An agent's files at every level: its whole files, farthest first, and its own folder's files, by their names, each name's farthest first. */
interface AgentFiles {
  whole?: FileRef[];
  own: Map<string, FileRef[]>;
}

/** The kind of a YAML file of an agent's folder, by its name; none for any other file. */
function kindOfFile(file: string): FolderFileKind | undefined {
  return FOLDER_FILES.find((kind) => `${kind}.yml` === file);
}

/** A rule as read, each agent its `agents:` names and each skill its `skills:` names that moved read as the new one. */
function movedRule(read: ReadRule, moves: Moves): ReadRule {
  if (moves.none) return read;
  const agents = (named: "all" | string[]): "all" | string[] => (named === "all" ? named : named.map((agent) => moves.definition(agent)));
  return { ...read, agents: agents(read.agents), ...(read.rule !== undefined ? { rule: { ...read.rule, agents: agents(read.rule.agents), skills: read.rule.skills.map((skill) => moves.skill(skill)) } } : {}) };
}

/** The name a definition's `reads:` gives the always-on rules it is named in (§5.2 part 2): `reads: [ALL-AGENTS, rules, …]`. */
const RULES = "rules";

/** His MCP servers' file in the tools folders, `<tools>/mcp.json`: not a tool's manifest. */
const MCP = "mcp";

/**
 * The parts of a stack a definition's `reads:` names that come before the definition, in §5.2's
 * order: 1 `ALL-AGENTS`; 2 the always-on rules; 3 `AGENTS`; 4 `WORLD`, `SIMULATION`, `WRITING`.
 * `reads:` chooses among the parts; it does not order them.
 */
const BEFORE_DEFINITION: readonly string[] = ["ALL-AGENTS", RULES, "AGENTS", "WORLD", "SIMULATION", "WRITING"];

/** The parts that come after the definition (§5.2 part 6), in that order. */
const AFTER_DEFINITION: readonly string[] = ["TURN", "PRESET"];

/**
 * The name a definition's `given:` gives the briefing by. The files added for the turn (§5.2 part
 * 7) come with the briefing, so they are in the stack of an agent that is given it.
 */
const BRIEFING = "briefing";

/** The nearest file of a name, the farther files it replaces, whether its name is switched off, the file as read, and what it was read as. */
interface Found<T> {
  ref: FileRef;
  replaces: Replaced[];
  off: boolean;
  /** Absent when it could not be read (the tree's problems say why). */
  file?: FileText;
  /** Absent when it could not be read, or is broken. */
  item?: T;
}

/** An instruction file, and why it is left out of a stack, if it is. */
interface Instruction extends Found<string> {
  left?: StackLeft;
}

/** An instruction file with why it is left out: its name switched off, the file unreadable, or nothing in it but headings and comments. */
function withLeft(found: Found<string>): Instruction {
  const left: StackLeft | undefined = found.off ? "off" : found.file === undefined ? "broken" : holdsNothing(found.file.text) ? "empty" : undefined;
  return { ...found, ...(left !== undefined ? { left } : {}) };
}

/** What a `stack.instructions` entry adds to the stacks it reaches, and what is wrong with it. */
interface Added {
  entries: StackEntry[];
  problems: Problem[];
}

interface RuleState {
  found: Found<ReadRule>;
  inForce: boolean;
  why?: "off" | "needs" | "broken";
}

/** Bounded watcher-stamped guidance cache per `TreeWatchProbe`: `tree` is shared across every caller in a scope (including turns passing `options.rendered`), while full parsed `Shared` is shared whenever `options.rendered` is absent. */
const GUIDANCE_CACHE = new WeakMap<TreeWatchProbe, Map<string, { stamp: string; tree: Tree; shared?: Shared }>>();
const MAX_CACHED_SCOPES = 64;

export const loadGuidance: LoadGuidance = (files, scope, options) => {
  const probe = treeWatchProbe(files);
  const stamp = probe?.stamp(scope);
  if (probe !== undefined && stamp !== undefined) {
    let byScope = GUIDANCE_CACHE.get(probe);
    if (byScope === undefined) {
      byScope = new Map();
      GUIDANCE_CACHE.set(probe, byScope);
    }
    const key = treeScopeKey(scope);
    let entry = byScope.get(key);
    if (entry === undefined || entry.stamp !== stamp) {
      entry = { stamp, tree: new Tree(files, scope) };
      byScope.delete(key);
      byScope.set(key, entry);
      while (byScope.size > MAX_CACHED_SCOPES) {
        const oldest = byScope.keys().next().value;
        if (oldest === undefined) break;
        byScope.delete(oldest);
      }
    }
    if (options?.rendered === undefined) {
      entry.shared ??= { tree: entry.tree, problems: [], memo: new Map() };
      return new TreeGuidance(files, scope, options, entry.shared);
    }
    // `options.rendered` wraps prompt/tool parts per render, so keep its own memo while sharing the watcher-validated `Tree` (zero duplicate disk reads/finds).
    return new TreeGuidance(files, scope, options, { tree: entry.tree, problems: [], memo: new Map() });
  }
  return new TreeGuidance(files, scope, options);
};

/** What every read of one guidance shares, whichever definition it reads as: the tree, the problems found and each file read once. */
interface Shared {
  tree: Tree;
  problems: Problem[];
  memo: Map<string, Promise<unknown>>;
}

/** §5.contracts. Use the same winner, switches and parser as workflow(), but
 * keep the identity of a broken override. Never consult a prior watch stamp. */
export async function workflowFiles(files: FilesPort, scope: Scope | UserScope, scan: number, visible: (file: FileRef) => boolean) {
  const tree = new Tree(files, scope);
  const guidance = new TreeGuidance(files, scope, {}, { tree, problems: [], memo: new Map() });
  const listing = await tree.found("workflows");
  const config = await tree.config();
  if (tree.problems.length || listing.size > scan) throw new Error("unresolved");
  const rows: Pick<Found<Workflow>, "ref" | "replaces" | "item">[] = [];
  for (const name of [...listing.keys()].sort()) {
    const refs = listing.get(name)!;
    const ref = refs[refs.length - 1]!;
    if (config.off.has(itemKey("workflows", name)) || !visible(ref)) continue;
    const replaces = refs.slice(0, -1).filter(visible).map(({ level, path }) => ({ level, path }));
    const item = await guidance.workflow(name);
    rows.push({ ref, replaces, ...(item && item.source.level === ref.level && { item: { ...item, replaces } }) });
  }
  return rows;
}

/** A name as its file is listed, split: the definition it is its own file of, if it is one (`<definition>/<name>`), and the name. */
function listedOf(listed: string): { definition?: string; name: string } {
  const slash = listed.indexOf("/");
  return slash === -1 ? { name: listed } : { definition: listed.slice(0, slash), name: listed.slice(slash + 1) };
}

class TreeGuidance implements Guidance {
  readonly scope: Scope | UserScope;
  readonly #files: FilesPort;
  readonly #tree: Tree;
  readonly #options: GuidanceOptions;
  /** What parsing found, each file's once. */
  readonly #problems: Problem[];
  readonly #memo: Map<string, Promise<unknown>>;
  /** The definition whose own wording this read gives where it has one (`as`); none: the general files alone. */
  readonly #as: string | undefined;

  constructor(files: FilesPort, scope: Scope | UserScope, options: GuidanceOptions = {}, shared?: Shared, as?: string) {
    this.scope = scope;
    this.#files = files;
    this.#tree = shared?.tree ?? new Tree(files, scope);
    this.#options = options;
    this.#problems = shared?.problems ?? [];
    this.#memo = shared?.memo ?? new Map();
    this.#as = as;
  }

  as(definition: string): Guidance {
    return new TreeGuidance(this.#files, this.scope, this.#options, { tree: this.#tree, problems: this.#problems, memo: this.#memo }, definition);
  }

  get asDefinition(): string | undefined {
    return this.#as;
  }

  /**
   * A prompt part or a tool's text as this read's definition has it, by the one rule (`worded.ts`):
   * its own file of the name where one is in force at any level (the nearest of its own), else the
   * general file (the nearest). Its own part of lines merges line by line over the general one; its
   * own template stands whole. One of its own that is switched off, or does not read whole, leaves
   * the general file in force.
   */
  async #worded(kind: PartKind, name: string): Promise<PromptPart | undefined> {
    const found = await this.#part(kind, name);
    const general = found === undefined || found.off ? undefined : found.item;
    if (this.#as === undefined) return general;
    const own = await this.#part(kind, ownName(this.#as, name));
    const mine = own === undefined || own.off ? undefined : own.item;
    const wording = wordingOf(general, mine);
    if (wording === "general") return general;
    return wording === "merged" && general?.format === "lines" && mine?.format === "lines" ? mergedLines(general, mine) : mine;
  }

  #once<T>(key: string, make: () => Promise<T>): Promise<T> {
    let made = this.#memo.get(key) as Promise<T> | undefined;
    if (made === undefined) {
      made = make();
      this.#memo.set(key, made);
    }
    return made;
  }

  layers() {
    return this.#tree.layers();
  }

  /** The nearest file of a name in a listing, read with `read` once. */
  #found<T>(listing: Listing, name: string, read: (file: FileText, replaces: Replaced[]) => { item?: T | undefined; problems: Problem[] }): Promise<Found<T> | undefined> {
    return this.#once(`found ${listing}/${name}`, async () => {
      const refs = (await this.#tree.found(listing)).get(name);
      const ref = refs?.[refs.length - 1];
      if (refs === undefined || ref === undefined) return undefined;
      const replaces = refs.slice(0, -1).map((r) => ({ level: r.level, path: r.path }));
      const off = (await this.#tree.config()).off.has(itemKey(listing, name));
      const file = await this.#tree.read(ref.path);
      if (file === undefined) return { ref, replaces, off };
      const parsed = read(file, replaces);
      this.#problems.push(...parsed.problems);
      return { ref, replaces, off, file, ...(parsed.item !== undefined ? { item: parsed.item } : {}) };
    });
  }

  /**
   * Every agent at any level, by its name (a name that moved, as its new one): where some level has
   * a whole file of the name, or its own folder holds its `agent.yml`, its `identity.md` or its
   * `system-prompt.md`. Any other file alone makes no agent: a folder of keys alone belongs to an
   * agent only where a whole file of its name is, and one of other markdown alone to none.
   */
  #agents(): Promise<Map<string, AgentFiles>> {
    return this.#once("agents", async () => {
      const [whole, folders] = await Promise.all([this.#tree.found("agents"), this.#tree.folders()]);
      const out = new Map<string, AgentFiles>();
      for (const [name, refs] of whole) out.set(name, { whole: refs, own: new Map() });
      for (const [folder, files] of folders) {
        if (isShared(folder)) continue;
        const known = out.get(folder);
        if (known === undefined && ![...files.keys()].some(makesAgent)) continue;
        out.set(folder, { ...(known?.whole !== undefined ? { whole: known.whole } : {}), own: files });
      }
      return out;
    });
  }

  /** Every agent's name, against which what a key names is checked. */
  async #agentNames(): Promise<Set<string>> {
    return new Set((await this.#agents()).keys());
  }

  /** One YAML file of a folder, read once, its problems among the tree's. */
  #folderFile(ref: FileRef, kind: FolderFileKind, shared: boolean): Promise<FolderFile | undefined> {
    return this.#once(`folder file ${ref.path}`, async () => {
      const [file, moves, agents, skills] = await Promise.all([this.#tree.read(ref.path), this.#tree.moves(), this.#agentNames(), this.#tree.found("skills")]);
      if (file === undefined) return undefined;
      const { read, problems } = readFolderFile(file, kind, { shared, moves, skills, agents });
      this.#problems.push(...problems);
      return read;
    });
  }

  /** A folder's YAML files at one level, as one place of the order; none where it has none there. */
  async #place(folder: string, files: ReadonlyMap<string, FileRef[]> | undefined, level: LayerLevel, own: boolean): Promise<Place | undefined> {
    const read: Partial<Record<FolderFileKind, FolderFile>> = {};
    for (const [file, refs] of files ?? []) {
      const kind = kindOfFile(file);
      const ref = refs.find((one) => one.level === level);
      if (kind === undefined || ref === undefined) continue;
      const done = await this.#folderFile(ref, kind, !own);
      if (done !== undefined) read[kind] = done;
    }
    return Object.keys(read).length === 0 ? undefined : { level, folder, own, files: read };
  }

  /**
   * An agent's places, nearest first (section 3.1): at each level, its own folder, its lane's, its
   * tier's and every agent's, `tier` and `lane` read from its own folder alone; with a whole file, ours
   * left out and the file in their place, last.
   */
  async #chain(name: string, files: AgentFiles, header: { place: Place; level: LayerLevel; path: string } | undefined): Promise<Chain> {
    const [layers, folders] = await Promise.all([this.layers(), this.#tree.folders()]);
    const levels = layers.map((layer) => layer.level).filter((level) => header === undefined || level !== "shipped").reverse();
    const own = new Map<LayerLevel, Place>();
    for (const level of levels) {
      const place = await this.#place(name, files.own, level, true);
      if (place !== undefined) own.set(level, place);
    }
    const whole = header !== undefined ? { whole: { level: header.level, path: header.path } } : {};
    const first = new Keys({ places: [...own.values(), ...(header !== undefined ? [header.place] : [])], ...whole }, GENERAL);
    const tier = first.key("agent", "tier")?.value;
    const lane = first.key("agent", "lane")?.value;
    const shared = [...(typeof lane === "string" ? [`${LANE_FOLDER}${lane}`] : []), ...(typeof tier === "string" ? [`${TIER_FOLDER}${tier}`] : []), ALL_FOLDER];
    const places: Place[] = [];
    for (const level of levels) {
      const mine = own.get(level);
      if (mine !== undefined) places.push(mine);
      for (const folder of shared) {
        const place = await this.#place(folder, folders.get(folder), level, false);
        if (place !== undefined) places.push(place);
      }
    }
    return { places: header !== undefined ? [...places, header.place] : places, ...whole };
  }

  /** A whole file of an agent's name, the nearest, read by the header's reader once; a name it gives that moved, read as the new one, and a header that names the agent by its old name no other name. */
  async #whole(name: string): Promise<Found<AgentDefinition> | undefined> {
    const [agents, moves] = await Promise.all([this.#agentNames(), this.#tree.moves()]);
    // Every definition's name, at any level, against which the reader checks what a `writer:` and a `starts:` name (§10.6).
    const known = { has: (one: string) => agents.has(moves.definition(one)) };
    return this.#found("agents", name, (file, replaces) => {
      const { definition, problems } = parseDefinition(file, name, replaces, known, moves);
      return { item: definition === undefined ? undefined : movedHeader(definition, moves), problems };
    });
  }

  async #definition(name: string, run: RunAs = GENERAL): Promise<Found<AgentDefinition> | undefined> {
    const moves = await this.#tree.moves();
    const agent = moves.definition(name);
    return this.#once(`definition ${agent} ${runKey(run)}`, async () => {
      const files = (await this.#agents()).get(agent);
      if (files === undefined) return undefined;
      const config = await this.#tree.config();
      const whole = files.whole === undefined ? undefined : await this.#whole(agent);
      // A whole file that cannot be read, or is broken, is the definition, as it always was: the farther file is not used in its place.
      if (whole !== undefined && whole.item === undefined) return whole;
      const header = whole?.item === undefined || whole.file === undefined ? undefined : { place: headerPlace(whole.item, splitHeader(whole.file.text, whole.file).lines, moves.added), level: whole.item.source.level, path: whole.item.source.path };
      const chain = await this.#chain(agent, files, header);
      // A whole file with no folder of its name beside it and none of the user's keys for many agents, where no name moved and nothing was added, reads as its header does.
      if (whole?.item !== undefined && run === GENERAL && chain.places.length === 1 && files.own.size === 0 && moves.none) return whole;
      const parts = new Map<string, { level: LayerLevel; path: string; file: FileText | undefined }[]>();
      for (const [file, refs] of files.own) {
        if (!file.endsWith(".md")) continue;
        parts.set(file.slice(0, -".md".length), await Promise.all(refs.map(async (ref) => ({ level: ref.level, path: ref.path, file: await this.#tree.read(ref.path) }))));
      }
      const homes = files.own.get("agent.yml");
      const nearest = homes?.at(-1);
      const homeFile = nearest === undefined ? undefined : await this.#tree.read(nearest.path);
      const anyOwn = [...files.own.values()].flat().sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level)).at(-1);
      const home = homeFile !== undefined ? { path: homeFile.path, level: homeFile.level, hash: homeFile.hash } : nearest !== undefined ? { path: nearest.path, level: nearest.level } : { path: anyOwn === undefined ? "" : `${anyOwn.path.slice(0, anyOwn.path.lastIndexOf("/") + 1)}agent.yml`, level: anyOwn?.level ?? "chat" };
      const { definition, problems } = definitionOf({ name: agent, chain, parts, ...(whole?.item !== undefined ? { whole: whole.item } : {}), home, run, moves });
      // What is wrong in the definition as a whole is said once, as its general run reads it.
      if (run === GENERAL) this.#problems.push(...problems);
      const off = config.off.has(itemKey("agents", agent)) || definition.keys.key("agent", "enabled")?.value === false;
      const ref: FileRef = whole?.ref ?? { name: agent, path: definition.source.path, level: definition.source.level };
      return { ref, replaces: definition.replaces, off, ...(whole?.file !== undefined ? { file: whole.file } : {}), item: definition };
    });
  }

  #skill(name: string): Promise<Found<Skill> | undefined> {
    return this.#tree.moves().then((moves) =>
      this.#found("skills", moves.skill(name), (file, replaces) => {
        const { skill, problems } = parseSkill(file, moves.skill(name), replaces, moves);
        return { item: skill, problems };
      }),
    );
  }

  #workflow(name: string): Promise<Found<Workflow> | undefined> {
    return this.#found("workflows", name, (file, replaces) => {
      const { workflow, problems } = parseWorkflow(file, name, replaces);
      return { item: workflow, problems };
    });
  }

  /** Every workflow in force, by name, each with its body. */
  #workflowsInForce(): Promise<Workflow[]> {
    return this.#once("workflows", async () => {
      const names = [...(await this.#tree.found("workflows")).keys()].sort();
      return (await Promise.all(names.map((n) => this.#workflow(n)))).flatMap((found) => (found === undefined || found.off || found.item === undefined ? [] : [found.item]));
    });
  }

  #part(kind: PartKind, name: string): Promise<Found<PromptPart> | undefined> {
    const rendered = this.#options.rendered;
    return this.#found(kind, name, (file, replaces) => {
      const { part, problems } = parsePart(file, name, kind, replaces, listedOf(name).definition);
      if (part === undefined || rendered === undefined) return { item: part, problems };
      // Each render tells the values it was rendered with, so the page previews the part with them (C17).
      if (part.format === "template")
        return {
          item: {
            ...part,
            render: (fields?: Fields) => {
              rendered(kind, name, fields ?? {});
              return part.render(fields);
            },
          },
          problems,
        };
      return {
        item: {
          ...part,
          line: (line: string, fields?: Fields) => {
            rendered(kind, name, fields ?? {}, line);
            return part.line(line, fields);
          },
        },
        problems,
      };
    });
  }

  async layered(kind: PartKind | "skills", name: string): Promise<{ text: string; path: string; level: LayerLevel; off: boolean; broken: boolean } | undefined> {
    // Read as a definition, its own file of the name where it has one in force.
    const own = kind === "skills" || this.#as === undefined ? undefined : await this.#part(kind, ownName(this.#as, name));
    const found = own !== undefined && !own.off ? own : kind === "skills" ? await this.#skill(name) : await this.#part(kind, name);
    if (found === undefined) return undefined;
    return { text: found.file?.text ?? "", path: found.ref.path, level: found.ref.level, off: found.off, broken: found.item === undefined };
  }

  #manifest(name: string): Promise<Found<ToolManifest> | undefined> {
    return this.#found("manifests", name, (file) => {
      const { manifest, problems } = parseManifest(file, name);
      return { item: manifest, problems };
    });
  }

  #rule(listing: "rules" | "examples", name: string): Promise<Found<ReadRule> | undefined> {
    return this.#tree.moves().then((moves) =>
      this.#found(listing, name, (file, replaces) => {
        const read = movedRule(parseRule(file, name, replaces), moves);
        return { item: read, problems: read.problems };
      }),
    );
  }

  /**
   * The instruction files in force by a name: the nearest; or, for a name in `stack.layered`, the file of
   * every level that has one, farther first, none replacing another. Each says why it is left out,
   * if it is. None when no level has the name.
   */
  async #instructions(name: string): Promise<Instruction[]> {
    const config = await this.#tree.config();
    if (!config.layered.has(name)) {
      const found = await this.#found("instructions", name, (file) => ({ item: file.text, problems: [] }));
      return found === undefined ? [] : [withLeft(found)];
    }
    const off = config.off.has(itemKey("instructions", name));
    const refs = (await this.#tree.found("instructions")).get(name) ?? [];
    return Promise.all(
      refs.map(async (ref) => {
        const file = await this.#tree.read(ref.path);
        return withLeft({ ref, replaces: [], off, ...(file !== undefined ? { file, item: file.text } : {}) });
      }),
    );
  }

  /** Whether an item a `needs:` names that is not a rule is in force: an instruction file (any of a layered one's levels), or `<kind>/<name>` (as `writtenKey` gives it). Undefined: nothing has that name. */
  async #otherInForce(key: string): Promise<boolean | undefined> {
    const slash = key.indexOf("/");
    if (slash === -1) {
      const files = await this.#instructions(key);
      return files.length === 0 ? undefined : files.some((f) => f.left === undefined);
    }
    const kind = key.slice(0, slash);
    const name = key.slice(slash + 1);
    const found = kind === "agents" ? await this.#definition(name) : kind === "skills" ? await this.#skill(name) : kind === "workflows" ? await this.#workflow(name) : kind === "prompts" || kind === "tools" ? await this.#part(kind, name) : undefined;
    return found === undefined ? undefined : found.item !== undefined && !found.off;
  }

  /** Every rule (not the examples), in force or not, by name: off, broken, or held by a `needs:` that is not in force, followed through other rules. */
  #ruleStates(): Promise<Map<string, RuleState>> {
    return this.#once("rule states", async () => {
      const names = [...(await this.#tree.found("rules")).keys()].sort();
      const found = new Map<string, Found<ReadRule>>();
      for (const [name, f] of await Promise.all(names.map(async (n) => [n, await this.#rule("rules", n)] as const))) if (f !== undefined) found.set(name, f);
      // A `needs:` name is read the way a `stack.off` entry is: `perceptions`, `rules/perceptions`, `TURN`, `TURN.md`.
      const layers = await this.layers();
      const ruleNamed = (need: string): string | undefined => {
        const key = writtenKey(need, layers);
        const bare = key.startsWith(`${RULES}/`) ? key.slice(RULES.length + 1) : key;
        return found.has(bare) ? bare : undefined;
      };
      // Everything else a `needs:` names is looked at first, so the walk below waits on nothing.
      const others = new Map<string, boolean | undefined>();
      for (const f of found.values()) {
        for (const need of f.item?.rule?.needs ?? []) if (ruleNamed(need) === undefined && !others.has(need)) others.set(need, await this.#otherInForce(writtenKey(need, layers)));
      }
      const states = new Map<string, RuleState>();
      const visit = (name: string, chain: readonly string[]): RuleState => {
        const done = states.get(name);
        if (done !== undefined) return done;
        const f = found.get(name) as Found<ReadRule>;
        const rule = f.item?.rule;
        let state: RuleState;
        if (rule === undefined) state = { found: f, inForce: false, why: "broken" };
        else if (f.off) state = { found: f, inForce: false, why: "off" };
        else {
          const at = { path: f.ref.path, level: f.ref.level };
          let held = false;
          for (const need of rule.needs) {
            const other = ruleNamed(need);
            if (other === undefined) {
              const inForce = others.get(need);
              if (inForce === undefined) this.#problems.push(problemAt(at, rule.lines.needs, `\`needs:\` names ${need}, and no rule or instruction file has that name, so this rule is not in force.`));
              if (inForce !== true) held = true;
            } else if ([...chain, name].includes(other)) {
              this.#problems.push(problemAt(at, rule.lines.needs, `\`needs:\` goes round in a circle (${[...chain, name, other].join(", then ")}), so none of those rules is in force.`));
              held = true;
            } else if (!visit(other, [...chain, name]).inForce) held = true;
          }
          state = held ? { found: f, inForce: false, why: "needs" } : { found: f, inForce: true };
        }
        states.set(name, state);
        return state;
      };
      // In the order of their names, whatever order the walk met them in.
      return new Map([...found.keys()].map((name) => [name, visit(name, [])] as const));
    });
  }

  async problems(): Promise<Problem[]> {
    const [lists, config, agents] = await Promise.all([Promise.all((["instructions", "skills", "prompts", "tools", "examples", "manifests", "workflows"] as const).map(async (l) => [l, [...(await this.#tree.found(l)).keys()]] as const)), this.#tree.config(), this.#agents()]);
    const loads: Promise<unknown>[] = [this.#ruleStates(), this.#mappedToNobody(), this.#pinned(), this.hooks(), this.#folders(), this.profiles()];
    for (const [listing, names] of lists) {
      for (const name of names) {
        if (listing === "instructions") loads.push(this.#instructions(name));
        else if (listing === "skills") loads.push(this.#skill(name));
        else if (listing === "examples") loads.push(this.#rule("examples", name));
        else if (listing === "workflows") loads.push(this.#workflow(name));
        else if (listing === "manifests") loads.push(name === MCP ? this.#mcp() : this.#manifest(name));
        else loads.push(this.#part(listing, name));
      }
    }
    for (const list of config.instructions) for (const at of list.entries.keys()) loads.push(this.#listed(list, at));
    for (const name of agents.keys()) loads.push(this.#definition(name), this.#readsNothing(name), this.#folderPins(name));
    await Promise.all(loads);
    return [...this.#tree.problems, ...this.#problems];
  }

  /**
   * What is wrong in the agents' folders beyond any agent's own reading of them: each folder for many
   * agents read whole, whichever agents it bears on, a markdown file in one said and not read; a YAML
   * file in an agent's folder or in one for many agents that is none of the six said and not read;
   * and a folder of keys that belongs to no agent said and not read, one of other files alone passed
   * over without a word. Checked once.
   */
  #folders(): Promise<void> {
    return this.#once("folders", async () => {
      const [folders, agents] = await Promise.all([this.#tree.folders(), this.#agents()]);
      const said = (ref: FileRef, message: string): void => {
        this.#problems.push(problemAt({ path: ref.path, level: ref.level }, undefined, message));
      };
      for (const [folder, files] of folders) {
        const shared = isShared(folder);
        if (shared || agents.has(folder)) {
          for (const [file, refs] of files) {
            const kind = kindOfFile(file);
            for (const ref of refs) {
              if (kind === undefined && isYaml(file)) said(ref, notAFolderFile(file));
              else if (shared && file.endsWith(".md")) said(ref, sharedMarkdown(folder, file));
              else if (shared && kind !== undefined) await this.#folderFile(ref, kind, true);
            }
          }
          continue;
        }
        const at = new Map<LayerLevel, string>();
        for (const ref of [...files.values()].flat()) if (isYaml(ref.name)) at.set(ref.level, ref.path.slice(0, ref.path.lastIndexOf("/") + 1));
        for (const [level, path] of at) this.#problems.push(problemAt({ path, level }, undefined, keysForNobody(folder)));
      }
    });
  }

  async definition(name: string, run?: RunAs): Promise<AgentDefinition | undefined> {
    const found = await this.#definition(name, run);
    return found === undefined || found.off ? undefined : found.item;
  }

  moved(): Promise<Moves> {
    return this.#tree.moves();
  }

  profiles(): Promise<ReadonlyMap<string, ProfileFolder>> {
    return this.#once("profiles", async () => {
      const { profiles, problems } = await readProfiles(this.#tree, await this.#tree.moves());
      this.#problems.push(...problems);
      return profiles;
    });
  }

  async toolsNamed(whole?: ReadonlySet<string>): Promise<{ name: string; what: "tool" | "family"; mapping: string; path: string; level: LayerLevel; line?: number }[]> {
    const folders = await this.#tree.folders();
    const out: { name: string; what: "tool" | "family"; mapping: string; path: string; level: LayerLevel; line?: number }[] = [];
    const agents = await this.#agents();
    for (const [folder, files] of folders) {
      if (!isShared(folder) && !agents.has(folder)) continue;
      for (const ref of files.get("tools.yml") ?? []) {
        const read = await this.#folderFile(ref, "tools", isShared(folder));
        for (const one of read?.tools ?? []) out.push({ name: one.name, what: one.what, mapping: one.mapping, path: read?.path ?? ref.path, level: ref.level, ...(one.line !== undefined ? { line: one.line } : {}) });
      }
    }
    if (whole === undefined || whole.size === 0) return out;
    // An agent of the earlier form, one file: each of those tools its header's `tools:` names, on the line it is written on. One with a `tools.yml` of its own is told at that file, above.
    for (const [agent, files] of agents) {
      if (files.whole === undefined || files.own.has("tools.yml")) continue;
      const found = await this.#whole(agent);
      if (found?.item === undefined || found.file === undefined) continue;
      const written = new WrittenItems(normalized(found.file.text).split("\n"), "tools", 1);
      for (const name of found.item.tools.filter((tool) => whole.has(tool))) {
        const line = written.find(name) ?? written.field;
        out.push({ name, what: "tool", mapping: "tools", path: found.file.path, level: found.file.level, ...(line !== undefined ? { line } : {}) });
      }
    }
    return out;
  }

  async pins(agent: string, run?: RunAs): Promise<{ file: string; problem?: Problem }[]> {
    const name = (await this.#tree.moves()).definition(agent);
    const config = await this.#tree.config();
    const problems = await this.#pinned();
    const def = (await this.#definition(name, run))?.item;
    const listed = config.pins.flatMap((pin, i) => {
      if (pin.agent !== name) return [];
      if (def?.keys.entry("context", "pins", [pin.file])?.state === "off") return [];
      const problem = problems.find((p) => p.at === i)?.problem;
      return [{ file: pin.file, ...(problem !== undefined ? { problem } : {}) }];
    });
    const seen = new Set(listed.map((p) => p.file));
    const folder = (await this.#folderPins(name, run)).filter((p) => !seen.has(p.file));
    return [...listed, ...folder];
  }

  /** A pinned file as a run looks for it: in the chat's folder, or failing that the turn's, as `attach` finds a `file:` name; its first line is enough to know it is there. */
  async #pinRead(path: string): Promise<FileRead> {
    const { scope } = this;
    const files = this.#tree.files;
    const read = await files.read(scope, path, { start: 1, end: 1 });
    if (read.status !== "missing" || !("chat" in scope)) return read;
    const turn = (await files.places(scope)).turn;
    return turn === undefined || path.startsWith(turn) ? read : files.read(scope, `${turn}${path}`, { start: 1, end: 1 });
  }

  /** What keeps a file pinned for an agent from being handed now, in a problem's words; none where it is there. */
  async #pinMessage(file: string, agent: string): Promise<string | undefined> {
    try {
      const read = await this.#pinRead(file);
      if (read.status === "read") return undefined;
      if (read.status === "refused") return `The host refused to read the file pinned for ${agent}, ${file} (${read.reason}), so ${agent} is handed nothing for it.`;
      return `The file pinned for ${agent}, ${file}, is not there, so ${agent} is handed nothing for it.`;
    } catch (error) {
      return `The file pinned for ${agent}, ${file}, could not be read (${error instanceof Error ? error.message : String(error)}), so ${agent} is handed nothing for it.`;
    }
  }

  /**
   * What is wrong with the levels' pins, each by its place in the list: a pin for an agent no
   * definition has, or a pinned file that is not where a run looks for it (the chat's folder, or
   * failing that the turn's, as `attach` finds a `file:` name). Neither stops a run: the agent is
   * handed what is there, and the Files page and each run that misses it say what is not. Checked once.
   */
  #pinned(): Promise<{ at: number; problem: Problem }[]> {
    return this.#once("pins", async () => {
      const [agents, config] = await Promise.all([this.#agentNames(), this.#tree.config()]);
      const checked = await Promise.all(config.pins.map(async (pin): Promise<string | undefined> => (agents.has(pin.agent) ? this.#pinMessage(pin.file, pin.agent) : `\`stack.pins\` pins ${pin.file} for ${pin.agent}, and no agent definition has that name, so nobody is handed it.`)));
      const found = config.pins.flatMap((pin, at) => {
        const message = checked[at];
        return message === undefined ? [] : [{ at, problem: problemAt(pin.at, pin.line, message) }];
      });
      this.#problems.push(...found.map((f) => f.problem));
      return found;
    });
  }

  /** The files an agent's own keys pin for it (`pins` in its `context.yml`, every level's), each with what keeps it from being handed now; checked once per run shape. */
  #folderPins(agent: string, run?: RunAs): Promise<{ file: string; problem?: Problem }[]> {
    return this.#once(`folder pins ${agent} ${runKey(run ?? GENERAL)}`, async () => {
      const found = await this.#definition(agent, run);
      const def = found?.item;
      if (def === undefined) return [];
      return Promise.all(
        def.keys.entries("context", "pins").flatMap((entry) => {
          if (entry.state !== "on") return [];
          return [
            this.#pinMessage(entry.name, agent).then((message) => {
              if (message === undefined) return { file: entry.name };
              const problem = problemAt({ path: entry.source.path, level: entry.source.level }, entry.source.line, message);
              if (run === undefined) this.#problems.push(problem);
              return { file: entry.name, problem };
            }),
          ];
        }),
      );
    });
  }

  async definitions(run?: RunAs): Promise<DefinitionView[]> {
    const names = [...(await this.#agents()).keys()].sort();
    const out: DefinitionView[] = [];
    for (const found of await Promise.all(names.map((n) => this.#definition(n, run)))) {
      const d = found?.item;
      if (found === undefined || d === undefined) continue;
      out.push({
        name: d.name,
        description: d.description,
        path: d.source.path,
        level: d.source.level,
        replaces: d.replaces,
        off: found.off,
        // Where it is read from one whole file alone, the file's path says where every part and key comes from; each part a whole file keeps from standing follows those in force.
        ...(d.form === "file" && d.parts.length === 1 && d.heldParts === undefined && d.sources.every((source) => source.path === d.source.path && source.heldBy === undefined)
          ? {}
          : { parts: [...d.parts.map((part) => ({ part: part.part, path: part.source.path, level: part.source.level, hash: part.source.hash })), ...(d.heldParts ?? []).map((part) => ({ ...part }))], sources: d.sources.map((source) => ({ ...source })) }),
        ...(d.model !== undefined ? { model: d.model } : {}),
        ...(d.effort !== undefined ? { effort: d.effort } : {}),
        ...(d.limits !== undefined && Object.keys(d.limits).length > 0 ? { limits: limitsWritten(d.limits) } : {}),
        ...(d.toolsAs !== undefined ? { toolsAs: d.toolsAs } : {}),
        tools: [...d.tools],
        reads: [...d.reads],
        given: [...d.given],
        ...(d.purposes !== undefined ? { purposes: Object.fromEntries(Object.entries(d.purposes).map(([purpose, names]) => [purpose, [...names]])) } : {}),
        ...(d.starts !== undefined ? { starts: [...d.starts] } : {}),
        ...(d.writer !== undefined ? { writer: d.writer } : {}),
        ...(d.tier !== undefined ? { tier: d.tier } : {}),
        ...(d.lane !== undefined ? { lane: d.lane } : {}),
        ...(d.standing !== undefined ? { standing: d.standing } : {}),
        ...(d.speaks !== undefined ? { speaks: [...d.speaks] } : {}),
        outOfReach: [...d.outOfReach],
      });
    }
    return out;
  }

  /** Where a missing definition would be: the nearest level's folder of definitions. */
  async #wouldBe(name: string): Promise<Pick<StackEntry, "path" | "level">> {
    const layers = await this.layers();
    for (const layer of [...layers].reverse()) {
      const folder = layer.folders.agents?.replace(/\/+$/, "");
      if (folder !== undefined) return { path: `${layer.mount}${folder}/${name}.md`, level: layer.level };
    }
    return { path: `${name}.md`, level: "chat" };
  }

  async #instructionEntries(name: string, where: StackEntry["where"]): Promise<StackEntry[]> {
    const files = await this.#instructions(name);
    if (files.length === 0) {
      const chat = (await this.layers()).find((l) => l.level === "chat");
      return [{ part: name, kind: "instruction", where, path: `${chat?.mount ?? ""}${name}.md`, level: "chat", replaces: [], left: "missing" }];
    }
    const layered = (await this.#tree.config()).layered.has(name);
    return files.map((f) => ({
      part: name,
      kind: "instruction",
      where,
      path: f.ref.path,
      level: f.ref.level,
      ...(f.file !== undefined ? { hash: f.file.hash } : {}),
      replaces: f.replaces,
      ...(layered ? { layered: true as const } : {}),
      ...(f.left !== undefined ? { left: f.left } : { text: f.item ?? "" }),
    }));
  }

  /**
   * What one entry of a `stack.instructions` list adds (`at`, its place in the list), read once for the
   * line it is written on: an instruction file by name, found as `reads:` finds one (`STYLE`,
   * `STYLE.md`); or the owner's files a path or a glob in the agents' view finds, in path order. An
   * entry that finds no file, or only agents' notes or generated files (they are not instructions,
   * §5.1, Y5), is a problem at its line; one that finds none is also in the stack, marked missing.
   */
  #listed(list: InstructionsList, at: number): Promise<Added> {
    const entry = list.entries[at] ?? "";
    const line = list.lines[at] ?? list.line;
    return this.#once(`instructions ${list.at.path}:${line ?? ""}\n${entry}`, async () => {
      const said = (message: string, entries: StackEntry[] = []): Added => {
        const problem = problemAt(list.at, line, message);
        this.#problems.push(problem);
        return { entries, problems: [problem] };
      };
      const notInstructions = `\`stack.instructions\` names ${entry}, which finds only agents' notes or generated files. Those are not instructions, so it adds nothing.`;
      if (!/[/*?[{]/.test(entry)) {
        const name = entry.replace(/\.md$/, "");
        const entries = await this.#instructionEntries(name, "opening");
        if ((await this.#instructions(name)).length > 0) return { entries, problems: [] };
        if ((await this.#tree.notYours("instructions")).has(name)) return said(notInstructions);
        return said(`\`stack.instructions\` names ${entry}, and no instruction file has that name, so it adds nothing.`, entries);
      }
      const path = entry.replace(/^(?:\.\/|\/)+/, "");
      const wild = path.search(/[*?[{]/);
      if (wild === -1) {
        const file = await this.#tree.read(path);
        if (file !== undefined && file.kind !== "yours") return said(notInstructions);
        const entries = [await this.#fileEntry(path, file, "missing")];
        // A file the host refused or failed to read is a problem of the read's own.
        if (file !== undefined || this.#tree.problems.some((problem) => problem.path === path)) return { entries, problems: [] };
        return said(`\`stack.instructions\` names ${entry}, and no file is there, so it adds nothing.`, entries);
      }
      // A glob looks below the folders it names before its first wildcard: under a mount, in that level alone (`FilesPort.find`).
      const slash = path.lastIndexOf("/", wild);
      const where = slash === -1 ? { pattern: path } : { path: path.slice(0, slash), pattern: path.slice(slash + 1) };
      let found: FoundFiles | Refused;
      try {
        // Every file it matches: the owner's own list, not an agent's search, so no find limit cuts it.
        found = await this.#tree.files.find(this.scope, { by: "glob", ...where, limit: Number.POSITIVE_INFINITY });
      } catch (error) {
        return said(`\`stack.instructions\` names ${entry}, which could not be looked for (${error instanceof Error ? error.message : String(error)}), so it adds nothing.`);
      }
      if (found.status === "refused") return said(`The host refused to look for ${entry} (${found.reason}), so \`stack.instructions\` adds nothing for it.`);
      const files = found.hits.filter((hit) => hit.type === "file");
      const yours = files.filter((hit) => hit.kind === "yours");
      // A search the host cut is said (R-183), with what it found before it stopped.
      const cut = found.stopped === undefined ? undefined : `The host stopped looking for ${entry} ${stoppedWhy(found.stopped)}, so \`stack.instructions\` adds only the files it found before then.`;
      if (yours.length === 0) return said(cut ?? (files.length === 0 ? `\`stack.instructions\` names ${entry}, and no file matches it, so it adds nothing.` : notInstructions));
      const entries = await Promise.all(yours.map(async (hit) => this.#fileEntry(hit.path, await this.#tree.read(hit.path), "broken")));
      return cut === undefined ? { entries, problems: [] } : said(cut, entries);
    });
  }

  /** An owner's file `stack.instructions` names by path, as a part of a stack; `unread` says why it is left out when it could not be read. */
  async #fileEntry(path: string, file: FileText | undefined, unread: "missing" | "broken"): Promise<StackEntry> {
    const layers = await this.layers();
    if (file === undefined) return { part: path, kind: "instruction", where: "opening", path, level: layers.find((l) => l.mount !== "" && path.startsWith(l.mount))?.level ?? "chat", replaces: [], left: unread };
    const off = (await this.#tree.config()).off.has(writtenKey(file.path, layers));
    const f = withLeft({ ref: { name: file.path, path: file.path, level: file.level }, replaces: [], off, file, item: file.text });
    return { part: file.path, kind: "instruction", where: "opening", path: file.path, level: file.level, hash: file.hash, replaces: [], ...(f.left !== undefined ? { left: f.left } : { text: file.text }) };
  }

  /** What the levels' `stack.instructions` add to `agent`'s stack, the farther level's lists first, each in its order: the lists for every agent when its definition reads an instruction file, and those for it by name. */
  async #addedFor(agent: string, readsInstructions: boolean): Promise<Added> {
    const lists = (await this.#tree.config()).instructions.filter((list) => (list.agent === undefined ? readsInstructions : list.agent === agent));
    const added = await Promise.all(lists.flatMap((list) => list.entries.map((_, at) => this.#listed(list, at))));
    return { entries: added.flatMap((a) => a.entries), problems: added.flatMap((a) => a.problems) };
  }

  /** Each agent a `stack.instructions` mapping gives a list to that no definition has: that list reaches no stack. Checked once. */
  #mappedToNobody(): Promise<void> {
    return this.#once("instructions for nobody", async () => {
      const [agents, config] = await Promise.all([this.#agentNames(), this.#tree.config()]);
      for (const list of config.instructions) {
        if (list.agent !== undefined && !agents.has(list.agent)) this.#problems.push(problemAt(list.at, list.line, `\`stack.instructions\` gives a list to ${list.agent}, and no agent definition has that name, so the list reaches no stack.`));
      }
    });
  }

  /**
   * Each name a definition's `reads:` gives that no instruction file has: a problem at the line the
   * name is written on, beside the stack's part marked missing. §5.2's own parts (`ALL-AGENTS`, the
   * rules, `AGENTS`, `WORLD`, `SIMULATION`, `WRITING`, `TURN`, `PRESET`) are aside: a chat starts
   * without them and gains them as the owner writes or accepts them, so one not yet written is no
   * mistake. Checked once for each definition.
   */
  #readsNothing(agent: string): Promise<void> {
    return this.#once(`reads ${agent}`, async () => {
      const found = await this.#definition(agent);
      const def = found?.item;
      if (found === undefined || def === undefined || found.off) return;
      // A name its whole file's header writes is found on the line it is written on; one a folder's `reads` gives, at its entry.
      const header = found.file === undefined ? undefined : { at: { path: found.file.path, level: found.file.level }, written: new WrittenItems(normalized(found.file.text).split("\n"), "reads", 1) };
      for (const read of def.reads) {
        const name = read.replace(/\.md$/, "");
        if (BEFORE_DEFINITION.includes(name) || AFTER_DEFINITION.includes(name) || (await this.#instructions(name)).length > 0) continue;
        const entry = def.keys.entry("context", "reads", [read])?.source;
        const at = header !== undefined && (entry === undefined || entry.path === header.at.path) ? { ...header.at, line: header.written.find(read) ?? header.written.field } : entry !== undefined ? { path: entry.path, level: entry.level, line: entry.line } : undefined;
        if (at === undefined) continue;
        this.#problems.push(problemAt(at, at.line, `\`reads:\` names ${read}, and no instruction file has that name, so ${agent}'s stack has nothing for it.`));
      }
    });
  }

  /**
   * The always-on rules naming `agent`, in force or not: those for every turn in the opening block, or those whose `turns:` name the situations at hand for the briefing. Shipped first, then global, character, chat; by name within a level.
   * A rule of `agent`'s own (`<rules>/<agent>/<name>.md`, not switched off) stands in place of the rule of its name, for it alone.
   */
  async #ruleEntries(agent: string, where: StackEntry["where"], situations?: readonly string[]): Promise<StackEntry[]> {
    const out: StackEntry[] = [];
    const states = await this.#ruleStates();
    for (const [name, state] of states) {
      const read = state.found.item;
      const rule = read?.rule;
      const of = listedOf(name);
      if (of.definition !== undefined ? of.definition !== agent : states.get(ownName(agent, name))?.found.off === false) continue;
      const agents = of.definition !== undefined ? [agent] : (rule?.agents ?? read?.agents ?? []);
      if ((rule?.when.trigger ?? read?.trigger) !== "always" || (agents !== "all" && !agents.includes(agent))) continue;
      const turns = rule?.turns;
      if (where === "opening" ? turns !== undefined : turns === undefined) continue;
      const these = turns === undefined || situations === undefined ? turns : turns.filter((t) => situations.includes(t));
      if (these !== undefined && these.length === 0) continue;
      out.push({
        part: itemKey("rules", name),
        kind: "rule",
        where,
        path: state.found.ref.path,
        level: state.found.ref.level,
        ...(state.found.file !== undefined ? { hash: state.found.file.hash } : {}),
        replaces: state.found.replaces,
        ...(state.inForce && rule !== undefined ? { text: withSkills(rule.text.text, await skillsText(this, rule.skills)) } : { left: state.why ?? "broken" }),
        ...(these !== undefined ? { situations: these } : {}),
      });
    }
    return out.sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || (a.part < b.part ? -1 : a.part > b.part ? 1 : 0));
  }

  async stack(asked: string, options: { situations?: readonly string[]; run?: RunAs } = {}): Promise<Stack> {
    const agent = (await this.#tree.moves()).definition(asked);
    const entries: StackEntry[] = [];
    // The problems of the `stack.instructions` entries that reach this stack: a run's start logs them. A pin's are its own (`pins`).
    const reached: Problem[] = [];
    const found = await this.#definition(agent, options.run);
    await this.#readsNothing(agent);
    const def = found?.item;
    if (found === undefined || def === undefined || found.off) {
      const where = found === undefined ? await this.#wouldBe(agent) : { path: found.ref.path, level: found.ref.level, ...(found.file !== undefined ? { hash: found.file.hash } : {}) };
      entries.push({ part: itemKey("agents", agent), kind: "definition", where: "opening", ...where, replaces: found?.replaces ?? [], left: found === undefined ? "missing" : found.off ? "off" : "broken" });
    } else {
      // `reads:` chooses the parts and §5.2 orders them, whatever order `reads:` names them in. A file
      // is given once however often it is named, and the definition's own file only as part 5 (R-105).
      const reads = [...new Set(def.reads.map((read) => read.replace(/\.md$/, "")))];
      const given = new Set([def.source.path, ...def.parts.map((one) => one.source.path)]);
      const add = (list: readonly StackEntry[]): void => {
        for (const entry of list) {
          if (given.has(entry.path)) continue;
          given.add(entry.path);
          entries.push(entry);
        }
      };
      const part = (name: string): Promise<StackEntry[]> => (name === RULES ? this.#ruleEntries(agent, "opening") : this.#instructionEntries(name, "opening"));
      for (const name of BEFORE_DEFINITION) if (reads.includes(name)) add(await part(name));
      // The files the levels' `stack.instructions` add, then each instruction file `reads:` names that §5.2
      // does not number, in `reads:`'s order: after part 4, before the definition. A file the config's
      // `stack.added` table adds for a turn (§5.2 part 7: `SWIPE`, `DELETE`) is the briefing's alone, given
      // on the turns it is for, never in the opening block.
      const config = await this.#tree.config();
      const forTurns = new Set([...config.added.values()].flat());
      const listed = await this.#addedFor(agent, reads.some((read) => read !== RULES));
      add(listed.entries);
      reached.push(...listed.problems);
      for (const name of reads) if (!BEFORE_DEFINITION.includes(name) && !AFTER_DEFINITION.includes(name) && !forTurns.has(name)) add(await part(name));
      // Its parts (section 3.3), each its own entry with its own file and hash: a whole file's body, `agents/<name>`, or each part of its folder.
      for (const one of def.parts) entries.push({ part: one.part, kind: "definition", where: "opening", path: one.source.path, level: one.source.level, hash: one.source.hash, replaces: one.part === itemKey("agents", agent) ? def.replaces : [], text: one.template.text, ...(one.layered !== undefined ? { layered: one.layered } : {}) });
      for (const name of AFTER_DEFINITION) if (reads.includes(name)) add(await part(name));
      if (def.given.includes(BRIEFING)) {
        const wanted = options.situations;
        const added = new Map<string, string[]>();
        for (const [situation, names] of config.added) {
          if (wanted !== undefined && !wanted.includes(situation)) continue;
          for (const name of names) added.set(name, [...(added.get(name) ?? []), situation]);
        }
        for (const [name, situations] of added) entries.push(...(await this.#instructionEntries(name, "briefing")).map((e) => ({ ...e, situations })));
        // Each workflow in force whose `situations:` names a situation at hand, its body whole; with none asked, each that names any, with those it names.
        for (const workflow of await this.#workflowsInForce()) {
          const these = wanted === undefined ? workflow.situations : workflow.situations?.filter((s) => wanted.includes(s));
          if (these === undefined || these.length === 0) continue;
          entries.push({ part: itemKey("workflows", workflow.name), kind: "workflow", where: "briefing", path: workflow.source.path, level: workflow.source.level, hash: workflow.source.hash, replaces: workflow.replaces, text: workflowText(workflow), situations: these });
        }
        entries.push(...(await this.#ruleEntries(agent, "briefing", wanted)));
      }
    }
    const paths = new Set(entries.map((e) => e.path));
    const own = [...this.#tree.problems, ...this.#problems].filter((p) => paths.has(p.path));
    return { agent, entries, problems: [...own, ...reached.filter((p) => !own.includes(p))] };
  }

  async skills(): Promise<SkillEntry[]> {
    const names = [...(await this.#tree.found("skills")).keys()].sort();
    return (await Promise.all(names.map((n) => this.#skill(n)))).flatMap((found) => {
      const skill = found?.item;
      return found === undefined || skill === undefined || found.off ? [] : [{ name: skill.name, description: skill.description, ...(skill.brief !== undefined ? { brief: skill.brief } : {}), source: skill.source, replaces: skill.replaces }];
    });
  }

  async skill(name: string): Promise<Skill | undefined> {
    const found = await this.#skill(name);
    return found === undefined || found.off ? undefined : found.item;
  }

  async workflows(): Promise<WorkflowEntry[]> {
    return (await this.#workflowsInForce()).map(({ body: _, ...entry }) => entry);
  }

  async workflow(name: string): Promise<Workflow | undefined> {
    const found = await this.#workflow(name);
    return found === undefined || found.off ? undefined : found.item;
  }

  part(name: string): Promise<PromptPart | undefined> {
    return this.#worded("prompts", name);
  }

  tool(name: string): Promise<PromptPart | undefined> {
    return this.#worded("tools", name);
  }

  async leavingOut(): Promise<{ tool: string; part: PromptPart }[]> {
    const names = [...(await this.#tree.found("tools")).keys()].sort();
    const found = await Promise.all(names.map((name) => this.#part("tools", name)));
    return names.flatMap((name, at) => {
      const part = found[at];
      return part === undefined || part.off || part.item?.leavesOut === undefined ? [] : [{ tool: listedOf(name).name, part: part.item }];
    });
  }

  async manifests(): Promise<ToolManifest[]> {
    const names = [...(await this.#tree.found("manifests")).keys()].filter((name) => name !== MCP).sort();
    return (await Promise.all(names.map((name) => this.#manifest(name)))).flatMap((found) => (found === undefined || found.off || found.item === undefined ? [] : [found.item]));
  }

  /** Every level's `mcp.json`, farther first: a nearer server replaces a farther one of its name; every file's problems join the Files page's. `stack.off: [tools/mcp]` leaves them all out. */
  #mcp(): Promise<McpRead[]> {
    return this.#once("mcp", async () => {
      const [found, config] = await Promise.all([this.#tree.found("manifests"), this.#tree.config()]);
      if (config.off.has(itemKey("manifests", MCP))) return [];
      const servers = new Map<string, McpRead>();
      for (const ref of found.get(MCP) ?? []) {
        const file = await this.#tree.read(ref.path);
        if (file === undefined) continue;
        const read = parseMcp(file);
        this.#problems.push(...read.problems);
        for (const server of read.servers) {
          // A farther level's server whose name differs from this one's only in `-` and `_` would bear the same tools' names: the nearer is read, the farther said.
          for (const farther of [...servers.values()]) {
            if (farther.path === server.path || farther.name === server.name || namespaceOf(farther.name) !== namespaceOf(server.name)) continue;
            servers.delete(farther.name);
            this.#problems.push({ path: farther.path, level: farther.level, message: `Server ${farther.name}: ${sameNamespace(server.name)}` });
          }
          servers.set(server.name, server);
        }
      }
      return [...servers.values()];
    });
  }

  mcpServers(): Promise<McpRead[]> {
    return this.#mcp();
  }

  /** Every level's `hooks.yml`, farther first, each in its written order: a nearer hook replaces a farther one of its name; those `stack.off` names (`hooks/<name>`) are left out; every file's problems join the Files page's. */
  hooks(): Promise<HookEntry[]> {
    return this.#once("hooks", async () => {
      const [layers, config] = await Promise.all([this.#tree.layers(), this.#tree.config()]);
      const hooks = new Map<string, HookEntry>();
      for (const layer of layers) {
        const folder = layer.folders.hooks?.replace(/\/+$/, "");
        if (folder === undefined) continue;
        const file = await this.#tree.read(`${layer.mount}${folder}/${HOOKS_FILE}`);
        if (file === undefined) continue;
        const read = parseHooks(file);
        this.#problems.push(...read.problems);
        for (const hook of read.hooks) {
          hooks.delete(hook.name);
          hooks.set(hook.name, hook);
        }
      }
      return [...hooks.values()].filter((hook) => !config.off.has(`hooks/${hook.name}`));
    });
  }

  async manifestFiles(): Promise<ManifestRead[]> {
    const names = [...(await this.#tree.found("manifests")).keys()].filter((name) => name !== MCP).sort();
    const out: ManifestRead[] = [];
    for (const found of await Promise.all(names.map((name) => this.#manifest(name)))) {
      if (found === undefined || found.off) continue;
      const { name, path, level } = found.ref;
      // A file the tree could not read says why among the tree's problems as well.
      const read = found.file === undefined ? undefined : parseManifest(found.file, name);
      out.push({ name, path, level, ...(read?.manifest !== undefined ? { manifest: read.manifest } : {}), ...(read?.written !== undefined ? { written: read.written } : {}), problems: read === undefined ? ["The file could not be read."] : read.problems.map((p) => p.message) });
    }
    return out;
  }

  async rule(name: string): Promise<Rule | undefined> {
    const found = (await this.#ruleStates()).get(name)?.found ?? (await this.#rule("examples", name));
    return found?.item?.rule;
  }

  async rules(switches?: SwitchesPort): Promise<RuleView[]> {
    const user = this.scope.user;
    const view = async (f: Found<ReadRule>, inForce: boolean, why: RuleView["why"]): Promise<RuleView> => {
      const when = f.item?.rule?.when;
      const runs = when?.trigger === "moment" ? when.command : undefined;
      // A rule's command stands as the host's switches say, asked as it is listed: without them it is off.
      const state = runs === undefined ? undefined : switches === undefined ? "off" : await switches.state(user, { kind: "rule-command", name: f.ref.name, target: runs });
      return {
        name: f.ref.name,
        ...(f.item?.title !== undefined ? { title: f.item.title } : {}),
        path: f.ref.path,
        level: f.ref.level,
        description: f.item?.description ?? "",
        agents: f.item?.agents ?? [],
        ...(f.item?.trigger !== undefined ? { trigger: f.item.trigger } : {}),
        ...(runs !== undefined && state !== undefined ? { command: { runs, state } } : {}),
        inForce,
        ...(why !== undefined ? { why } : {}),
        replaces: f.replaces,
        ...(f.item?.rule !== undefined && f.item.rule.skills.length > 0 ? { skills: [...f.item.rule.skills] } : {}),
      };
    };
    const views = await Promise.all([...(await this.#ruleStates()).values()].map((s) => view(s.found, s.inForce, s.why)));
    for (const name of [...(await this.#tree.found("examples")).keys()].sort()) {
      const found = await this.#rule("examples", name);
      if (found !== undefined) views.push(await view(found, false, found.item?.rule === undefined ? "broken" : "example"));
    }
    return views;
  }

  /**
   * The triggered rules in force (`always` rules are the stack's), as this read found the files. A
   * definition's own rule (`<rules>/<definition>/<name>.md`) is for it alone, under the rule's name;
   * the rule of that name is then not for that definition, where its own is not switched off. Each
   * comes with the whole text of the skills it names, as they stand now.
   */
  async #triggered(): Promise<Rule[]> {
    const states = await this.#ruleStates();
    const own = new Map<string, string[]>();
    for (const [name, s] of states) {
      const of = listedOf(name);
      if (of.definition !== undefined && !s.found.off) own.set(of.name, [...(own.get(of.name) ?? []), of.definition]);
    }
    const rules = [...states].flatMap(([name, s]) => {
      const rule = s.found.item?.rule;
      if (!s.inForce || rule === undefined || rule.when.trigger === "always") return [];
      const of = listedOf(name);
      if (of.definition !== undefined) return [{ ...rule, name: of.name, agents: [of.definition] }];
      const except = own.get(name);
      return [except !== undefined ? { ...rule, except } : rule];
    });
    return Promise.all(rules.map((rule) => this.#withSkills(rule)));
  }

  /** A rule with the whole text of the skills it names, as they stand now; as it is where it names none, or none of them is in force. */
  async #withSkills(rule: Rule): Promise<Rule> {
    const loaded = await skillsText(this, rule.skills);
    return loaded === "" ? rule : { ...rule, loaded };
  }

  async ruleRun(options: RuleRunOptions): Promise<RuleRun> {
    const { facts, memory, memoryOf, window, patternTime, ranOut, stops, command, commandFailed, commandWaiting, instance, toolFormerly, fresh } = options;
    const terms = { facts, patternTime, ...(memory !== undefined ? { memory } : {}), ...(memoryOf !== undefined ? { memoryOf } : {}), ...(window !== undefined ? { window } : {}), ...(ranOut !== undefined ? { ranOut } : {}), ...(stops !== undefined ? { stops } : {}), ...(command !== undefined ? { command } : {}), ...(commandFailed !== undefined ? { commandFailed } : {}), ...(commandWaiting !== undefined ? { commandWaiting } : {}), ...(instance !== undefined ? { instance } : {}), ...(toolFormerly !== undefined ? { toolFormerly } : {}) };
    const scope = this.scope;
    if ("chat" in scope) return createRuleRun({ scope, rules: await this.#triggered(), read: fresh?.(this.#reader(scope)) ?? this.#reader(scope), ...terms });
    // A scope of no chat has no rules to run (a job of no chat, C-23): its run is given none and reads none at any moment, whatever rule files its levels hold.
    if (!("session" in scope) || typeof scope.session !== "string") throw new Error("A rule run is a run's: a guidance read that names only the user, and no run's session, has none to hold rules for.");
    return createRuleRun({ scope: { user: scope.user, session: scope.session }, rules: [], read: () => Promise.resolve([]), ...terms });
  }

  /**
   * How a rule run reads the rules in force at each moment: the levels' config, the rules and what
   * their `needs:` name as they stand then (decision 16). Made here, outside the run's making, so it
   * holds nothing of what the run was made with (another run whose memory it shares, `memoryOf`).
   */
  #reader(scope: Scope): () => Promise<Rule[]> {
    return () => new TreeGuidance(this.#files, scope, this.#options).#triggered();
  }
}
