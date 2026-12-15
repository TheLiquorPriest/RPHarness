// An agent's opening block (§5.2, §10.2), made in one place for every agent (the lead, a sub-agent, a
// job's agent, the writer) and for the Files page, which lists exactly what the agent gets: its stack's
// opening parts in §5.2's order, its definition's body filled in; for a lead, the reply contract
// rendered for its connection's form; the guide of each family of tools it holds (`.tools/<family>.md`,
// R-66); each held tool's description, which its
// declaration carries in the cached front; the skills' index, for an agent that can call
// `skill_load`, of the skills listed for it, then the whole text of each that is always before it
// (its files' `skills`, as read for its run, say how each stands);
// the workflows' index, for an agent whose fixed list holds `workflow`, of the workflows in force
// that say when they fit; what its definition's `opening:` names, as the host answered when the
// session opened; and then what the briefing is handed, with the situations that add it. A pinned
// file is no part of it: a run's start hands it, read whole then (R-174).
import { createHash } from "node:crypto";
import { createInitialSystemMessage, toToolDeclaration, type Tool } from "@earendil-works/pi-ai";
import type { Wanted } from "../agents/attachments";
import { attach, type Given, joined } from "../agents/attachments";
import type { AgentRef, Environment, FilesPort, Log, RunAs, RunScope, Scope, StackPart } from "../contract";
import type { OpeningKey } from "../durable/context";
import type { AgentDefinition, Fields, FrontPart, Guidance, LinesPart, PromptPart, SkillChoices, Stack, StackEntry, StackSnapshot, TemplatePart, ToolStates } from "../files/api";
import { skillStanding } from "../files/definitions";
import { canUseTool, filterPermittedTools } from "../files/rights";
import { splitHeader } from "../files/header";
import { changes, changesText, snapshot } from "../files/stack";
import { listOnce } from "../files/template";
import type { OpeningSection } from "../loop/types";
import { promptTokens, tokensOf } from "../model/tokens";
import type { ReplyTags } from "../reply/tags";
import { SKILLS_PART } from "../files/skills";
import { SKILL_LOAD, skillsIndex } from "../tools/base/other";
import { WORKFLOW, WORKFLOWS_PART, workflowsIndex } from "../tools/base/workflow";
import { CODEMODE, CODEMODE_INDEX, scriptsIndex } from "../tools/codemode";
import { type HeldTool, type Registry, worded } from "../tools/registry";
import { toolTextOf } from "../tools/kit";
import { TOOL_USE, toolState } from "../tools/search";
import { lines, template } from "./means";
import type { Opening } from "./sessions";
import { formFor, type ReplyFormSetting, type Settings } from "./settings";

/** How what an agent is given by name beyond its own blocks is laid out (`.prompts/given.md`): the lead's and the writer's after their blocks, and what a lead's definition gives as its session opens. */
export const GIVEN_PART = "given";
/** How a chat message and a lore entry are laid out in what an agent is given (`.prompts/delegation.md`). */
export const DELEGATION_PART = "delegation";

/** The family `skill_load` belongs to, which a definition's `out_of_reach:` may keep from a search. */
const SKILLS_FAMILY = "skills";
/** The family of the file tools, whose holder is told its own folder. */
const FILES_FAMILY = "files";
/** The part that words the line of an agent's opening naming its own folder, and that line (`{{path}}`). */
export const OWN_FOLDER_PART = "own-folder";
const OWN_FOLDER_LINE = "own_folder";

/** How `given:` and a pin name a file (`file:scratch/scene.md`, §5.4). */
const FILE = "file:";

/**
 * Whether an agent can call `skill_load`, and so is given the skills' index (§5.4): it holds it, or
 * it holds `tool_use` and `skill_load` is not out of its reach (§6.8): its family kept out, or, where
 * its definition says more (`states`), the tool set off. The fixed list is not touched (R-65).
 */
export function canLoadSkills(tools: readonly { name: string }[], outOfReach: readonly string[], states?: ToolStates): boolean {
  const holds = (name: string): boolean => tools.some((tool) => tool.name === name);
  const out = states !== undefined ? toolState(states, { name: SKILL_LOAD, family: SKILLS_FAMILY }) === "off" : outOfReach.includes(SKILLS_FAMILY);
  return holds(SKILL_LOAD) || (holds(TOOL_USE) && !out);
}

