// `skill_load` and `suggest` (§6.8, §5.1). `skill_load` gives a skill's text by its name, through the
// guidance loader, from whichever level has it in force, but a skill that is off for the agent that
// asks, and one whose whole text already stands before it (always, or a rule put it there in this
// run), which it says it does; a skill in brief it gives whole, as it gives a listed one. `skillsIndex`
// lists the skills in force that are listed for an agent that can load them, by name and description
// (§5.4: only names and descriptions sit in the prompt), lays out each in brief by its brief, and gives
// the whole text of each that is always before it. How a skill stands before an agent is its files'
// `skills`, as read for the run it was made for (`skillStanding`). `suggest`
// hands the user a proposed change to one of their files or to lore, with its reason; the host keeps
// it for the user to accept, edit or dismiss, and nothing is changed by it. A file is named as the
// agents' view has it.
import type { SkillMode, Suggestion } from "../../contract";
import type { Guidance } from "../../files/api";
import { skillStanding } from "../../files/definitions";
import { SKILLS_PART, skillsLaidOut, skillsWhole } from "../../files/skills";
import { answer, argumentsOf, fieldsOf, type OwnTool, text } from "../kit";
import { type BaseToolsDeps, inChat, noticesOf, textsOf, wordsOf } from "./deps";
import { checkLoreAbort, readLore } from "./lore";

/** The tool that gives a skill's text by its name. */
export const SKILL_LOAD = "skill_load";

/**
 * The skills in force as they stand before an agent (`standing`), laid out by the skills part: each
 * listed one by its name and the description its header gives, for an agent that can call
 * `skill_load`, which loads them by those names (it holds it, or it holds `tool_use` and the skills'
 * family is in its reach: the caller says which); then each in brief by its name and its brief (its
 * description where it has none), with `load` for an agent that can load it whole; then the whole text
 * of each that is always before it, whether it can load them or not. Empty where it is given none of
 * these, while no skill is in force, or when the part is not a template.
 */
export async function skillsIndex(guidance: Pick<Guidance, "part" | "skills" | "skill">, canLoad: boolean, standing: (skill: string) => SkillMode): Promise<string> {
  const skills = await guidance.skills();
  const listed = canLoad ? skills.filter((skill) => standing(skill.name) === "listed") : [];
  const briefed = skills.flatMap((skill) => (standing(skill.name) === "brief" ? [{ name: skill.name, brief: skill.brief ?? skill.description, ...(canLoad ? { load: true as const } : {}) }] : []));
  const loaded = await skillsWhole(guidance, skills.flatMap((skill) => (standing(skill.name) === "always" ? [skill.name] : [])));
  if (listed.length === 0 && briefed.length === 0 && loaded.length === 0) return "";
  return skillsLaidOut(guidance, {
    ...(listed.length > 0 ? { listed: true as const, skills: listed.map(({ name, description }) => ({ name, description })) } : {}),
    ...(briefed.length > 0 ? { briefed } : {}),
    ...(loaded.length > 0 ? { loaded } : {}),
  });
}

export function skillLoad(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get(SKILL_LOAD);
  return {
    name: SKILL_LOAD,
    family: "skills",
    tier: "read",
    // It reads a skill's guidance: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf({ name: { type: "string" } }, ["name"], own),
    async run(args, ctx) {
      const name = (text(fieldsOf(args), "name") ?? "").trim();
      const [words, skill, definition] = await Promise.all([wordsOf(deps.guidance), name === "" ? undefined : deps.guidance.skill(name), deps.guidance.definition(ctx.agent.definition, deps.runOf(ctx.agent))]);
      if (skill === undefined) return answer(words("no_skill", { name }), true);
      const mode = skillStanding(skill.name, definition?.skills).mode;
      // A skill that is off for this agent is not given it.
      if (mode === "off") return answer((await noticesOf(deps.guidance))("skill_off", { name: skill.name }), true);
      // A skill whose whole text already stands before the agent is not given again: it is always before it, laid out in its opening by the skills part, or a rule or a workflow's phase put it there in this run.
      const before = (mode === "always" && (await deps.guidance.part(SKILLS_PART))?.format === "template") || deps.skillsGiven?.(ctx.agent).includes(skill.name) === true || ctx.kept?.workflow.now(ctx).skills.includes(skill.name) === true;
      if (before) return answer((await noticesOf(deps.guidance))("skill_before", { name: skill.name }));
      return answer(skill.body);
    },
  };
}

export function suggest(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get("suggest");
  return {
    name: "suggest",
    // It records a suggestion in the session's list of them: calls of one answer that add to it take effect in the answer's order.
    touches: () => ["suggestions"],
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
      if (lore !== undefined) {
        const entries = await readLore(deps.env.lore, at.scope, [lore], ctx.agent, ctx.signal);
        checkLoreAbort(ctx.signal);
        if (!Array.isArray(entries)) return answer(words("lore_refused", entries), true);
        if (!entries.length) return answer(words("no_entry", { id: lore }), true);
        const was = text(given, "was");
        if (was && !entries.some((entry) => entry.text.includes(was))) return answer(words("lore_refused", { reason: "stale", retryable: true }), true);
      }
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
      if ("lore" in handed || "newLore" in handed) checkLoreAbort(ctx.signal);
      try {
        const filed = await deps.env.events.suggestion(at.scope, ctx.agent, { target: handed, text: text(given, "text") ?? "", reason: text(given, "reason") ?? "", ...(Object.keys(draft).length > 0 ? { draft } : {}), ...(was !== undefined && was !== "" ? { was } : {}) });
        return filed.kept ? answer(words("suggested")) : answer(words("suggest_full", { most: filed.openMost }), true);
      } catch (error) {
        if ("file" in handed) throw error;
        // An ambiguous write outcome is never a retryable read refusal.
        checkLoreAbort(ctx.signal, error);
        return answer((await noticesOf(deps.guidance))("failed", { tool: "suggest" }), true);
      }
    },
  };
}
