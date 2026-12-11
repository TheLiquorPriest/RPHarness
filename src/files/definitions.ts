// Agent definitions (§5.4): a header that says what the agent runs on, holds, reads and is given,
// what it is given for each purpose a start may name, and who writes the reply when it hands the
// prose on, and a body that is its instructions. A field the code cannot read is reported and left
// out; a definition is broken (not used) only when its header or its body cannot be read at all. A
// body that names a field no run fills (`BODY_FIELDS`) is reported, and the field is put in empty.
//
// The header's lists of names, and the lists `purposes:` maps each purpose to, are written one name
// to a line or as one bracketed list. A bracketed list is cut only at the commas outside brackets,
// parentheses and braces, so every name stays whole (R-134): the plan's own
// `given: [chat:history[scene], world:scene(full, map)]` holds two names, where YAML alone refuses
// the first and cuts the second in two.

import type { DefinitionKeySource, DefinitionLimitsView, DefinitionPartView, Effort, FileText, JsonValue, LayerLevel, SkillMode, ToolsAs } from "../contract/index";
import { AT_HAND_MARK, FIRST_MARK } from "../agents/attachments";
import type { AgentDefinition, DefinitionKeys, DefinitionLimits, DefinitionPart, DefinitionSizes, Fields, Problem, Replaced, ReplyRights, RunAs, SessionRightState, SessionRights, SkillChoices, Template } from "./api";
import { BODY_FIELDS, DEFINITION_FIELDS, DRAW_TOOL, NAME, SKILL_MODES } from "./api";
import { beforeNothing, emptySection, EVERY, type FolderFile, type FolderFileKind, FOLDER_FILES, isPattern, NEEDS_DESCRIPTION, OWN_PART, partHeader, pathText, promptNothing, type SectionKeys, SYSTEM_PROMPT, type WrittenEntry } from "./folder";
import type { At, Split } from "./header";
import { fieldLine, isMapping, nameList, normalized, problemAt, splitHeader, unknownFields } from "./header";
import { type Moves, NO_MOVES } from "./moved";
import { type Chain, Keys, type Ordered, type Place, withPromptBase } from "./order";
import { parseTemplate } from "./template";
import { itemKey, LEVEL_ORDER } from "./tree";

const EFFORTS: readonly Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const TOOLS_AS: readonly ToolsAs[] = ["auto", "native", "text"];

/** The limits a definition can set; `time` and `callTime` are in seconds there. */
const LIMITS = ["calls", "tokensIn", "tokensOut", "time", "callTokensIn", "callTokensOut", "callTime", "toolRounds", "toolsPerAnswer", "toolsAtOnce", "messages"] as const;

/** The header's fields that hold lists of names. */
const LISTS = ["tools", "out_of_reach", "reads", "given", "opening", "starts"] as const;

/** Limits as the header and the settings write them, `time` and `callTime` in seconds, from the milliseconds the harness holds them in. */
export function limitsWritten(limits: DefinitionLimits): DefinitionLimitsView {
  const { time, callTime, ...rest } = limits;
  return { ...rest, ...(time !== undefined ? { time: time / 1000 } : {}), ...(callTime !== undefined ? { callTime: callTime / 1000 } : {}) };
}

/** How a skill stands before an agent in its run, and the entry of its files' `skills` that says so (a folder's `skills.yml`, a whole file's header): the skill's own, or `*`; none where neither is there, and it is listed. */
export interface SkillStanding {
  mode: SkillMode;
  /** The entry that says so: the skill's name, or `*`. Absent for the default. */
  entry?: string;
}

/** `*` in an agent's `skills`: every skill it does not name. */
export const EVERY_SKILL = "*";

/**
 * How a skill stands before an agent in its run (series 1.2.1's design of agents, item 5), by its
 * files' `skills` as read for that run (`AgentDefinition.skills`, `RunMeans.skills`): the skill's own
 * entry, then `*`, and else `listed`, which is how every skill stood before there were modes.
 */
export function skillStanding(skill: string, skills: SkillChoices | undefined): SkillStanding {
  for (const entry of [skill, EVERY_SKILL]) {
    const mode = skills !== undefined && Object.hasOwn(skills, entry) ? skills[entry] : undefined;
    if (mode !== undefined) return { mode, entry };
  }
  return { mode: "listed" };
}

/** A list field's line when its value is a bracketed list, up to and with its `[`. */
const LIST_START = new RegExp(`^(?:${LISTS.join("|")})[ \\t]*:[ \\t]+\\[`);

/** The header's fields that map each of their keys to a list of names. */
const MAPS = ["purposes"] as const;

/** The line of a field that maps its keys to lists of names, up to and with its colon. */
const MAP_START = new RegExp(`^(?:${MAPS.join("|")})[ \\t]*:`);

/** Inside an item of a list, the mark that closes each opening one. */
const CLOSES: Readonly<Record<string, string | undefined>> = { "[": "]", "(": ")", "{": "}" };

/** Where an item of a bracketed list stands: its line among the header's, and its first and past-last columns. */
interface Span {
  line: number;
  from: number;
  to: number;
}

/**
 * The bracketed list whose `[` is at column `at` of `lines[first]`, cut into items at the commas
 * outside brackets, parentheses and braces: where each item stands that YAML would refuse or cut
 * (one that holds a bracket, a brace or a comma, unless it is quoted or is a list or a mapping
 * itself), the line the list ends on and the column past its `]`. Undefined when the list does not
 * close, a later line of it is not indented, something other than a comment follows it (unless it
 * is `inside` a mapping, which goes on after it), or such an item runs onto a second line: YAML
 * reads those as it always has, and reports them at their line.
 */