export interface OpeningOf {
  guidance: Guidance;
  /** The agent, by its definition's name. */
  agent: string;
  /** Its definition in force; none when it is missing, off or broken, which its stack says. */
  definition: AgentDefinition | undefined;
  /** The tools it holds, as the registry holds them for its definition's list. */
  tools: readonly HeldTool[];
  /** The characters to a token its own counts are made at, on the connection it opens on: what the declarations its scripts can call are counted at. */
  ratio: number;
  /** Whether a name is a tool's: a family of that name has no guide of its own. */
  isTool(name: string): boolean;
  /** How skills stand before it in its run, as its files say for that run (`RunMeans.skills`; in the general run, its definition's `skills`); none where they say nothing, and every skill is listed. */
  skills: SkillChoices | undefined;
  /** A sub-agent's body fields (`fieldsOf`); none for a lead, whose block holds for the session. */
  fields?: Fields;
  /** For a lead: the reply contract, rendered for the form its connection's replies take. */
  contract?: { part: TemplatePart; form: ReplyFormSetting };
  /** The turn's situations, for the briefing's parts; none: every situation that could add one, each with its part. */
  situations?: readonly string[];
  /**
   * What its definition's `opening:` names, as found when the session opened, and the part that lays
   * out what an agent is given. None outside a session: those parts are listed without their text.
   */
  items?: { given: Given; layout: TemplatePart | undefined };
  /** Where a run's start says what of its stack cannot be used; a page's list says nothing. */
  log?: Log;
  /** Its own folder, which its opening names after its tools' guides (`ownFolderOf`); none where it holds no file tool or its host gives it none. */
  own?: string;
  /** The scenario this opening is built for (`RunAs`): passed to `guidance.stack`. */
  run?: RunAs;
}

/**
 * An agent's own folder as its host gives it (`Places.own`), where it holds a file tool, for its opening to name (`.prompts/own-folder.md`);
 * none where it holds none, so its host is not asked.
 */
export async function ownFolderOf(files: Pick<FilesPort, "places">, scope: RunScope, agent: AgentRef, tools: readonly { family: string }[]): Promise<string | undefined> {
  if (!tools.some((tool) => tool.family === FILES_FAMILY)) return undefined;
  return (await files.places(scope, agent)).own;
}

export interface OpeningBlock {
  /** Its text: every part in the opening, in order, but the tools' descriptions, which their declarations carry. */
  text: string;
  /** Its sections in order, as Pi's baseline `SystemEntry` stores them: joining their texts equals `text`. */
  sections: OpeningSection[];
  /** Every part, given or left out: the opening's, then the briefing's (`definitions.stack`). */
  parts: StackPart[];
  /** The stack as it was read: its briefing's parts for the turn's situations. */
  stack: Stack;
  /** The parts that are compared across a session, each with its text or why it is left out. */
  front: FrontPart[];
  /** What it holds, to keep with the session and compare a later block with. */
  snapshot: StackSnapshot;
  /** The skills' index it holds; empty when it holds none. */
  skills: string;
  /** The workflows' index it holds, for an agent whose fixed list holds `workflow`; empty when it holds none. */
  workflows: string;
  /** The reply contract as it holds it (a lead's). */
  contract?: string;
}

/**
 * What an agent is sent of an instruction file: its body. Its header block (`depths:`, `modes:`, what
 * the host's controls read) stays out of what the agent gets, and in the file for the host. A header
 * with no closing line is no header: the whole text goes.
 */
function sentOf(entry: StackEntry, text: string): string {
  if (entry.kind !== "instruction") return text;
  const split = splitHeader(text, { path: entry.path, level: entry.level });
  // An unclosed header reads as no lines and no body: then the whole text goes.
  const closed = split.has && (split.lines.length > 0 || split.body !== "");
  return closed ? split.body.replace(/^\n+/, "") : text;
}

