// How each skill in force stands before each definition's agents at a scope (series 1.2.1's design of
// agents, item 5): the read RPE's Agents page draws its grid of agents against skills from
// (`definitions.skills`). Each cell is a definition by a skill: its mode as a run reads it (the
// setting `agents.<definition>.skills` and the definition's `skills:`, in `skillStanding`'s order),
// what says so (a setting at the level whose config file decides it, or the header), the rules
// in force for the definition whose `skills:` names the skill, and, for a definition whose fixed
// list holds `workflow`, the phases of the workflows in force that give the skill whole. It reads
// the files and writes nothing.
import type { DefinitionSkill, JsonObject, JsonValue, Scope } from "../contract";
import { loadGuidance } from "../files";
import { skillStanding } from "../files/definitions";
import { WORKFLOW } from "../tools/base/workflow";
import { type LevelConfig, readSettings, type SettingsHost, settingLevels } from "./settings";

function isMapping(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The config file that decides `agents.<definition>.skills.<entry>`, as the levels merge: the
 * nearest that sets the entry, unless a nearer one sets the definition's `skills` to something that
 * is no mapping (`~`), which leaves the farther ones out.
 */
function decidingLevel(levels: readonly LevelConfig[], definition: string, entry: string): LevelConfig | undefined {
  for (const level of levels.toReversed()) {
    const agents = level.config["agents"];
    const own = isMapping(agents) ? agents[definition] : undefined;
    const skills = isMapping(own) ? own["skills"] : undefined;
    if (skills === undefined) continue;
    if (!isMapping(skills)) return undefined;
    if (skills[entry] !== undefined) return level;
  }
  return undefined;
}

/** Each definition in force by each skill in force at a scope: how the skill stands before its agents, what says so, the rules that name it for it, and the phases that give it. */
export async function definitionSkills(host: SettingsHost, scope: Scope): Promise<DefinitionSkill[]> {
  const guidance = loadGuidance(host.files, scope);
  const [views, skills, rules, workflows, settings, levels] = await Promise.all([guidance.definitions(), guidance.skills(), guidance.rules(), guidance.workflows(), readSettings(guidance, host, scope), settingLevels(guidance, host, scope)]);
  const out: DefinitionSkill[] = [];
  for (const view of views) {
    const definition = await guidance.definition(view.name);
    if (definition === undefined) continue;
    const setting = settings.agents[definition.name]?.skills;
    const own = rules.filter((rule) => rule.inForce && (rule.agents === "all" || rule.agents.includes(definition.name)));
    for (const skill of skills) {
      const standing = skillStanding(skill.name, definition.skills, setting);
      const entry = standing.entry ?? "";
      // A setting's entry is in the merged settings only where some level's file sets it; the definition's, where its file sets it (a folder's `skills.yml`, a whole file's header).
      const level = standing.from === "setting" ? decidingLevel(levels, definition.name, entry) : undefined;
      const written = standing.from === "header" ? (definition.keys.entry("skills", "skills", [entry])?.source ?? definition.source) : undefined;
      const from: DefinitionSkill["from"] =
        written !== undefined
          ? { by: "header", entry, level: written.level, path: written.path }
          : standing.from === "setting" && level !== undefined
            ? { by: "setting", entry, level: level.level, path: level.path }
            : { by: "default" };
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
