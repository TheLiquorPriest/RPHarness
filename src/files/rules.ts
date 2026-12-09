// Rules (§5.4): one format, two kinds. Always on: a description, who it is for, and the text, which
// joins the stack of the agents it names. Triggered: it adds what makes it fire (a pattern with
// where to look, a question, a moment with or without a fact, or a count of turns), how often it
// may (`repeat:`), and for a pattern whether it stops the call (`interrupt:`) or holds the tool
// (`hold:`), and whether the case of its letters counts (`case: ignore` finds `A testament to` as
// well as `a testament to`; left out, it counts). A rule that cannot be read whole is broken and is
// not in force: guessing at half of one would put words in front of an agent that the user did not
// ask for. A pattern is refused only when it cannot be parsed (R-55): one that could take long runs
// where it can be stopped (pattern.ts), under the user's `rules.patternMs`. Either kind may name
// skills (`skills:`), whose whole texts follow its own wherever it is given.

import type { FileText, RuleTrigger } from "../contract/index";
import type { Problem, Replaced, Template } from "./api";
import { RULE_FIELDS } from "./api";
import type { FactTest } from "./facts";
import { FACT_FORM, parseFactTest } from "./facts";
import { fieldLine, nameList, problemAt, splitHeader, unknownFields } from "./header";
import { parseTemplate } from "./template";

/**
 * Where a rule looks (`scope:`): the agent's text, its thinking, the reply, a tool's arguments (as
 * JSON text), or a tool's result (its text, then its reports, then a line `marked <mark>` for each
 * mark). For a tool's, `tool` is a tool's name or a glob of names (`*` for any): `result:*`.
 */
export type RuleScope = { watch: "text" | "thinking" | "reply" } | { watch: "arguments" | "result"; tool: Bun.Glob; written: string };

/** How often a rule may fire: once per turn (the default), once per session, again only after so many turns, or always. */
export type Repeat = { per: "turn" } | { per: "session" } | { per: "always" } | { per: "turns"; turns: number };

/**
 * The moments `at:` can name: a turn's start; the start of each run of an agent, its text going in
 * with the first call after what starts it; a run's end; before a compaction; and after each message
 * of an agent that goes on (it made tool calls), before its next call, so that a fact such as
 * `limits.left` reaches the agent at its threshold (PlanHarnessCore-14 item 8).
 */
export type RuleMomentName = "turn-start" | "run-start" | "run-end" | "before-compaction" | "after-message";
const MOMENTS: readonly RuleMomentName[] = ["turn-start", "run-start", "run-end", "before-compaction", "after-message"];

/** What makes a rule fire. */
export type RuleWhen =
  | { trigger: "always" }
  | { trigger: "pattern"; pattern: RegExp; scope: RuleScope[]; interrupt: boolean; hold: boolean }
  /** `interrupt`: the agent waits for the judging model's answer before its next call (`interrupt: always`); otherwise it goes on. `judge`: the connection the rule's own header names for the judging model. `bar`: how likely yes must be for a classifier's answer to fire it, from 0 to 1. */
  | { trigger: "question"; question: string; scope: RuleScope[]; interrupt: boolean; judge?: string; bar?: number }
  /** `command`: the command line, as written, asked yes or no at the moment (C5); a yes fires it as a fact that holds does. */
  | { trigger: "moment"; at: RuleMomentName; fact?: FactTest; command?: string }
  | { trigger: "interval"; every: number; fact?: FactTest };

export interface Rule {
  /** Its file's name, without `.md`. */
  name: string;
  description: string;
  /** What it is called in a person's words (`title:`), where its header gives it: the progress line and a page that lists rules show it, by its name. */
  title?: string;
  /** Who it is for: every agent, or the definitions it names. */
  agents: "all" | string[];
  /** The definitions it is not for, though `agents` names them: each has its own rule of this name (`<rules>/<definition>/<name>.md`), which stands in its place for that definition alone. */
  except?: string[];
  /** Files it is in force only while they are: a rule's name, or an instruction file's (`TURN`). */
  needs: string[];
  /** For an always-on rule: the situations it is for (`swipe`); it is handed over for those turns' briefings. */
  turns?: string[];
  when: RuleWhen;
  repeat: Repeat;
  /** Its body, a template filled from the facts' fields and, for a pattern, `matched` and `tool`. */
  text: Template;
  /** The skills its text is followed by, each whole (`skills:`), by name; empty where it names none. */
  skills: string[];
  /** Those skills' whole texts as the guidance read them with the rule, laid out by the skills part: what follows its body whenever it is given. Absent where it names none, or none is in force. */
  loaded?: string;
  path: string;
  level: FileText["level"];
  hash: string;
  replaces: Replaced[];
  /** The file's lines of its `fact:`, its `needs:`, its `question:` and its body's start, for problems found later. */
  lines: { fact?: number; needs?: number; question?: number; body: number };
}