/** A stack's entry as a part of the block: its own fields, without what only the stack keeps; an instruction file's text without its header block. */
function partOf(entry: StackEntry, text: string | undefined): StackPart {
  return {
    kind: entry.kind,
    part: entry.part,
    path: entry.path,
    level: entry.level,
    ...(entry.hash !== undefined ? { hash: entry.hash } : {}),
    where: entry.where,
    ...(entry.left !== undefined ? { left: entry.left } : {}),
    ...(text !== undefined ? { text: sentOf(entry, text).trimEnd() } : {}),
    ...(entry.situations !== undefined ? { situations: [...entry.situations] } : {}),
  };
}

/** A file's part of the block, from a part or a tool description in force; its text as laid out, without the line ends after it. */
function filePart(kind: StackPart["kind"], part: string, source: { path: string; level: StackPart["level"]; hash: string }, text: string): StackPart {
  return { kind, part, path: source.path, level: source.level, hash: source.hash, where: "opening", text: text.trimEnd() };
}

/** Encodes an opening part identifier into a Pi-valid section key (`/^[a-z][a-z0-9_-]*$/`, never `"instructions"`). */
function sectionKey(prefix: "part" | "desc" | "given", raw: string): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `${prefix}_${slug !== "" ? `${slug}_` : ""}${hash}`;
}