function cutList(lines: readonly string[], first: number, at: number, inside = false): { cut: Span[]; last: number; end: number } | undefined {
  const cut: Span[] = [];
  /** The marks that close what is open inside the item being read, innermost last. */
  const closers: string[] = [];
  /** The item being read: where its first and last marks stand, its first mark, and whether YAML would cut it. */
  let item: { line: number; from: number; lastLine: number; to: number; first: string; cuts: boolean } | undefined;
  let quote: string | undefined;
  for (let n = first; n < lines.length; n++) {
    const line = lines[n] ?? "";
    // YAML reads the later lines of a list only when they are indented.
    if (n > first && /^[^ \t#]/.test(line)) return undefined;
    for (let i = n === first ? at + 1 : 0; i < line.length; i++) {
      const c = line.charAt(i);
      if (quote !== undefined) {
        // `\"` inside double quotes, and `''` inside single ones, do not close them.
        if (quote === '"' && c === "\\") i++;
        else if (c === quote && quote === "'" && line.charAt(i + 1) === "'") i++;
        else if (c === quote) quote = undefined;
        continue;
      }
      if (c === "#" && (i === 0 || line.charAt(i - 1) === " " || line.charAt(i - 1) === "\t")) break;
      if (c === " " || c === "\t") continue;
      if (closers.length === 0 && (c === "," || c === "]")) {
        if (item?.cuts === true && !"\"'[{".includes(item.first)) {
          if (item.lastLine !== item.line) return undefined;
          cut.push({ line: item.line, from: item.from, to: item.to });
        }
        item = undefined;
        if (c === ",") continue;
        if (inside) return { cut, last: n, end: i + 1 };
        return /^(?:[ \t]*|[ \t]+#.*)$/.test(line.slice(i + 1)) ? { cut, last: n, end: i + 1 } : undefined;
      }
      if (item === undefined) {
        item = { line: n, from: i, lastLine: n, to: i + 1, first: c, cuts: false };
        // As in YAML, a quote opens a quoted item only at its start.
        if (c === "'" || c === '"') {
          quote = c;
          continue;
        }
      }
      const closer = CLOSES[c];
      if (closer !== undefined) closers.push(closer);
      else if ((c === "]" || c === ")" || c === "}") && closers.pop() !== c) return undefined;
      if ("[]{},".includes(c)) item.cuts = true;
      item.lastLine = n;
      item.to = i + 1;
    }
  }
  return undefined;
}

/**
 * The bracketed lists of a field that maps its keys to lists of names (`purposes:`), read from
 * column `at` of `lines[first]`, past the field's colon: on its own line as `{ key: [a, b] }`, or on
 * the indented lines under it, one `key: [a, b]` each. Each list that follows a key's colon is cut
 * as `cutList` cuts one. Undefined where one of them cannot be cut.
 */
function cutMap(lines: readonly string[], first: number, at: number): { cut: Span[]; last: number } | undefined {
  const cut: Span[] = [];
  let quote: string | undefined;
  let last = first;
  let n = first;
  let i = at;
  while (n < lines.length) {
    const line = lines[n] ?? "";
    // The field goes on over the indented lines under it.
    if (n > first && /^[^ \t#]/.test(line)) break;
    last = n;
    const c = line.charAt(i);
    // At a line's end, or at a comment, the field goes on at the next line.
    if (i >= line.length || (quote === undefined && c === "#" && (i === 0 || line.charAt(i - 1) === " " || line.charAt(i - 1) === "\t"))) {
      n += 1;
      i = 0;
      continue;
    }
    i += 1;
    if (quote !== undefined) {
      // `\"` inside double quotes, and `''` inside single ones, do not close them.
      if (quote === '"' && c === "\\") i += 1;
      else if (c === quote && quote === "'" && line.charAt(i) === "'") i += 1;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    if (c !== ":") continue;
    let from = i;
    while (line.charAt(from) === " " || line.charAt(from) === "\t") from += 1;
    if (line.charAt(from) !== "[") continue;
    const list = cutList(lines, n, from, true);
    if (list === undefined) return undefined;
    cut.push(...list.cut);
    n = list.last;
    i = list.end;
  }
  return { cut, last };
}

/**
 * The header's lines with each item of a bracketed list that YAML would refuse or cut put in quotes
 * where it stands, so YAML reads it whole: a list field's, and each list a mapping field holds.
 * Every line keeps its number, so whatever is found later is reported at its line in the file.
 */
function quoteLists(lines: readonly string[]): readonly string[] {
  let out: string[] | undefined;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n] ?? "";
    const start = LIST_START.exec(line);
    const map = start === null ? MAP_START.exec(line) : null;
    const list = start !== null ? cutList(lines, n, start[0].length - 1) : map !== null ? cutMap(lines, n, map[0].length) : undefined;
    if (list === undefined) continue;
    // From the last, so the columns of the items before it on its line still stand.
    for (const { line: at, from, to } of list.cut.reverse()) {
      out ??= [...lines];
      const text = out[at] ?? "";
      out[at] = `${text.slice(0, from)}${JSON.stringify(text.slice(from, to))}${text.slice(to)}`;
    }
    n = list.last;
  }
  return out ?? lines;
}

/** The file split as `splitHeader` splits it, and split again with its lists' items quoted when one of them needs it. */
function splitDefinition(text: string, at: At): Split {
  const split = splitHeader(text, at);
  const lines = quoteLists(split.lines);
  return lines === split.lines ? split : splitHeader(["---", ...lines, "---", split.body].join("\n"), at);
}

/** What a start hands over of its definition's own for a purpose: its names, and whether the purpose was named and the definition has none by that name. */
export interface PurposeList {
  names: readonly string[];
  unknown: boolean;
}

/**
 * The names a definition hands a start that names `purpose` (`for`): its `purposes:` list for it; its
 * `given:` where the start names none, or one its definition does not have.
 */
export function givenFor(definition: Pick<AgentDefinition, "given" | "purposes">, purpose: string | undefined): PurposeList {
  if (purpose === undefined) return { names: definition.given, unknown: false };
  const { purposes } = definition;
  const names = purposes !== undefined && Object.hasOwn(purposes, purpose) ? purposes[purpose] : undefined;
  return names !== undefined ? { names, unknown: false } : { names: definition.given, unknown: true };
}

/**
 * What a line about a purpose a definition does not have is filled from: the purpose named
 * (`for`), the definition's purposes (`purposes`), and `listed` where it has any.
 */
export function purposeFields(definition: Pick<AgentDefinition, "purposes">, purpose: string): Fields {
  const purposes = Object.keys(definition.purposes ?? {});
  return { for: purpose, purposes, ...(purposes.length > 0 ? { listed: true } : {}) };
}

/**
 * One agent definition's file, read as RPH reads it (§5.4): the definition, absent when its header
 * or its body cannot be read at all, and every problem with the file, at its line. `name` is the
 * file's name without `.md`, which the agent goes by; `replaces`, the farther files of that name it
 * replaces; `definitions`, the name of every definition in the same scope, one of which a `writer:`
 * must name. `moves`, the names that moved, where some did: a header that names the agent by a name
 * that moved to the same one as the file's is no other name.
 */
export function parseDefinition(file: FileText, name: string, replaces: Replaced[], definitions: Pick<ReadonlySet<string>, "has">, moves?: Pick<Moves, "definition">): { definition?: AgentDefinition; problems: Problem[] } {
  const at = { path: file.path, level: file.level };
  const split = splitDefinition(file.text, at);
  const problems: Problem[] = [...split.problems];
  if (!split.has) {
    problems.push(problemAt(at, 1, `An agent definition starts with a header between two \`---\` lines: ${DEFINITION_FIELDS.join(", ")}. Its instructions follow the header.`));
    return { problems };
  }
  const h = split.header;
  if (h === undefined) return { problems };
  problems.push(...unknownFields(split, DEFINITION_FIELDS, at, "an agent definition"));
  const line = (key: string) => fieldLine(split.lines, key);

  const sameName = h.name === name || (moves !== undefined && typeof h.name === "string" && moves.definition(h.name) === moves.definition(name));
  if (h.name !== undefined && !sameName) {
    problems.push(problemAt(at, line("name"), `The header names the agent ${JSON.stringify(h.name)} and the file is ${name}.md: an agent goes by its file's name, so this one is ${name}.`));
  }
  let description = "";
  if (typeof h.description === "string" && h.description.trim() !== "") description = h.description.trim();
  else problems.push(problemAt(at, line("description") ?? 2, "It needs a description: one line on what the agent is for, which is what a lead reads when it chooses whom to hand a task."));

  let model: string | undefined;
  if (typeof h.model === "string" && h.model.trim() !== "") model = h.model.trim();
  else if (h.model !== undefined && h.model !== null) problems.push(problemAt(at, line("model"), "`model:` names a connection profile, as one word or in quotes."));

  let effort: Effort | undefined;
  if (h.effort !== undefined && h.effort !== null) {
    effort = EFFORTS.find((e) => e === h.effort);
    if (effort === undefined) problems.push(problemAt(at, line("effort"), `\`effort:\` is one of ${EFFORTS.join(", ")}; ${JSON.stringify(h.effort)} is not, so the model's own is used.`));
  }

  let toolsAs: ToolsAs | undefined;
  if (h.tools_as !== undefined && h.tools_as !== null) {
    toolsAs = TOOLS_AS.find((t) => t === h.tools_as);
    if (toolsAs === undefined) problems.push(problemAt(at, line("tools_as"), `\`tools_as:\` is one of ${TOOLS_AS.join(", ")}; ${JSON.stringify(h.tools_as)} is not, so its tools go natively until its model's connection refuses them.`));
  }

  const list = (key: (typeof LISTS)[number], what: string): string[] => {
    const names = nameList(h[key]);
    if (names !== undefined) return names;
    problems.push(problemAt(at, line(key), `\`${key}:\` is a list of ${what}, \`[a, b]\` or one \`- a\` line each; as written it is left out.`));
    return [];
  };
  const tools = list("tools", "tools by name");
  const outOfReach = list("out_of_reach", "families of tools a search does not reach");
  const reads = list("reads", "instruction files by name, with `rules` for the always-on rules");
  const given = list("given", "what the agent is handed by name");
  const opening = list("opening", "what the agent is given once, when its session opens, by name");
  // The profiles its agent may start: absent, any; each one named that no definition has is said, and kept, so a definition made later is allowed.
  const starts = h.starts === undefined || h.starts === null ? undefined : list("starts", "the profiles its agent may start, by their definitions' names");
  for (const profile of starts ?? []) if (!definitions.has(profile)) problems.push(problemAt(at, line("starts"), `\`starts:\` names ${JSON.stringify(profile)}, and no agent definition has that name. It names the profiles this agent may start, by their files' names (\`gm\` for \`gm.md\`).`));

  // What a start that names a purpose is handed in place of `given:`, each purpose's list read as `given:` is.
  let purposes: Record<string, string[]> | undefined;
  if (h.purposes !== undefined && h.purposes !== null) {
    if (!isMapping(h.purposes)) problems.push(problemAt(at, line("purposes"), "`purposes:` maps each purpose a start may name to what the agent is handed for it, `{ take-in: [a, b] }` or one `take-in: [a, b]` line each; as written it is left out, and every start is handed `given:`."));
    else {
      const read: [string, string[]][] = [];
      for (const [purpose, value] of Object.entries(h.purposes)) {
        const names = nameList(value);
        if (names !== undefined) read.push([purpose, names]);
        else problems.push(problemAt(at, line("purposes"), `\`purposes:\` gives ${JSON.stringify(purpose)} no list of names, \`[a, b]\` or one \`- a\` line each; as written it is left out, and a start for it is handed \`given:\`.`));
      }
      purposes = Object.fromEntries(read);
    }
  }

  const limits: DefinitionLimits = {};
  if (h.limits !== undefined && h.limits !== null) {
    if (!isMapping(h.limits)) problems.push(problemAt(at, line("limits"), `\`limits:\` is \`{ calls: 12 }\`, with any of ${LIMITS.join(", ")} (time and callTime in seconds).`));
    else {
      for (const [key, value] of Object.entries(h.limits)) {
        const limit = LIMITS.find((l) => l === key);
        if (limit === undefined) {
          problems.push(problemAt(at, line("limits"), `\`${key}\` is not a limit a definition can set; those are ${LIMITS.join(", ")} (time and callTime in seconds).`));
          continue;
        }
        if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
          problems.push(problemAt(at, line("limits"), `The limit \`${key}\` must be a whole number above 0; ${JSON.stringify(value)} is left out.`));
          continue;
        }
        limits[limit] = limit === "time" || limit === "callTime" ? value * 1000 : value;
      }
    }
  }

  // How each skill stands before its agents, `*` for those it does not name; a mode none of the five is left out.
  let skills: Record<string, SkillMode> | undefined;
  if (h.skills !== undefined && h.skills !== null) {
    if (!isMapping(h.skills)) problems.push(problemAt(at, line("skills"), `\`skills:\` maps skills, by their names, to how each stands before this agent, \`{ "*": listed, combat: always }\`: ${SKILL_MODES.join(", ")}; as written it is left out, and every skill is listed.`));
    else {
      skills = {};
      for (const [skill, value] of Object.entries(h.skills)) {
        const mode = SKILL_MODES.find((m) => m === value);
        if (mode === undefined || skill.trim() === "") problems.push(problemAt(at, line("skills"), `\`skills:\` gives ${JSON.stringify(skill)} ${JSON.stringify(value)}, and a skill takes one of ${SKILL_MODES.join(", ")}; it is left out.`));
        else skills[skill] = mode;
      }
    }
  }

  // Who writes is in the definitions (§10.6): code names no writer of its own, so an agent whose header names none has none.
  let writer: string | undefined;
  if (typeof h.writer === "string" && h.writer.trim() !== "") {
    writer = h.writer.trim();
    if (!definitions.has(writer)) problems.push(problemAt(at, line("writer"), `\`writer:\` names ${JSON.stringify(writer)}, and no agent definition has that name. It names the agent \`write_reply\` hands the prose to, by its file's name (\`narrator\` for \`narrator.md\`).`));
  } else if (h.writer !== undefined && h.writer !== null) {
    problems.push(problemAt(at, line("writer"), "`writer:` names the agent `write_reply` hands the prose to, by its file's name, as one word; as written it is left out."));
  }

  // Its tier and its lane, each a name, which a profile's rows select it by; code refuses nothing by either.
  const named = (key: "tier" | "lane"): string | undefined => {
    const value = h[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value === "string" && NAME.test(value.trim())) return value.trim();
    problems.push(problemAt(at, line(key), `\`${key}:\` is one name, lower-case words joined by "-" (\`${key === "tier" ? "head" : "record"}\`, \`none\`); ${JSON.stringify(value)} is not, so it is left out and no profile's \`${key}:\` row selects this agent.`));
    return undefined;
  };
  const tier = named("tier");
  const lane = named("lane");

  // Whether its agents stand: a session of the chat each, that goes on from its own work. Only `true` makes them so.
  let standing: true | undefined;
  if (h.standing === true) standing = true;
  else if (h.standing !== undefined && h.standing !== null && h.standing !== false) problems.push(problemAt(at, line("standing"), `\`standing:\` is true or false; ${JSON.stringify(h.standing)} is neither, so it is left out and its agents are one-off.`));
  // Whom its agents may speak to: absent, or written so it cannot be read, every session and every window it is a member of.
  let speaks: string[] | undefined;
  if (h.speaks !== undefined && h.speaks !== null) {
    speaks = nameList(h.speaks);
    if (speaks === undefined) problems.push(problemAt(at, line("speaks"), "`speaks:` is a list of whom its agents may speak to, `[\"@character:*\", \"@gm\", a-window]` or one `- \"@gm\"` line each, a pattern that starts with `@` or `*` in quotes; as written it is left out, and they may speak to every session and every window they are members of."));
  }

  const body = parseTemplate(split.body, { ...at, firstLine: split.bodyLine });
  problems.push(...body.problems);
  if (body.template === undefined) return { problems };
  problems.push(...bodyFieldProblems(body.template, split.body, split.bodyLine, at));
  const fields: HeaderFields = {
    name,
    description,
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(toolsAs !== undefined ? { toolsAs } : {}),
    tools,
    outOfReach,
    reads,
    given,
    ...(purposes !== undefined ? { purposes } : {}),
    opening,
    ...(starts !== undefined ? { starts } : {}),
    limits,
    ...(skills !== undefined ? { skills } : {}),
    ...(writer !== undefined ? { writer } : {}),
    ...(tier !== undefined ? { tier } : {}),
    ...(lane !== undefined ? { lane } : {}),
    ...(standing !== undefined ? { standing } : {}),
    ...(speaks !== undefined ? { speaks } : {}),
    instructions: body.template,
    source: { path: file.path, level: file.level, hash: file.hash },
    replaces,
  };
  const place = headerPlace(fields, split.lines, NO_MOVES.added);
  return {
    definition: { ...fields, form: "file", parts: [{ part: itemKey("agents", name), template: body.template, source: fields.source }], sources: placeSources(place), keys: new Keys({ places: [place], whole: { level: file.level, path: file.path } }, {}) },
    problems,
  };
}

/** Each field a body names that nothing fills, at the line it is named on: the field is put in empty. */
function bodyFieldProblems(template: Template, text: string, firstLine: number, at: At): Problem[] {
  const lines = text.split("\n");
  return template.fields.flatMap((field) => {
    const head = field.split(".")[0] ?? "";
    if ((BODY_FIELDS as readonly string[]).includes(head)) return [];
    const named = lines.findIndex((line) => [...line.matchAll(/\{\{\s*[#^/]?\s*([^}]*?)\s*\}\}/g)].some((tag) => tag[1] === field));
    return [problemAt(at, firstLine + Math.max(named, 0), `The body names {{${field}}}, which nothing fills: a body may name ${BODY_FIELDS.map((name) => `{{${name}}}`).join(", ")}. It is put in empty.`)];
  });
}

// ---------------------------------------------------------------- a definition as a folder

/** What a header gives a definition, before what every definition carries besides: its form, its parts, its sources, its keys, its sizes, and folder permissions. */
export type HeaderFields = Omit<AgentDefinition, "form" | "parts" | "sources" | "keys" | "sizes" | "toolStates" | "sessions" | "reply">;

/** Resolves `sizes.*` from a definition's `context.yml` keys (4.51); returns an empty object when none are set. */
export function definitionSizes(keys: DefinitionKeys | undefined): DefinitionSizes {
  const sizes: DefinitionSizes = {};
  if (keys === undefined) return sizes;
  const tc = keys.key("context", "sizes.thinkingCrosses")?.value;
  if (typeof tc === "boolean") sizes.thinkingCrosses = tc;
  const tt = keys.key("context", "sizes.tellTokens")?.value;
  if (typeof tt === "number" || tt === null) sizes.tellTokens = tt;
  const ts = keys.key("context", "sizes.tellAtSceneEnd")?.value;
  if (typeof ts === "boolean") sizes.tellAtSceneEnd = ts;
  const cc = keys.key("context", "sizes.compactAtCloseTokens")?.value;
  if (typeof cc === "number" || cc === null) sizes.compactAtCloseTokens = cc;
  const cw = keys.key("context", "sizes.compactAtWorkTokens")?.value;
  if (typeof cw === "number" || cw === null) sizes.compactAtWorkTokens = cw;
  return sizes;
}

/** The line that opens and closes a header. */
const FENCE = /^---[ \t]*$/;

/**
 * A part of an agent's folder (`4.01-definitions.md`, section 3.3): prose alone, a template that
 * may name `BODY_FIELDS` as a body may. One that opens with a header is said so, and the header is
 * not read; the part is what follows it.
 */
export function readPart(file: FileText): { template?: Template; problems: Problem[] } {
  const at = { path: file.path, level: file.level };
  const lines = normalized(file.text).split("\n");
  const problems: Problem[] = [];
  let first = 1;
  let body = lines;
  const end = FENCE.test(lines[0] ?? "") ? lines.findIndex((line, i) => i > 0 && FENCE.test(line)) : -1;
  if (end !== -1) {
    problems.push(problemAt(at, 1, partHeader(file.path.slice(file.path.lastIndexOf("/") + 1))));
    body = lines.slice(end + 1);
    first = end + 2;
  }
  const text = body.join("\n");
  const parsed = parseTemplate(text, { ...at, firstLine: first });
  problems.push(...parsed.problems);
  if (parsed.template === undefined) return { problems };
  problems.push(...bodyFieldProblems(parsed.template, text, first, at));
  return { template: parsed.template, problems };
}

/** The parts' templates as one, for a reader of a definition's whole prose: each rendered alone, joined by a blank line. */
function joinedParts(parts: readonly DefinitionPart[]): Template {
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only !== undefined) return only.template;
  const GAP = "\n\n";
  return {
    text: parts.map((part) => part.template.text.trimEnd()).join(GAP),
    fields: [...new Set(parts.flatMap((part) => part.template.fields))],
    render(fields) {
      const each = parts.map((part) => part.template.render(fields));
      return { text: each.map((one) => one.text.trimEnd()).join(GAP), missing: [...new Set(each.flatMap((one) => one.missing))] };
    },
  };
}

/** A `given:` name's state as an entry of `given` (`first:at-hand:<item>` is `first-at-hand`), and the name without its marks. */
function givenEntry(written: string): { name: string; state: string } {
  const first = written.startsWith(FIRST_MARK);
  const rest = first ? written.slice(FIRST_MARK.length) : written;
  const atHand = rest.startsWith(AT_HAND_MARK);
  const name = atHand ? rest.slice(AT_HAND_MARK.length) : rest;
  return { name, state: first && atHand ? "first-at-hand" : first ? "first" : atHand ? "at-hand" : "on" };
}

/** An entry of `given` as a name `given:` writes, its marks in front (`first`, `at-hand`, both). */
function givenName(entry: { name: string; state: string }): string {
  if (entry.state === "first") return `${FIRST_MARK}${entry.name}`;
  if (entry.state === "at-hand") return `${AT_HAND_MARK}${entry.name}`;
  if (entry.state === "first-at-hand") return `${FIRST_MARK}${AT_HAND_MARK}${entry.name}`;
  return entry.name;
}

/**
 * A whole file's definition with each name in it that moved read as the new one (section 8.2): a
 * definition its `starts:` or `writer:` names, a session or a window its `speaks:` names, a skill of
 * its `skills:`, a family of its `out_of_reach:`. As it is where none moved.
 */
export function movedHeader(definition: AgentDefinition, moves: Moves): AgentDefinition {
  const starts = definition.starts?.map((name) => moves.definition(name));
  const speaks = definition.speaks?.map((pattern) => moves.pattern(pattern));
  const writer = definition.writer === undefined ? undefined : moves.definition(definition.writer);
  const skills = definition.skills === undefined ? undefined : Object.fromEntries(Object.entries(definition.skills).map(([skill, mode]) => [skill === EVERY ? skill : moves.skill(skill), mode]));
  const outOfReach = definition.outOfReach.map((family) => moves.family(family));
  const same = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((one, at) => one === b[at]));
  if (same(starts, definition.starts) && same(speaks, definition.speaks) && writer === definition.writer && same(Object.keys(skills ?? {}), Object.keys(definition.skills ?? {})) && same(outOfReach, definition.outOfReach)) return definition;
  return { ...definition, ...(starts !== undefined ? { starts } : {}), ...(speaks !== undefined ? { speaks } : {}), ...(writer !== undefined ? { writer } : {}), ...(skills !== undefined ? { skills } : {}), outOfReach };
}

/**
 * A whole file's header as the keys of a folder (section 8.2), read in the place of every folder of
 * ours: each field under the key that stands for it, at the field's line, and what the host added
 * out of reach but where its own `tools:` names it.
 */
export function headerPlace(fields: HeaderFields, lines: readonly string[], added: Moves["added"]): Place {
  const line = (field: string): number | undefined => fieldLine(lines, field);
  const file = (kind: FolderFileKind, general: SectionKeys, more: [string, SectionKeys][] = []): FolderFile => ({ kind, path: fields.source.path, level: fields.source.level, sections: new Map([["", general], ...more]), tools: [] });
  const entries = (into: SectionKeys, mapping: string, names: Iterable<[string, string]>, at: number | undefined): void => {
    const kept = new Map<string, WrittenEntry>();
    for (const [name, state] of names) kept.set(name, { state, line: at });
    into.entries.set(mapping, kept);
  };
  const agent = emptySection();
  const set = (into: SectionKeys, key: string, value: string | number | boolean | undefined, at: number | undefined): void => {
    if (value !== undefined) into.keys.set(key, { value, line: at });
  };
  if (fields.description !== "") set(agent, "description", fields.description, line("description"));
  set(agent, "tier", fields.tier, line("tier"));
  set(agent, "lane", fields.lane, line("lane"));
  set(agent, "standing", fields.standing, line("standing"));
  set(agent, "writer", fields.writer, line("writer"));
  const config = emptySection();
  set(config, "connection", fields.model, line("model"));
  set(config, "effort", fields.effort, line("effort"));
  set(config, "toolsAs", fields.toolsAs, line("tools_as"));
  for (const [limit, value] of Object.entries(fields.limits)) set(config, `limits.${limit === "time" ? "seconds" : limit === "callTime" ? "callSeconds" : limit}`, limit === "time" || limit === "callTime" ? value / 1000 : value, line("limits"));
  const tools = emptySection();
  entries(tools, "tools", [...fields.tools.map((tool): [string, string] => [tool, "held"]), ...[...added.tools].filter((tool) => !fields.tools.includes(tool)).map((tool): [string, string] => [tool, "off"])], line("tools"));
  entries(tools, "families", [...fields.outOfReach, ...added.families].map((family): [string, string] => [family, "out"]), line("out_of_reach"));
  const skills = emptySection();
  if (fields.skills !== undefined) entries(skills, "skills", Object.entries(fields.skills), line("skills"));
  const permissions = emptySection();
  entries(permissions, "start", fields.starts === undefined ? [[EVERY, "yes"]] : [...fields.starts.map((name): [string, string] => [name, "yes"]), [EVERY, "no"]], line("starts"));
  entries(permissions, "speak", fields.speaks === undefined ? [[EVERY, "yes"]] : [...fields.speaks.map((name): [string, string] => [name, "yes"]), [EVERY, "no"]], line("speaks"));
  const context = emptySection();
  entries(context, "reads", fields.reads.map((name): [string, string] => [name, "on"]), line("reads"));
  entries(context, "given", fields.given.map((name): [string, string] => { const entry = givenEntry(name); return [entry.name, entry.state]; }), line("given"));
  entries(context, "opening", fields.opening.map((name): [string, string] => [name, "on"]), line("opening"));
  const purposes = Object.entries(fields.purposes ?? {}).map(([purpose, names]): [string, SectionKeys] => {
    const section = emptySection();
    entries(section, "given", [...names.map((name): [string, string] => { const entry = givenEntry(name); return [entry.name, entry.state]; }), [EVERY, "off"]], line("purposes"));
    return [`for.${purpose}`, section];
  });
  return {
    level: fields.source.level,
    folder: fields.name,
    own: true,
    whole: true,
    files: { agent: file("agent", agent), config: file("config", config), tools: file("tools", tools), skills: file("skills", skills), permissions: file("permissions", permissions), context: file("context", context, purposes) },
  };
}

/** Every key a place sets in its general keys, each with where it is set: the sources of a definition that is one file alone. */
function placeSources(place: Place): DefinitionKeySource[] {
  const out: DefinitionKeySource[] = [];
  for (const kind of FOLDER_FILES) {
    const file = place.files[kind];
    const keys = file?.sections.get("");
    if (file === undefined || keys === undefined) continue;
    const at = (key: readonly string[], line: number | undefined, value: JsonValue): DefinitionKeySource => ({ key: pathText(key), path: file.path, level: file.level, ...(line !== undefined ? { line } : {}), value });
    for (const [path, written] of keys.keys) out.push(at(path.split("."), written.line, written.value));
    for (const [mapping, entries] of keys.entries) for (const [name, written] of entries) if (written.line !== undefined) out.push(at([mapping, name], written.line, written.state));
  }
  return out;
}

/** What a definition's folder is read from: its places, its own folder's markdown, the whole file in ours' place, and the run. */
export interface FolderReading {
  name: string;
  chain: Chain;
  /** Each markdown file of its own folder by its name without `.md`, each level's that has one, farthest first; `file` undefined where it could not be read. */
  parts: ReadonlyMap<string, readonly { level: LayerLevel; path: string; file: FileText | undefined }[]>;
  /** The whole file read in ours' place, where there is one: its header's fields, its farther files of the name. */
  whole?: AgentDefinition;
  /** Its own `agent.yml` at the nearest level that has one, else where it would be at the nearest level that has its folder. */
  home: { path: string; level: LayerLevel; hash?: string };
  run: RunAs;
  moves: Moves;
}

/**
 * An agent's definition from its folder (`4.01-definitions.md`, sections 2 to 3.3), as one run reads
 * it, or from a whole file of its name with the user's keys over it (section 8.2): each key by the
 * one order, filling the field a header's would; its parts in the order `prompt` gives, over the
 * three entries it has before any file sets one; and what is wrong in it, at the line it concerns.
 * Beside a whole file, each part of the user's at a level farther than it is held, not in force.
 */
export function definitionOf(reading: FolderReading): { definition: AgentDefinition; problems: Problem[] } {
  const { name, chain, whole, run, moves } = reading;
  const keys = new Keys(withPromptBase(chain), run);
  const problems: Problem[] = [];
  const said = (source: DefinitionKeySource, message: string): void => {
    problems.push(problemAt({ path: source.path, level: source.level }, source.line, message));
  };
  const value = (kind: FolderFileKind, path: string): JsonValue | undefined => keys.key(kind, path)?.value ?? undefined;
  const text = (kind: FolderFileKind, path: string): string | undefined => {
    const found = value(kind, path);
    return typeof found === "string" ? found : undefined;
  };
  const on = (kind: FolderFileKind, mapping: string, states: readonly string[] = ["on"]): Ordered[] => keys.entries(kind, mapping).filter((entry) => states.includes(entry.state));
  /** Whether a place of the user's that stands over the whole file sets anything of a key or a mapping, in a section of this run: where none does, the header's field stands as it is. */
  const usersSet = (kind: FolderFileKind, path: string): boolean => whole === undefined || keys.sets(kind, path, true);

  // Its parts (section 3.3), in the order of `prompt`: `identity`, `system-prompt` and `own` before any file sets one, every place's entries over them.
  const parts: DefinitionPart[] = [];
  const usable = (level: LayerLevel): boolean => whole === undefined || LEVEL_ORDER.indexOf(level) >= LEVEL_ORDER.indexOf(whole.source.level);
  const partOf = (one: { level: LayerLevel; path: string; file: FileText | undefined }, stack: string, layered?: true): void => {
    if (one.file === undefined) return;
    const read = readPart(one.file);
    problems.push(...read.problems);
    if (read.template !== undefined) parts.push({ part: stack, template: read.template, source: { path: one.file.path, level: one.file.level, hash: one.file.hash }, ...(layered !== undefined ? { layered } : {}) });
  };
  for (const { name: entry, source } of on("context", "prompt")) {
    if (entry === OWN_PART) {
      for (const one of reading.parts.get(name) ?? []) if (usable(one.level)) partOf(one, `${itemKey("agents", name)}/${name}`, true);
      continue;
    }
    const nearest = (reading.parts.get(entry) ?? []).filter((one) => usable(one.level)).at(-1);
    if (nearest !== undefined) {
      partOf(nearest, `${itemKey("agents", name)}/${entry}`);
      continue;
    }
    // A whole file's body is its system prompt, at its own level: a part of the folder at that level or nearer stands over it.
    if (whole !== undefined && entry === SYSTEM_PROMPT) {
      parts.push({ part: itemKey("agents", name), template: whole.instructions, source: whole.source });
      continue;
    }
    // An entry no file wrote (one of the three before any file sets one) names no part a user asked for.
    if (source.path !== "") said(source, promptNothing(entry));
  }
  // Beside a whole file, each markdown part of the user's at a level farther than it is held by it, not in force (section 8.2).
  const heldParts: DefinitionPartView[] = [];
  if (whole !== undefined) {
    for (const [part, files] of reading.parts) {
      for (const one of files) {
        if (one.level === "shipped" || usable(one.level) || one.file === undefined) continue;
        heldParts.push({ part: `${itemKey("agents", name)}/${part}`, path: one.file.path, level: one.file.level, hash: one.file.hash, heldBy: whole.source.path });
      }
    }
  }

  // Its general keys, each where a header's field stood (section 2's table).
  const description = whole !== undefined && !usersSet("agent", "description") ? whole.description : (text("agent", "description") ?? "");
  if (whole === undefined && description === "") problems.push(problemAt({ path: reading.home.path, level: reading.home.level }, reading.home.hash !== undefined ? 1 : undefined, NEEDS_DESCRIPTION));
  const model = text("config", "connection");
  const effort = EFFORTS.find((one) => one === value("config", "effort"));
  const toolsAs = TOOLS_AS.find((one) => one === value("config", "toolsAs"));
  const tools = whole !== undefined && !usersSet("tools", "tools") && moves.added.tools.size === 0 ? whole.tools : on("tools", "tools", ["held"]).map((entry) => entry.name);
  const outOfReach = whole !== undefined && !usersSet("tools", "families") && moves.added.families.size === 0 ? whole.outOfReach : on("tools", "families", ["out"]).map((entry) => entry.name);
  // An entry of `reads` in a folder for many agents adds to its instruction files only where its own files read one (section 8.1).
  const reads = (() => {
    if (whole !== undefined && !usersSet("context", "reads")) return whole.reads;
    const all = on("context", "reads");
    const own = all.some((entry) => entry.own && entry.name !== RULES_READ);
    return all.filter((entry) => own || entry.own).map((entry) => entry.name);
  })();
  const given = whole !== undefined ? whole.given : on("context", "given", ["on", "first", "at-hand", "first-at-hand"]).map(givenName);
  const purposes = whole !== undefined ? whole.purposes : purposesOf(chain, run);
  const opening = whole !== undefined ? whole.opening : on("context", "opening").map((entry) => entry.name);
  // A folder's rights are its keys (`start`, `speak`), which `mayStart` and `maySpeak` read: the fields that list them stand for a whole file alone.
  const starts = whole?.starts;
  const speaks = whole?.speaks;
  const limits: DefinitionLimits = whole !== undefined && !usersSet("config", "limits") ? whole.limits : {};
  if (whole === undefined || usersSet("config", "limits")) {
    for (const key of LIMITS) {
      const written = key === "time" ? "seconds" : key === "callTime" ? "callSeconds" : key;
      const found = value("config", `limits.${written}`);
      if (typeof found === "number") limits[key] = key === "time" || key === "callTime" ? found * 1000 : found;
    }
  }
  let skills: Record<string, SkillMode> | undefined = whole !== undefined && !usersSet("skills", "skills") ? whole.skills : undefined;
  if (whole === undefined || usersSet("skills", "skills")) {
    const named = keys.entries("skills", "skills");
    const every = keys.entry("skills", "skills", [EVERY]);
    if (named.length > 0 || every !== undefined) skills = Object.fromEntries([...named.map((entry) => [entry.name, entry.state]), ...(every !== undefined ? [[EVERY, every.state]] : [])]) as Record<string, SkillMode>;
  }
  const writer = whole !== undefined ? whole.writer : text("agent", "writer");
  const tier = whole !== undefined && !usersSet("agent", "tier") ? whole.tier : text("agent", "tier");
  const lane = whole !== undefined && !usersSet("agent", "lane") ? whole.lane : text("agent", "lane");
  const standing = whole !== undefined ? whole.standing : value("agent", "standing") === true ? (true as const) : undefined;
  const hearsRaw = value("agent", "hearsAtWork");
  const hearsAtWork = typeof hearsRaw === "boolean" ? hearsRaw : undefined;
  const states = keys.toolStates();
  const stated = whole === undefined || moves.added.tools.size > 0 || moves.added.families.size > 0 || usersSet("tools", "tools") || usersSet("tools", "families") ? states : undefined;
  // The right to draw is closed unless a file opens it: without it the tool is not held, and no state of the tools' files reaches it. The families it keeps out stand as they were, in the section that sets it off, where no file gave states.
  const drawn = value("permissions", "draw");
  const draw = drawn === "yes" || drawn === "reply" ? drawn : undefined;
  // Folder `permissions.yml` rights over other sessions (`4.48 (d)`) and reply (`4.48 (a)`).
  const sessionState = (k: string): SessionRightState => {
    const v = value("permissions", `sessions.${k}`);
    return v === "yes" || v === "own-table" ? v : "no";
  };
  const sessions: SessionRights | undefined =
    whole !== undefined
      ? undefined
      : {
          read: sessionState("read"),
          pause: sessionState("pause"),
          stop: sessionState("stop"),
          tidy: value("permissions", "sessions.tidy") === "yes" ? "yes" : "no",
        };
  const replyMendRaw = value("permissions", "reply.mend");
  const replyReleaseRaw = value("permissions", "reply.release");
  const reply: ReplyRights | undefined =
    whole !== undefined || (replyMendRaw === undefined && replyReleaseRaw === undefined)
      ? undefined
      : {
          ...(replyMendRaw === "yes" || replyMendRaw === "no" || replyMendRaw === "lent" ? { mend: replyMendRaw } : {}),
          ...(replyReleaseRaw === "yes" || replyReleaseRaw === "no" ? { release: replyReleaseRaw } : {}),
        };
  const closedTools: Record<string, "off"> = {
    ...(draw === undefined ? { [DRAW_TOOL]: "off" as const } : {}),
    ...(reply?.release === "no" ? { reply_release: "off" as const } : {}),
  };
  const hasClosed = Object.keys(closedTools).length > 0;
  const closed = { tools: closedTools, families: {} };
  const toolStates = !hasClosed ? stated : stated !== undefined && stated.sections.length > 0 ? { sections: [closed, ...stated.sections] } : { sections: [{ ...closed, families: Object.fromEntries(outOfReach.map((family) => [family, "out" as const])) }] };
  const nearest = parts.reduce<DefinitionPart | undefined>((near, part) => (near === undefined || LEVEL_ORDER.indexOf(part.source.level) > LEVEL_ORDER.indexOf(near.source.level) ? part : near), undefined);
  const source = whole?.source ?? (reading.home.hash !== undefined ? { path: reading.home.path, level: reading.home.level, hash: reading.home.hash } : (nearest?.source ?? { path: reading.home.path, level: reading.home.level, hash: "" }));
  const sources = [...keys.sources(), ...keys.held()];
  for (const problem of keys.misplaced) said(problem.source, beforeNothing(problem.name, problem.mapping));
  const sizes = definitionSizes(keys);
  return {
    definition: {
      name,
      description,
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(toolsAs !== undefined ? { toolsAs } : {}),
      tools: tools.filter((tool) => closedTools[tool] !== "off"),
      outOfReach: [...outOfReach],
      reads: [...reads],
      given: [...given],
      ...(purposes !== undefined ? { purposes } : {}),
      opening: [...opening],
      ...(starts !== undefined ? { starts } : {}),
      limits,
      ...(skills !== undefined ? { skills } : {}),
      ...(writer !== undefined ? { writer } : {}),
      ...(tier !== undefined ? { tier } : {}),
      ...(lane !== undefined ? { lane } : {}),
      ...(standing !== undefined ? { standing } : {}),
      ...(hearsAtWork !== undefined ? { hearsAtWork } : {}),
      ...(speaks !== undefined ? { speaks } : {}),
      instructions: joinedParts(parts),
      source,
      replaces: whole?.replaces ?? [],
      form: whole !== undefined ? "file" : "folder",
      parts,
      ...(heldParts.length > 0 ? { heldParts } : {}),
      sources,
      keys,
      ...(Object.keys(sizes).length > 0 ? { sizes } : {}),
      ...(toolStates !== undefined && toolStates.sections.length > 0 ? { toolStates } : {}),
      ...(draw !== undefined ? { draw } : {}),
      ...(sessions !== undefined ? { sessions } : {}),
      ...(reply !== undefined ? { reply } : {}),
    },
    problems,
  };
}

/** The name `reads` gives the always-on rules an agent is named in, which is no instruction file. */
const RULES_READ = "rules";

/** What a folder's agent is handed for each purpose its files declare (each `for.<purpose>` section of any of them): `given` as a run for that purpose reads it. */
function purposesOf(chain: Chain, run: RunAs): Record<string, string[]> | undefined {
  const declared = new Set<string>();
  for (const place of chain.places) for (const file of Object.values(place.files)) for (const section of file?.sections.keys() ?? []) if (section.startsWith("for.")) declared.add(section.slice("for.".length));
  if (declared.size === 0) return undefined;
  return Object.fromEntries(
    [...declared].map((purpose) => [
      purpose,
      new Keys(chain, { ...run, purpose })
        .entries("context", "given")
        .filter((entry) => entry.state !== "off")
        .map(givenName),
    ]),
  );
}

/** Result of checking `start` or `speak`: whether allowed, and if closed by a user file (non-shipped), that file's source (`4.01-definitions.md`, section 5). */
export interface PermissionCheck {
  allowed: boolean;
  /** Present when refused by a user's `permissions.yml` (global, character, or chat level) rather than ours or a whole file. */
  closed?: DefinitionKeySource;
}

/** Whether a definition's agents may start `agent`, and if closed by a user's file, which file closed it. */
export function startPermission(definition: Pick<AgentDefinition, "form" | "starts" | "keys">, agent: string): PermissionCheck {
  if (definition.form === "file") return { allowed: definition.starts === undefined || definition.starts.includes(agent) };
  const settled = definition.keys.entry("permissions", "start", [agent]);
  if (settled?.state === "yes") return { allowed: true };
  return settled !== undefined && !settled.ours ? { allowed: false, closed: settled.source } : { allowed: false };
}

/** Whether a definition's agents may start `agent`: a folder's `start` by the one order, closed where nothing is set; a whole file's `starts:`, absent: any. */
export function mayStart(definition: Pick<AgentDefinition, "form" | "starts" | "keys">, agent: string): boolean {
  return startPermission(definition, agent).allowed;
}

/**
 * Whom a definition's agents may start or speak to, as a refusal's words list them: a whole file's
 * `starts:` or `speaks:`; for a folder, the entries of `start` or `speak` that say yes, and none
 * where its `"*"` says yes, since then the words would have to name all but some.
 */
export function permittedNames(definition: Pick<AgentDefinition, "form" | "starts" | "speaks" | "keys">, mapping: "start" | "speak"): string[] {
  if (definition.form === "file") return [...((mapping === "start" ? definition.starts : definition.speaks) ?? [])];
  if (definition.keys.entry("permissions", mapping, [EVERY])?.state === "yes") return [];
  return definition.keys.entries("permissions", mapping).flatMap((entry) => (entry.state === "yes" ? [entry.name] : []));
}

/**
 * Whether a definition's agents may speak to whom `names` name (a session's address and the name it
 * was written by, or a window's name), and if closed by a user's file, which file closed it.
 * Evaluates in section 3.1 order (section -> exact name / resolved `@character:Name` -> longest pattern -> `*`).
 */
export async function speakPermission(definition: Pick<AgentDefinition, "form" | "speaks" | "keys">, names: readonly string[], resolves?: (entry: string) => Promise<boolean>): Promise<PermissionCheck> {
  if (definition.form === "file") {
    if (definition.speaks === undefined) return { allowed: true };
    if (definition.speaks.some((pattern) => names.some((name) => globMatches(pattern, name)))) return { allowed: true };
    for (const pattern of definition.speaks) if (!pattern.includes("*") && resolves !== undefined && (await resolves(pattern))) return { allowed: true };
    return { allowed: false };
  }
  const allNames = [...names];
  if (resolves !== undefined) {
    for (const entry of definition.keys.entries("permissions", "speak")) {
      if (entry.name.startsWith("@") && !isPattern(entry.name) && !allNames.includes(entry.name) && (await resolves(entry.name))) {
        allNames.push(entry.name);
      }
    }
  }
  const settled = definition.keys.entry("permissions", "speak", allNames);
  if (settled?.state === "yes") return { allowed: true };
  return settled !== undefined && !settled.ours ? { allowed: false, closed: settled.source } : { allowed: false };
}

/**
 * Whether a definition's agents may speak to whom `names` name (a session's address and the name it
 * was written by, or a window's name): `speak`'s closest entry says yes, closed where nothing is set;
 * or for a whole file a pattern of `speaks:` names one (absent: any). `resolves` says whether an
 * entry written with a name the host resolves (`@character:Wren`) names the same session, which
 * counts as the entry's own name.
 */
export async function maySpeak(definition: Pick<AgentDefinition, "form" | "speaks" | "keys">, names: readonly string[], resolves?: (entry: string) => Promise<boolean>): Promise<boolean> {
  return (await speakPermission(definition, names, resolves)).allowed;
}

/** Whether a pattern (`@character:*`, `@gm`, a window's name; `*` any run of characters) names `name`. */
function globMatches(pattern: string, name: string): boolean {
  return new RegExp(`^${pattern.split("*").map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name);
}