/** A rule file read: the rule, or what the Rules page can still show of a broken one. */
export interface ReadRule {
  rule?: Rule;
  description: string;
  title?: string;
  agents: "all" | string[];
  trigger?: RuleTrigger;
  problems: Problem[];
}

/** A rule as its firing names it: its name, its title where its header gives one, its file and the level the file came from. */
export function firedRule(rule: Rule): { rule: string; title?: string; path: string; level: Rule["level"] } {
  return { rule: rule.name, ...(rule.title !== undefined ? { title: rule.title } : {}), path: rule.path, level: rule.level };
}

const SCOPE_FORM = "`scope:` says where to look: text, thinking, reply, arguments or result, and for a tool's `arguments:<tool>` or `result:<tool>` (`result:*` for any tool)";
const REPEAT_FORM = "`repeat:` is `once per turn` (what it is when left out), `once per session`, `after 6 turns` or `always`";
const TITLE_FORM = "`title:` is what the rule is called in a person's words, a short phrase with no full stop, as a list of rules shows it: `title: Perceptions missing for someone who was on stage`";

function parseScope(value: unknown, allowed: readonly RuleScope["watch"][]): RuleScope[] | undefined {
  const items = nameList(value);
  if (items === undefined || items.length === 0) return undefined;
  const out: RuleScope[] = [];
  for (const item of items) {
    const m = /^(text|thinking|reply|arguments|result)(?::(.*))?$/.exec(item);
    const watch = m?.[1] as RuleScope["watch"] | undefined;
    if (m === null || watch === undefined || !allowed.includes(watch)) return undefined;
    if (watch === "arguments" || watch === "result") {
      const written = m[2]?.trim() || "*";
      out.push({ watch, tool: new Bun.Glob(written), written });
    } else if (m[2] !== undefined) return undefined;
    else out.push({ watch });
  }
  return out;
}

function parseRepeat(value: unknown): Repeat | undefined {
  if (value === undefined || value === null) return { per: "turn" };
  if (typeof value !== "string") return undefined;
  const s = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (s === "once per turn") return { per: "turn" };
  if (s === "once per session") return { per: "session" };
  if (s === "always") return { per: "always" };
  const m = /^after (\d+) turns?$/.exec(s);
  const turns = Number(m?.[1]);
  return m !== null && turns >= 1 ? { per: "turns", turns } : undefined;
}