/** The one builder of an agent's opening block and of its list of parts: its parts as its definition words them (`Guidance.as`), where it has its own wording of one. */
export async function openingOf(o: OpeningOf): Promise<OpeningBlock> {
  const { definition, log } = o;
  const guidance = o.guidance.as(o.agent);
  const stack = await guidance.stack(o.agent, { ...(o.situations !== undefined ? { situations: o.situations } : {}), ...(o.run !== undefined ? { run: o.run } : {}) });
  for (const problem of stack.problems) log?.warn("A file of an agent's stack cannot be used.", { agent: o.agent, path: problem.path, problem: problem.message });
  const parts: StackPart[] = [];
  const front: FrontPart[] = [];
  const sections: OpeningSection[] = [];
  const usedKeys = new Set<string>();
  const addSection = (baseKey: string, text: string | undefined, of?: OpeningKey): void => {
    if (text === undefined) return;
    const trimmed = text.trimEnd();
    if (trimmed.trim() === "") return;
    let key = baseKey;
    for (let n = 2; usedKeys.has(key); n += 1) key = `${baseKey}_${n}`;
    usedKeys.add(key);
    sections.push({ key, text: trimmed, ...(of !== undefined ? { of } : {}) });
  };
  /** A part of the opening, which a later block is compared with. */
  const fronted = (part: StackPart, layered?: true): void => {
    parts.push(part);
    front.push({ part: part.part, path: part.path, level: part.level, ...(layered !== undefined ? { layered } : {}), ...(part.text !== undefined ? { text: part.text } : {}), ...(part.left !== undefined ? { left: part.left } : {}) });
    if (part.where === "opening" && part.kind !== "description" && part.left === undefined && part.text !== undefined) {
      const key = sectionKey("part", layered === true ? `${part.level}\n${part.part}` : part.part);
      addSection(key, part.text, { kind: "part", path: part.path, part: part.part, level: part.level });
    }
  };
  for (const entry of stack.entries) {
    if (entry.where !== "opening") continue;
    if (entry.kind !== "definition" || entry.left !== undefined || definition === undefined) {
      fronted(partOf(entry, entry.text), entry.layered);
      continue;
    }
    // Each part of its prompt is rendered alone, as the stack holds it (`4.01-definitions.md`, section 3.3): a whole file's body, or a part of its folder.
    const template = definition.parts.find((one) => one.part === entry.part && one.source.path === entry.path)?.template ?? definition.instructions;
    const rendered = template.render(o.fields);
    if (rendered.missing.length > 0) log?.warn("An agent's definition names fields nothing fills.", { agent: definition.name, fields: rendered.missing });
    fronted(partOf(entry, rendered.text), entry.layered);
  }
  let contract: string | undefined;
  if (o.contract !== undefined) {
    const { part, form } = o.contract;
    contract = joined([part.render({ form: form === "tags" ? { tags: true } : { two_step: true } }).text]);
    fronted(filePart("contract", `prompts/${part.name}`, part.source, contract));
  }
  // The guide of each family of the tools it holds, where its file is: how to call them (R-66).
  for (const family of new Set(o.tools.map((tool) => tool.family))) {
    if (o.isTool(family)) continue;
    const guide = template(await guidance.tool(family));
    if (guide !== undefined) fronted(filePart("guide", `tools/${family}`, guide.source, guide.render().text));
  }
  // Its own folder, where its host gives it one and it holds a file tool: one line, which a definition's own wording of the part words for it.
  if (o.own !== undefined) {
    const part = lines(await guidance.part(OWN_FOLDER_PART));
    const line = part?.line(OWN_FOLDER_LINE, { path: o.own });
    if (part !== undefined && line !== undefined && line.trim() !== "") fronted(filePart("guide", `prompts/${OWN_FOLDER_PART}`, part.source, line));
  }
  // Each held tool of RPH's own, described by its file: the description its declaration carries, as the file has it now.
  for (const tool of o.tools) {
    if (tool.from !== "rph") continue;
    const file = await guidance.tool(tool.name);
    if (file !== undefined) fronted(filePart("description", `tools/${tool.name}`, file.source, toolTextOf(file, (await tool.fieldsFor?.(guidance)) ?? {})?.description ?? tool.description));
  }
  // What a holder of code mode's scripts can call: the declarations of the tools that give data, and a line for the rest.
  const scripted = o.tools.find((tool) => tool.name === CODEMODE && tool.from === "rph");
  const scriptsPart = scripted === undefined ? undefined : template(await guidance.part(CODEMODE_INDEX));
  if (scripted !== undefined && scriptsPart !== undefined) {
    const index = scriptsIndex(scriptsPart, o.tools, scripted.listing, o.ratio);
    if (index.trim() !== "") fronted(filePart("guide", `prompts/${CODEMODE_INDEX}`, scriptsPart.source, index));
  }
  const skills = await skillsIndex(guidance, canLoadSkills(o.tools, definition?.outOfReach ?? [], definition?.toolStates), (skill) => skillStanding(skill, o.skills).mode);
  const skillsPart = skills === "" ? undefined : await guidance.part(SKILLS_PART);
  if (skillsPart !== undefined) {
    parts.push(filePart("skills", `prompts/${SKILLS_PART}`, skillsPart.source, skills));
    addSection("skills", skills, { kind: "skills" });
  }
  // The workflows that say when they fit, for an agent whose fixed list holds the tool that loads one: after the skills, as the session opens.
  const workflows = o.tools.some((tool) => tool.name === WORKFLOW) ? await workflowsIndex(guidance) : "";
  const workflowsPart = workflows === "" ? undefined : await guidance.part(WORKFLOWS_PART);
  if (workflowsPart !== undefined) {
    parts.push(filePart("workflows", `prompts/${WORKFLOWS_PART}`, workflowsPart.source, workflows));
    addSection("workflows", workflows, { kind: "workflows" });
  }
  // What its definition's `opening:` names: given once, as the session opens (§8.2, R-163).
  for (const ref of definition?.opening ?? []) {
    const at = { kind: "given" as const, part: ref, path: definition?.source.path ?? "", level: definition?.source.level ?? "chat", where: "opening" as const };
    if (o.items === undefined) {
      parts.push(at);
      continue;
    }
    const found = o.items.given.blocks.find((block) => block.name === ref);
    if (found === undefined) {
      parts.push({ ...at, left: "missing" });
      continue;
    }
    const text = o.items.layout === undefined ? found.text : joined([o.items.layout.render({ attachments: [{ name: found.name, text: found.text }] }).text]);
    parts.push({ ...at, hash: createHash("sha256").update(text).digest("hex"), text });
    addSection(sectionKey("given", ref), text);
  }
  for (const entry of stack.entries) if (entry.where === "briefing") parts.push(partOf(entry, entry.text));
  const text = joined(parts.flatMap((part) => (part.where === "opening" && part.kind !== "description" && part.left === undefined && part.text !== undefined ? [part.text] : [])));
  return { text, sections, parts, stack, front, snapshot: snapshot(o.agent, front), skills, workflows, ...(contract !== undefined ? { contract } : {}) };
}

