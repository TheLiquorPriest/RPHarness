// How each skill in force stands before each definition's agents at a scope (series 1.2.1's design of
// agents, item 5): the read RPE's Agents page draws its grid of agents against skills from
// (`definitions.skills`). Each cell is a definition by a skill: its mode as its general run reads it
// (its files' `skills`, in `skillStanding`'s order), what says so (the entry and the file that sets
// it: a file of the user's as `setting`, ours or a whole file's header as `header`), the rules in
// force for the definition whose `skills:` names the skill, and, for a definition whose fixed list
// holds `workflow`, the phases of the workflows in force that give the skill whole. It reads the
// files and writes nothing.
import type { DefinitionSkill, Scope } from "../contract";
import { loadGuidance } from "../files";
import { skillStanding } from "../files/definitions";
import { WORKFLOW } from "../tools/base/workflow";
import type { SettingsHost } from "./settings";

/** Each definition in force by each skill in force at a scope: how the skill stands before its agents, what says so, the rules that name it for it, and the phases that give it. */
export async function definitionSkills(host: Pick<SettingsHost, "files">, scope: Scope): Promise<DefinitionSkill[]> {
  const guidance = loadGuidance(host.files, scope);
  const [views, skills, rules, workflows] = await Promise.all([guidance.definitions(), guidance.skills(), guidance.rules(), guidance.workflows()]);
  const out: DefinitionSkill[] = [];
  for (const view of views) {
    const definition = await guidance.definition(view.name);
    if (definition === undefined) continue;
    const own = rules.filter((rule) => rule.inForce && (rule.agents === "all" || rule.agents.includes(definition.name)));
    for (const skill of skills) {
      const standing = skillStanding(skill.name, definition.skills);
      const { entry } = standing;
      // The entry where its files set it (a folder's `skills.yml`, a whole file's header), the definition's own file where a whole file's header gives none of its lines.
      const settled = entry === undefined ? undefined : definition.keys.entry("skills", "skills", [entry]);
      const written = settled?.source ?? (entry === undefined ? undefined : definition.source);
      const from: DefinitionSkill["from"] =
        entry === undefined || written === undefined ? { by: "default" } : { by: settled !== undefined && !settled.ours ? "setting" : "header", entry, level: written.level, path: written.path, ...(settled?.source.line !== undefined ? { line: settled.source.line } : {}) };
      out.push({
        definition: definition.name,
        skill: skill.name,
        mode: standing.mode,
        from,
        rules: own.filter((rule) => rule.skills?.includes(skill.name) === true).map((rule) => ({ name: rule.name, path: rule.path, level: rule.level, trigger: rule.trigger ?? "always" })),
        phases: !definition.tools.includes(WORKFLOW)
          ? []
          : workflows.flatMap((workflow) => workflow.phases.flatMap((phase) => (phase.skills?.includes(skill.name) === true ? [{ workflow: workflow.name, phase: phase.name, path: workflow.source.path, level: workflow.source.level }] : []))),
      });
    }
  }
  return out;
}