export function parseRule(file: FileText, name: string, replaces: Replaced[]): ReadRule {
  const at = { path: file.path, level: file.level };
  const split = splitHeader(file.text, at);
  const read: ReadRule = { description: "", agents: [], problems: [...split.problems] };
  const problem = (key: string | undefined, message: string) => read.problems.push(problemAt(at, key === undefined ? undefined : (fieldLine(split.lines, key) ?? 2), message));
  if (!split.has) {
    read.problems.push(problemAt(at, 1, "A rule starts with a header between two `---` lines: a description, who it is for (`agents:`), and what makes it fire if it is not always on. Its text follows the header."));
    return read;
  }
  const h = split.header;
  if (h === undefined) return read;
  read.problems.push(...unknownFields(split, RULE_FIELDS, at, "a rule"));
  let broken = false;
  const fail = (key: string | undefined, message: string) => {
    broken = true;
    problem(key, message);
  };

  if (typeof h.description === "string") read.description = h.description.trim();
  else if (h.description !== undefined) problem("description", "`description:` is one line of text.");

  // What a person calls the rule: a short phrase, read as written; a title that is no text, or ends a sentence, is reported.
  if (typeof h.title === "string" && h.title.trim() !== "") {
    read.title = h.title.trim();
    if (read.title.endsWith(".")) problem("title", `${TITLE_FORM}.`);
  } else if (h.title !== undefined && h.title !== null) problem("title", `${TITLE_FORM}.`);

  const listed = h.agents === "all" ? "all" : nameList(h.agents);
  const agents = Array.isArray(listed) && listed.includes("all") ? "all" : listed;
  if (agents === undefined || (agents !== "all" && agents.length === 0)) fail("agents", "It needs `agents:`, who it is for: `agents: all`, or a list of agents by name, `agents: [author, gm]`.");
  else read.agents = agents;

  const needs = nameList(h.needs);
  if (needs === undefined) fail("needs", "`needs:` names the files the rule is in force only while they are: a rule's name or an instruction file's, `needs: TURN`.");

  const triggers = (["condition", "question", "at", "every"] as const).filter((key) => Object.hasOwn(h, key));
  if (triggers.length > 1) fail(triggers[1], `A rule fires on one thing: a pattern (\`condition:\`), a question, a moment (\`at:\`) or a count of turns (\`every:\`). This one has ${triggers.map((t) => `\`${t}:\``).join(" and ")}.`);

  let fact: FactTest | undefined;
  if (Object.hasOwn(h, "fact")) {
    const parsed = typeof h.fact === "string" ? parseFactTest(h.fact) : { error: FACT_FORM };
    if ("error" in parsed) fail("fact", parsed.error);
    else fact = parsed;
  }

  let command: string | undefined;
  if (Object.hasOwn(h, "command")) {
    if (typeof h.command === "string" && h.command.trim() !== "") command = h.command;
    else fail("command", "`command:` is a command line, in quotes, that answers yes or no: `command: 'python3 check.py'`.");
  }

  let when: RuleWhen = { trigger: "always" };
  const trigger = triggers[0];
  if (trigger === "condition") {
    read.trigger = "pattern";
    let pattern: RegExp | undefined;
    const ignoreCase = h.case === undefined || h.case === null || h.case === "exact" ? false : h.case === "ignore" ? true : undefined;
    if (ignoreCase === undefined) fail("case", "`case:` is `ignore` to find the pattern whatever the case of its letters, so that `a testament to` finds `A testament to` too; left out, the case counts.");
    if (typeof h.condition !== "string" || h.condition === "") fail("condition", "`condition:` is a pattern to look for, in quotes: `condition: 'a testament to'`.");
    else {
      try {
        pattern = new RegExp(h.condition, ignoreCase === true ? "i" : "");
      } catch (error) {
        fail("condition", `The pattern cannot be read (${error instanceof Error ? error.message : String(error)}). It is a JavaScript regular expression; to look for a character such as ( or ? itself, put \\ before it.`);
      }
    }
    const scope = parseScope(h.scope, ["text", "thinking", "reply", "arguments", "result"]);
    if (scope === undefined) fail(h.scope === undefined ? "condition" : "scope", `${SCOPE_FORM}.`);
    const interrupt = h.interrupt === undefined || h.interrupt === null || h.interrupt === "always" ? true : h.interrupt === "never" ? false : undefined;
    if (interrupt === undefined) fail("interrupt", "`interrupt:` is `never` to let the agent finish what it is writing and be reminded after it; left out, the call is stopped at the match.");
    const hold = h.hold === undefined || h.hold === null ? false : typeof h.hold === "boolean" ? h.hold : undefined;
    if (hold === undefined) fail("hold", "`hold:` is `true` or `false`.");
    if (hold === true && scope !== undefined && !scope.some((s) => s.watch === "arguments")) problem("hold", "`hold:` acts only on a tool's arguments, and this rule does not look at any.");
    if (pattern !== undefined && scope !== undefined && interrupt !== undefined && hold !== undefined) when = { trigger: "pattern", pattern, scope, interrupt, hold };
  } else if (trigger === "question") {
    read.trigger = "question";
    const scope = parseScope(h.scope, ["text", "thinking", "reply"]);
    if (typeof h.question !== "string" || h.question.trim() === "") fail("question", "`question:` is a question the judging model answers yes or no.");
    if (scope === undefined) fail(h.scope === undefined ? "question" : "scope", "`scope:` says what the question is about: text, thinking or reply.");
    const interrupt = h.interrupt === "always" ? true : h.interrupt === undefined || h.interrupt === null || h.interrupt === "never" ? false : undefined;
    if (interrupt === undefined) fail("interrupt", "`interrupt:` is `always` to have the agent wait for the judging model's answer before its next call; left out, the agent goes on and the answer comes in when it comes.");
    if (h.interrupt === "never") problem("interrupt", "`interrupt: never` is not read for a question: left out, the agent goes on and the answer comes in when it comes; `always` has it wait for the answer.");
    const judge = h.judge === undefined || h.judge === null ? undefined : typeof h.judge === "string" && h.judge.trim() !== "" ? h.judge.trim() : false;
    if (judge === false) fail("judge", "`judge:` names the connection the judging model is reached through, by its name or its id.");
    // How likely yes must be where a classifier answers the question; a likelihood past 0 or 1 means nothing.
    const bar = h.bar === undefined || h.bar === null ? undefined : typeof h.bar === "number" && Number.isFinite(h.bar) && h.bar >= 0 && h.bar <= 1 ? h.bar : false;
    if (bar === false) fail("bar", "`bar:` is not a number from 0 to 1.");
    if (typeof h.question === "string" && scope !== undefined && interrupt !== undefined && judge !== false && bar !== false) when = { trigger: "question", question: h.question.trim(), scope, interrupt, ...(judge !== undefined ? { judge } : {}), ...(bar !== undefined ? { bar } : {}) };
  } else if (trigger === "at") {
    read.trigger = command !== undefined ? "command" : "moment";
    const moment = MOMENTS.find((m) => m === h.at);
    if (moment === undefined) fail("at", `\`at:\` is one of ${MOMENTS.join(", ")}.`);
    else when = { trigger: "moment", at: moment, ...(fact !== undefined ? { fact } : {}), ...(command !== undefined ? { command } : {}) };
  } else if (trigger === "every") {
    read.trigger = "interval";
    if (typeof h.every !== "number" || !Number.isInteger(h.every) || h.every < 1) fail("every", "`every:` is a whole number of turns: `every: 10`.");
    else when = { trigger: "interval", every: h.every, ...(fact !== undefined ? { fact } : {}) };
  } else read.trigger = "always";

  if (Object.hasOwn(h, "fact") && trigger !== "at" && trigger !== "every") fail("fact", `\`fact:\` is tested at a moment: give the rule \`at:\` (${MOMENTS.join(", ")}) or \`every:\`.`);
  if (Object.hasOwn(h, "command") && trigger !== "at") fail("command", `\`command:\` is asked at a moment: give the rule \`at:\` (${MOMENTS.join(", ")}).`);
  if (trigger !== "condition" && trigger !== "question" && h.scope !== undefined) problem("scope", "`scope:` goes with `condition:` or `question:`, and is not read here.");
  if (trigger !== "condition" && trigger !== "question" && h.interrupt !== undefined) problem("interrupt", "`interrupt:` goes with `condition:` or `question:`, and is not read here.");
  if (trigger !== "condition" && h.hold !== undefined) problem("hold", "`hold:` goes with `condition:`, and is not read here.");
  if (trigger !== "question" && h.judge !== undefined) problem("judge", "`judge:` goes with `question:`, and is not read here.");
  if (trigger !== "question" && h.bar !== undefined) problem("bar", "`bar:` is set on a rule that asks no question; it is for a rule with `question:`.");
  if (trigger !== "condition" && h.case !== undefined) problem("case", "`case:` goes with `condition:`, and is not read here.");

  const turns = nameList(h.turns);
  if (turns === undefined) fail("turns", "`turns:` names the kinds of turn an always-on rule is for: `turns: [swipe, regenerate]`.");
  else if (turns.length > 0 && trigger !== undefined) problem("turns", "`turns:` is for always-on rules, and is not read on a rule that fires.");

  // Each skill named is given whole after the body, whenever the rule is.
  const skills = nameList(h.skills);
  if (skills === undefined) fail("skills", "`skills:` names the skills whose whole text follows the rule's own, by their names: `skills: [combat]`.");

  const repeat = parseRepeat(h.repeat);
  if (repeat === undefined) fail("repeat", `${REPEAT_FORM}.`);

  const text = parseTemplate(split.body, { ...at, firstLine: split.bodyLine });
  read.problems.push(...text.problems);
  if (broken || text.template === undefined || agents === undefined || needs === undefined || repeat === undefined || skills === undefined) return read;
  read.rule = {
    name,
    description: read.description,
    ...(read.title !== undefined ? { title: read.title } : {}),
    agents,
    needs,
    ...(trigger === undefined && turns !== undefined && turns.length > 0 ? { turns } : {}),
    when,
    repeat,
    text: text.template,
    skills,
    path: file.path,
    level: file.level,
    hash: file.hash,
    replaces,
    lines: {
      ...(fact !== undefined ? { fact: fieldLine(split.lines, "fact") ?? 2 } : {}),
      ...(needs.length > 0 ? { needs: fieldLine(split.lines, "needs") ?? 2 } : {}),
      ...(trigger === "question" ? { question: fieldLine(split.lines, "question") ?? 2 } : {}),
      body: split.bodyLine,
    },
  };
  return read;
}