/**
 * What of a block made earlier no longer stands, given the same agent's block made now from the files
 * as they stand (§5.2, §10.2): each part changed, with its whole current text, or off, in the
 * `notices` part's `file_changed` and `file_off` lines; then, when the skills' index is another, its
 * `skills_changed` line and the index as it stands; then the same of the workflows' index. Empty when
 * all of it stands.
 */
export function changedText(made: { snapshot: StackSnapshot; skills?: string; workflows?: string }, now: OpeningBlock, notices: PromptPart | undefined): string {
  const files = changesText(changes(made.snapshot, now.front), notices);
  const workflows = workflowsChangedText(made.workflows, now.workflows, notices);
  if (now.skills === (made.skills ?? "")) return joined([files, workflows]);
  const line = notices?.format === "lines" ? notices.line("skills_changed", now.skills !== "" ? { listed: true } : {}) : undefined;
  return joined([files, line ?? "", now.skills, workflows]);
}

/**
 * The workflows' index a block made earlier holds no longer standing, as a session's lead holds it
 * still (`Opening.workflows`): the `notices` part's `workflows_changed` line, then the index as it
 * stands now. Empty when the index made then is the index made now.
 */
export function workflowsChangedText(made: string | undefined, now: string, notices: PromptPart | undefined): string {
  if (now === (made ?? "")) return "";
  const line = notices?.format === "lines" ? notices.line("workflows_changed", now !== "" ? { listed: true } : {}) : undefined;
  return joined([line ?? "", now]);
}

/** What a block made earlier is compared by: what each of its parts held, and the skills' index it held (none: it held none). Plain JSON, kept with what it was made for. */
export interface OpeningMark {
  snapshot: StackSnapshot;
  skills?: string;
}

/**
 * What of a block made earlier no longer stands as the files stand now (§5.2, §10.2), by name: each
 * file changed or now given that was not (`changed`), each no longer given (`off`), and whether the
 * skills' index is another (`skills`).
 */
export interface GuidanceChange {
  changed: string[];
  off: string[];
  skills?: true;
}

/** What changed between a block made earlier and the same agent's block made now from the files as they stand; none where all of it stands. */
export function guidanceChange(made: OpeningMark, now: OpeningBlock): GuidanceChange | undefined {
  const files = changes(made.snapshot, now.front);
  const skills = now.skills !== (made.skills ?? "");
  if (files.length === 0 && !skills) return undefined;
  const changed = new Set<string>();
  const off = new Set<string>();
  for (const file of files) (file.change === "off" ? off : changed).add(file.path);
  return { changed: [...changed], off: [...off], ...(skills ? { skills: true as const } : {}) };
}

/** The baseline sections of a kept `Opening`, falling back to one section for openings written by an earlier build without per-part sections. */
export function openingSectionsOf(opening: Pick<Opening, "text" | "sections">): OpeningSection[] {
  if (opening.sections !== undefined) return [...opening.sections];
  const trimmed = opening.text.trimEnd();
  return trimmed.trim() === "" ? [] : [{ key: "opening", text: trimmed }];
}

/**
 * The desired Pi prompt sections for an ongoing run or continuing session whose baseline is `made`
 * and whose current block from the files is `now`: preserves `opening:` given items (read once when
 * opened), includes any changed tool description file as an update section, and orders keys already
 * in `made` first in their baseline order so Pi emits one minimal patch instead of a reorder pair.
 * For an earlier-build `Opening` with no per-part sections, keeps the single baseline section and
 * appends only the parts that changed since `made.snapshot`.
 */
