// Skills (§5.4): the Agent Skills shape, a folder with `SKILL.md` holding a name, a description, a
// brief where it has one, and a body. Only the name and description go in the prompt's index; a skill
// in brief before an agent is laid out by its brief (its description where it has none); the body is
// given when asked for, and whole where a skill is always before an agent or a rule names it, laid out
// by the skills part's `loaded` block.

import type { FileText } from "../contract/index";
import type { Guidance, Problem, Replaced, Skill } from "./api";
import { SKILL_FIELDS } from "./api";
import { fieldLine, problemAt, splitHeader, unknownFields } from "./header";
import type { Moves } from "./moved";

/** The part that lists the skills in force and lays out a skill's whole text (`.prompts/skills.md`). */
export const SKILLS_PART = "skills";

/** Each of the skills named that is in force, in the order named, with its whole text: what the skills part's `loaded` block lays out. */
export async function skillsWhole(guidance: Pick<Guidance, "skill">, names: readonly string[]): Promise<{ name: string; body: string }[]> {
  const skills = await Promise.all(names.map((name) => guidance.skill(name)));
  return skills.flatMap((skill) => (skill === undefined ? [] : [{ name: skill.name, body: skill.body.trim() }]));
}

/**
 * The skills part rendered with `fields`, its `loaded` block's opening blank line taken off where it
 * has nothing to stand after; empty where the part is not a template.
 */
export async function skillsLaidOut(
  guidance: Pick<Guidance, "part">,
  fields: { listed?: true; skills?: { name: string; description: string }[]; briefed?: { name: string; brief: string; load?: true }[]; loaded?: { name: string; body: string }[] },
): Promise<string> {
  const part = await guidance.part(SKILLS_PART);
  return part?.format === "template" ? part.render(fields).text.replace(/^\n+/, "") : "";
}

/** The whole text of each skill named that is in force, laid out by the skills part's `loaded` block, as a rule that names them gives them; empty where none is. */
export async function skillsText(guidance: Pick<Guidance, "part" | "skill">, names: readonly string[]): Promise<string> {
  if (names.length === 0) return "";
  const loaded = await skillsWhole(guidance, names);
  return loaded.length === 0 ? "" : (await skillsLaidOut(guidance, { loaded })).trimEnd();
}

/** A rule's text as it is given: its body, then the whole text of the skills it names (`loaded`), a blank line between; the body alone where it names none. */
export function withSkills(body: string, loaded: string | undefined): string {
  if (loaded === undefined || loaded === "") return body;
  return body.trim() === "" ? loaded : `${body.trimEnd()}\n\n${loaded}`;
}

/** A skill's file read under the name it goes by; `moves`: the names that moved, by which a header that names the skill by a name it bore before names this one. */
export function parseSkill(file: FileText, name: string, replaces: Replaced[], moves?: Moves): { skill?: Skill; problems: Problem[] } {
  const at = { path: file.path, level: file.level };
  const split = splitHeader(file.text, at);
  const problems: Problem[] = [...split.problems];
  if (!split.has) {
    problems.push(problemAt(at, 1, "A skill starts with a header between two `---` lines, with its name and a description: the one line the skills' index shows."));
    return { problems };
  }
  const h = split.header;
  if (h === undefined) return { problems };
  problems.push(...unknownFields(split, SKILL_FIELDS, at, "a skill"));
  if (h.name !== undefined && h.name !== name && !(moves !== undefined && typeof h.name === "string" && moves.skill(h.name) === name)) {
    problems.push(problemAt(at, fieldLine(split.lines, "name"), `The header names the skill ${JSON.stringify(h.name)} and its folder is ${name}: a skill goes by its folder's name, so this one is ${name}.`));
  }
  if (typeof h.description !== "string" || h.description.trim() === "") {
    problems.push(problemAt(at, fieldLine(split.lines, "description") ?? 2, "It needs a description: the one line the skills' index shows, which is how an agent knows when to load it. Until it has one it is not in the index."));
    return { problems };
  }
  const brief = typeof h.brief === "string" && h.brief.trim() !== "" ? h.brief.trim() : undefined;
  if (h.brief !== undefined && h.brief !== null && brief === undefined) {
    problems.push(problemAt(at, fieldLine(split.lines, "brief") ?? 2, "`brief:` is a few lines of text: what the skill holds and when to load it whole. As written it is left out, and an agent it stands before in brief is given its description."));
  }
  return { skill: { name, description: h.description.trim(), ...(brief !== undefined ? { brief } : {}), body: split.body, source: { path: file.path, level: file.level, hash: file.hash }, replaces }, problems };
}
