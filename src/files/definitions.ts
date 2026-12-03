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

import type { DefinitionLimitsView, Effort, FileText, SkillMode, ToolsAs } from "../contract/index";
import type { AgentDefinition, DefinitionLimits, Fields, Problem, Replaced, SkillChoices } from "./api";
import { BODY_FIELDS, DEFINITION_FIELDS, NAME, SKILL_MODES } from "./api";
import type { At, Split } from "./header";
import { fieldLine, isMapping, nameList, problemAt, splitHeader, unknownFields } from "./header";
import { parseTemplate } from "./template";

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

/** How a skill stands before a definition's agents, and what says so: the setting `agents.<definition>.skills` or the header's `skills:`, by the skill's own entry or by `*`; or neither, and it is listed. */
export interface SkillStanding {
  mode: SkillMode;
  from: "setting" | "header" | "default";
  /** The entry that says so: the skill's name, or `*`. Absent for the default. */
  entry?: string;
}

/** `*` in a header's or a setting's `skills:`: every skill it does not name. */
export const EVERY_SKILL = "*";

/**
 * How a skill stands before a definition's agents (series 1.2.1's design of agents, item 5), in
 * this order: the setting's entry for it, the header's, the setting's `*`, the header's `*`, and
 * else `listed`, which is how every skill stood before there were modes.
 */
export function skillStanding(skill: string, header: SkillChoices | undefined, setting: SkillChoices | undefined): SkillStanding {
  const order: [SkillStanding["from"], SkillChoices | undefined, string][] = [
    ["setting", setting, skill],
    ["header", header, skill],
    ["setting", setting, EVERY_SKILL],
    ["header", header, EVERY_SKILL],
  ];
  for (const [from, choices, entry] of order) {
    const mode = choices !== undefined && Object.hasOwn(choices, entry) ? choices[entry] : undefined;
    if (mode !== undefined) return { mode, from, entry };
  }
  return { mode: "listed", from: "default" };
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
 * must name.
 */
export function parseDefinition(file: FileText, name: string, replaces: Replaced[], definitions: Pick<ReadonlySet<string>, "has">): { definition?: AgentDefinition; problems: Problem[] } {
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

  if (h.name !== undefined && h.name !== name) {
    problems.push(problemAt(at, line("name"), `The header names the agent ${JSON.stringify(h.name)} and the file is ${name}.md: an agent goes by its file's name, so this one is ${name}.`));
  }
  // `say` to `@player` speaks to the player himself, so no session can go by that name.
  if (name === "player") problems.push(problemAt(at, line("name") ?? 1, "An agent cannot be named player: say to @player speaks to the player himself, so no agent of this definition would ever be spoken to by that name. Give it another name."));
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
  const bodyLines = split.body.split("\n");
  for (const field of body.template.fields) {
    const head = field.split(".")[0] ?? "";
    if ((BODY_FIELDS as readonly string[]).includes(head)) continue;
    const named = bodyLines.findIndex((text) => [...text.matchAll(/\{\{\s*[#^/]?\s*([^}]*?)\s*\}\}/g)].some((tag) => tag[1] === field));
    problems.push(problemAt(at, split.bodyLine + Math.max(named, 0), `The body names {{${field}}}, which nothing fills: a body may name ${BODY_FIELDS.map((name) => `{{${name}}}`).join(", ")}. It is put in empty.`));
  }
  return {
    definition: {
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
    },
    problems,
  };
}