export function desiredSections(made: { text?: string; snapshot: StackSnapshot; sections?: readonly OpeningSection[]; skills?: string; workflows?: string }, now: OpeningBlock): OpeningSection[] {
  if (made.sections === undefined) {
    const out: OpeningSection[] = [];
    const base = (made.text ?? "").trimEnd();
    if (base.trim() !== "") out.push({ key: "opening", text: base });
    for (const c of changes(made.snapshot, now.front)) {
      if (c.change === "off" || c.text === undefined) continue;
      out.push({ key: sectionKey("part", `${c.level}\n${c.part}`), text: c.text.trimEnd(), of: { kind: "part", path: c.path, part: c.part, level: c.level } });
    }
    if (now.skills !== (made.skills ?? "") && now.skills.trim() !== "") out.push({ key: "skills", text: now.skills.trimEnd(), of: { kind: "skills" } });
    if (now.workflows !== (made.workflows ?? "") && now.workflows.trim() !== "") out.push({ key: "workflows", text: now.workflows.trimEnd(), of: { kind: "workflows" } });
    return out;
  }
  const byKey = new Map<string, OpeningSection>();
  for (const s of now.sections) byKey.set(s.key, s);
  // Preserve `opening:` given items (read once at session open, never re-read on updates).
  for (const s of made.sections) if (s.key.startsWith("given_") && !byKey.has(s.key)) byKey.set(s.key, s);
  // Changed tool description files (declared on tools, not in baseline text) become update sections when they differ from `made.snapshot`.
  const descriptions = new Set(now.parts.filter((p) => p.kind === "description").map((p) => p.part));
  for (const c of changes(made.snapshot, now.front)) {
    if (!descriptions.has(c.part) || c.change === "off" || c.text === undefined) continue;
    const key = sectionKey("desc", c.part);
    byKey.set(key, { key, text: c.text.trimEnd(), of: { kind: "part", path: c.path, part: c.part, level: c.level } });
  }
  // Keep keys already in `made.sections` in their baseline order, then append any newly added keys.
  const ordered: OpeningSection[] = [];
  const seen = new Set<string>();
  for (const s of made.sections) {
    const cur = byKey.get(s.key);
    if (cur !== undefined) {
      ordered.push(cur);
      seen.add(s.key);
    }
  }
  for (const [key, s] of byKey) if (!seen.has(key)) ordered.push(s);
  return ordered;
}

/** What changed between a session's kept opening `made` and the current files `now` + declared tools `nowTools`, weighed at `ratio` for `sessions.openingChangedShare`. */
export interface OpeningChangeShare {
  hasChange: boolean;
  changed: number;
  whole: number;
  change: GuidanceChange | undefined;
}

/**
 * Compares a lead's kept opening `made` against the current block `now` and current declared tools
 * `nowTools`, weighing changed/new opening parts and changed/new tool declarations at pi-ai's
 * estimate (`ratio`) over the whole new opening (`now` text + `nowTools`). Parts switched off and
 * removed tools count 0 in `changed`.
 */
export function openingChangedShare(made: Opening, now: OpeningBlock, nowTools: readonly Tool[], ratio: number): OpeningChangeShare {
  const files = changes(made.snapshot, now.front);
  const descriptions = new Set(now.parts.filter((p) => p.kind === "description").map((p) => p.part));
  let changed = 0;
  for (const c of files) {
    if (c.change === "off" || descriptions.has(c.part) || c.text === undefined) continue;
    changed += tokensOf(c.text, ratio);
  }
  const skillsChanged = now.skills !== (made.skills ?? "");
  if (skillsChanged && now.skills !== "") changed += tokensOf(now.skills, ratio);
  const workflowsChanged = now.workflows !== (made.workflows ?? "");
  if (workflowsChanged && now.workflows !== "") changed += tokensOf(now.workflows, ratio);
  const changedTools: Tool[] = [];
  for (const tool of nowTools) {
    const prev = made.declared[tool.name];
    const decl = toToolDeclaration(tool);
    if (prev === undefined || JSON.stringify(decl) !== JSON.stringify(toToolDeclaration({ name: tool.name, description: prev.description, parameters: prev.parameters }))) {
      changedTools.push(decl);
    }
  }
  if (changedTools.length > 0) changed += promptTokens([{ role: "system", content: "", toolsAdded: changedTools, timestamp: 0 }], ratio, 0);
  const nowNames = nowTools.map((t) => t.name);
  const toolsChanged = changedTools.length > 0 || made.tools.length !== nowNames.length || made.tools.some((name, at) => nowNames[at] !== name);
  const wholeMessage = createInitialSystemMessage(now.text === "" ? undefined : now.text, nowTools.map(toToolDeclaration));
  let whole = wholeMessage === undefined ? 0 : promptTokens([wholeMessage], ratio, 0);
  for (const s of made.sections ?? []) if (s.key.startsWith("given_") && !now.sections.some((n) => n.key === s.key)) whole += tokensOf(s.text, ratio);
  const hasChange = files.length > 0 || skillsChanged || workflowsChanged || toolsChanged;
  return { hasChange, changed, whole, change: guidanceChange(made, now) };
}

