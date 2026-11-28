// `skill_load` and `suggest` (§6.8, §5.1). `skill_load` gives a skill's text by its name, through the
// guidance loader, from whichever level has it in force, but a skill that is off for the agent that
// asks; `skillsIndex` lists the skills in force that are listed for an agent that can load them, by
// name and description (§5.4: only names and descriptions sit in the prompt), and gives the whole
// text of each that is always before it. How a skill stands before an agent is its definition's
// `skills:` and the setting `agents.<definition>.skills` (`skillStanding`). `suggest` hands the user
// a proposed change to one of their files or to lore, with its reason; the host keeps it for the user
// to accept, edit or dismiss, and nothing is changed by it. A file is named as the agents' view has it.
import type { Suggestion } from "../../contract";
import type { Guidance, SkillMode } from "../../files/api";
import { skillStanding } from "../../files/definitions";
import { answer, argumentsOf, fieldsOf, type OwnTool, text } from "../kit";
import { type BaseToolsDeps, inChat, noticesOf, textsOf, wordsOf } from "./deps";

/** The tool that gives a skill's text by its name. */
export const SKILL_LOAD = "skill_load";

/** The part that lists the skills in force and lays out a skill's whole text (`.prompts/skills.md`). */
export const SKILLS_PART = "skills";

/** Each of the skills named that is in force, by its name, with its whole text: what the skills part's `loaded` block lays out. */
async function loadedOf(guidance: Pick<Guidance, "skill">, names: readonly string[]): Promise<{ name: string; body: string }[]> {
  const skills = await Promise.all(names.map((name) => guidance.skill(name)));
  return skills.flatMap((skill) => (skill === undefined ? [] : [{ name: skill.name, body: skill.body.trim() }]));
}

/**
 * The skills in force as they stand before an agent (`standing`), laid out by the skills part: each
 * listed one by its name and the description its header gives, for an agent that can call
 * `skill_load`, which loads them by those names (it holds it, or it holds `tool_use` and the skills'
 * family is in its reach: the caller says which); then the whole text of each that is always before
 * it, whether it can load them or not. Empty where it is given neither, while no skill is in force,
 * or when the part is not a template.
 */
export async function skillsIndex(guidance: Pick<Guidance, "part" | "skills" | "skill">, canLoad: boolean, standing: (skill: string) => SkillMode): Promise<string> {
  const [part, skills] = await Promise.all([guidance.part(SKILLS_PART), guidance.skills()]);
  if (part?.format !== "template" || skills.length === 0) return "";
  const listed = canLoad ? skills.filter((skill) => standing(skill.name) === "listed") : [];
  const loaded = await loadedOf(guidance, skills.flatMap((skill) => (standing(skill.name) === "always" ? [skill.name] : [])));
  if (listed.length === 0 && loaded.length === 0) return "";
  // With nothing listed, the loaded block's opening blank line has nothing to stand after.
  return part.render({ ...(listed.length > 0 ? { listed: true, skills: listed.map(({ name, description }) => ({ name, description })) } : {}), ...(loaded.length > 0 ? { loaded } : {}) }).text.replace(/^\n+/, "");
}

export function skillLoad(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get(SKILL_LOAD);
  return {
    name: SKILL_LOAD,
    family: "skills",
    tier: "read",
    description: own?.description ?? "",
    parameters: argumentsOf({ name: { type: "string" } }, ["name"], own),
    async run(args, ctx) {
      const name = (text(fieldsOf(args), "name") ?? "").trim();
      const [words, skill, definition] = await Promise.all([wordsOf(deps.guidance), name === "" ? undefined : deps.guidance.skill(name), deps.guidance.definition(ctx.agent.definition)]);
      if (skill === undefined) return answer(words("no_skill", { name }), true);
      // A skill that is off for this agent is not given it.
      if (skillStanding(skill.name, definition?.skills, deps.skills(ctx.agent.definition)).mode === "off") return answer((await noticesOf(deps.guidance))("skill_off", { name: skill.name }), true);
      return answer(skill.body);
    },
  };
}

export function suggest(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get("suggest");
  return {
    name: "suggest",
    family: "suggestions",
    tier: "read",
    description: own?.description ?? "",
    parameters: argumentsOf(
      { file: { type: "string" }, lore: { type: "string" }, new_lore: { type: "boolean" }, text: { type: "string" }, reason: { type: "string" }, book: { type: "string" }, title: { type: "string" }, keys: { type: "array", items: { type: "string" } }, was: { type: "string" } },
      ["text", "reason"],
      own,
    ),
    async run(args, ctx) {
      const at = await inChat(deps.guidance, ctx, "suggest");
      if ("answer" in at) return at.answer;
      const given = fieldsOf(args);
      const file = text(given, "file")?.trim() || undefined;
      const lore = text(given, "lore")?.trim() || undefined;
      const targets: Suggestion["target"][] = [...(file !== undefined ? [{ file }] : []), ...(lore !== undefined ? [{ lore }] : []), ...(given["new_lore"] === true ? [{ newLore: true as const }] : [])];
      const words = await wordsOf(deps.guidance);
      const [target] = targets;
      if (target === undefined || targets.length > 1) return answer(words("suggest_target"), true);
      // An entry the agent may not read is one it cannot have a change for.
      if (lore !== undefined && (await deps.env.lore.read(at.scope, [lore], ctx.agent)).length === 0) return answer(words("no_entry", { id: lore }), true);
      let handed = target;
      if (file !== undefined) {
        // A path that leaves the view, or passes through a link, is no file of the user's that anyone could change (§5.1).
        const read = await deps.env.files.read(ctx.scope, file, { start: 1, end: 1 });
        if (read.status === "refused") return answer((await noticesOf(deps.guidance))(`refused_${read.reason}`, { path: read.path, writable: read.writable }), true);
        handed = { file: read.path };
      }
      // A lore suggestion carries its draft whole (§9.5): a new entry's book, title and keys; an edit's passage as it stands.
      const book = text(given, "book")?.trim() || undefined;
      const title = text(given, "title")?.trim() || undefined;
      const keys = textsOf(given["keys"]).map((key) => key.trim()).filter((key) => key !== "");
      const draft = "newLore" in handed ? { ...(book !== undefined ? { book } : {}), ...(title !== undefined ? { title } : {}), ...(keys.length > 0 ? { keys } : {}) } : {};
      const was = "lore" in handed ? text(given, "was") : undefined;
      const filed = await deps.env.events.suggestion(at.scope, ctx.agent, { target: handed, text: text(given, "text") ?? "", reason: text(given, "reason") ?? "", ...(Object.keys(draft).length > 0 ? { draft } : {}), ...(was !== undefined && was !== "" ? { was } : {}) });
      return filed.kept ? answer(words("suggested")) : answer(words("suggest_full", { most: filed.openMost }), true);
    },
  };
}