/** Whether a lead's opening should be remade afresh under `sessions.openingChangedShare` (`share`; undefined = `none`, only at Apply now). */
export function shouldRemakeOpening(share: number | undefined, measured: Pick<OpeningChangeShare, "hasChange" | "changed" | "whole">): boolean {
  if (!measured.hasChange || share === undefined) return false;
  if (share === 0) return true;
  return measured.whole === 0 ? measured.changed > 0 : measured.changed / measured.whole > share;
}

/** The `notices` part's `guidance_changed` line, for an agent whose opening was made afresh after a change: what changed, by name. Empty where the part words none. */
export function guidanceChangedLine(change: GuidanceChange, notices: LinesPart | undefined): string {
  const fields = {
    changed_count: change.changed.length,
    off_count: change.off.length,
    ...(change.changed.length > 0 ? { changed: listOnce(change.changed) } : {}),
    ...(change.off.length > 0 ? { off: listOnce(change.off) } : {}),
    ...(change.skills === true ? { skills: true } : {}),
  };
  return notices?.line("guidance_changed", fields)?.trimEnd() ?? "";
}

/**
 * The files pinned for an agent, as a run's start hands them, read whole then (R-174): each told to
 * the host as a pin. Each that cannot be handed is logged by the run, in its own words, naming the
 * file and the agent it is pinned for.
 */
export async function pinsOf(guidance: Guidance, agent: string, log: Log, run?: RunAs): Promise<Wanted[]> {
  const pins = await guidance.pins(agent, run);
  for (const pin of pins) if (pin.problem !== undefined) log.warn("A file pinned for an agent cannot be handed.", { agent, file: pin.file, problem: pin.problem.message });
  return pins.map((pin) => ({ ref: `${FILE}${pin.file}`, from: "pin" as const }));
}

/** The tag names a reply contract's header gives, when it gives both. */
export function tagsOf(header: Readonly<Record<string, unknown>>): ReplyTags | undefined {
  const tags = header["tags"];
  if (typeof tags !== "object" || tags === null || Array.isArray(tags)) return undefined;
  const { reply, intent } = tags as Record<string, unknown>;
  return typeof reply === "string" && typeof intent === "string" ? { reply, intent } : undefined;
}

/** What a lead's opening block is made from: as its session's first turn makes it, or as the owner's "Apply now" makes it afresh at his press (R-119). */
export interface LeadOpeningOf {
  env: Environment;
  scope: Scope;
  /** The lead, as the reader of what its definition's `opening:` names. */
  lead: AgentRef;
  guidance: Guidance;
  definition: AgentDefinition;
  /** The tools the session's runs hold, as the turn registers them. */
  registry: Registry;
  settings: Settings;
  /** The connection the lead runs on, for the form its replies take. */
  connection: { id: string | null; name: string | null };
  contract: TemplatePart | undefined;
  /** A slice of the prompt by its name as written, for what `opening:` names of it. */
  slice: (ref: string, reader: AgentRef) => Promise<string | undefined>;
  /** The characters to a token the lead's own counts are made at, on `connection`. */
  ratio: number;
  /** The scenario the lead is opened for (`RunAs`). */
  run?: RunAs;
}

/**
 * A lead's opening block, which holds still for the session (§5.2, §10.2), made by the one builder;
 * what its definition's `opening:` names is asked of the host once, here (§8.2, R-163). Or why it
 * cannot be made: the reply's form is the tags and the contract names none.
 */
export async function leadOpening(o: LeadOpeningOf): Promise<Opening | "no-tags"> {
  const { env, guidance, definition, registry, settings, contract } = o;
  const { form, stream } = formFor(settings, o.connection);
  let tags: ReplyTags | undefined;
  let intentFile: string | undefined;
  if (contract !== undefined) {
    tags = tagsOf(contract.header);
    const file = contract.header["intent_file"];
    intentFile = typeof file === "string" && file !== "" ? file : undefined;
  }
  if (form === "tags" && tags === undefined) return "no-tags";
  // Its tools as its definition words them, filtered by its rights (`4.01-definitions.md`, section 5), which its session declares from now on.
  const permitted = filterPermittedTools(registry.hold(definition.tools).tools, definition, { registry, played: o.lead.plays !== undefined });
  const held = await worded(permitted, guidance.as(definition.name));
  const [layout, delegation] = await Promise.all([guidance.as(definition.name).part(GIVEN_PART), guidance.as(definition.name).part(DELEGATION_PART)]);
  const items = await attach({ env, scope: o.scope, lines: lines(delegation), most: settings.perCall, moment: { task: "" }, slice: o.slice }, o.lead, definition.opening.map((ref) => ({ ref, from: "opening" as const })));
  if (items.missing.length > 0) env.log.warn("What the lead's definition gives as its session opens could not be found.", { agent: definition.name, missing: items.missing });
  // The skills and the workflows in the block stand as the session opened it, and the briefing says when either list no longer does. Its own folder is named where its host gives it one.
  const own = await ownFolderOf(env.files, o.scope, o.lead, held);
  const block = await openingOf({ guidance, agent: definition.name, definition, tools: held, ratio: o.ratio, isTool: (name) => registry.has(name), skills: definition.skills, ...(contract !== undefined ? { contract: { part: contract, form } } : {}), items: { given: items, layout: template(layout) }, log: env.log, ...(own !== undefined ? { own } : {}), ...(o.run !== undefined ? { run: o.run } : {}) });
  // What `opening:` named that was found, as the block holds it: what the lead is handed of it.
  const opened = block.parts.flatMap((part) => (part.kind === "given" && part.where === "opening" && part.text !== undefined ? [{ name: part.part, chars: part.text.length }] : []));
  // Record tools whose `right` is closed to this scenario as `"off"` in `opening.states`, so `tool_search` and `tool_use` never surface them while the session is open, while tools that WERE open when the session opened are still checked live at call time by `TurnGate`.
  const closedByRight = Object.fromEntries(
    registry
      .all()
      .filter((tool) => !canUseTool(definition, tool, { registry, played: o.lead.plays !== undefined }))
      .map((tool) => [tool.name, "off" as const]),
  );
  const hasClosedByRight = Object.keys(closedByRight).length > 0;
  const states: ToolStates | undefined = !hasClosedByRight
    ? definition.toolStates
    : definition.toolStates !== undefined && definition.toolStates.sections.length > 0
      ? { sections: [{ tools: closedByRight, families: {} }, ...definition.toolStates.sections] }
      : { sections: [{ tools: closedByRight, families: Object.fromEntries(definition.outOfReach.map((family) => [family, "out" as const])) }] };
  return {
    text: block.text,
    sections: block.sections,
    snapshot: block.snapshot,
    ...(block.skills !== "" ? { skills: block.skills } : {}),
    ...(block.workflows !== "" ? { workflows: block.workflows } : {}),
    tools: held.map((tool) => tool.name),
    given: [...definition.given],
    ...(opened.length > 0 ? { items: opened } : {}),
    outOfReach: [...definition.outOfReach],
    ...(states !== undefined ? { states } : {}),
    declared: Object.fromEntries(held.map((tool) => [tool.name, { description: tool.description, parameters: tool.parameters, ...(tool.leftOut !== undefined ? { leftOut: [...tool.leftOut] } : {}) }])),
    form,
    stream,
    ...(tags !== undefined ? { tags } : {}),
    ...(intentFile !== undefined ? { intentFile } : {}),
    ...(block.contract !== undefined && block.contract !== "" ? { contract: block.contract } : {}),
  };
}
