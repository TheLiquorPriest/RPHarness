// `workflow` and the workflows' index (§ "A workflow, as a file"). A workflow is a file of a turn's
// instructions in phases; an agent whose fixed list holds `workflow` is given the index of the
// workflows in force that say when they fit (`workflowsIndex`, laid out by `.prompts/workflows.md`),
// chooses one by what the turn asks, loads it with `workflow {name}`, and marks each phase as it
// enters it with `workflow {phase}`. Code runs no step of one: the tool answers with the workflow's
// body and its phases, or with the phase's line and the whole text of the skills the phase gives,
// each that is not before the agent already, once a run as a rule's `skills:` are; and records the
// choice and each phase on the agent's trace. A name not in force, or a phase its workflow does not
// list, is answered with the names there are, and nothing is recorded. Every word it answers with is
// a line of `.prompts/workflow.md`.
import type { AgentRef, TraceEvent } from "../../contract";
import { joined } from "../../agents/attachments";
import type { Guidance, WorkflowEntry } from "../../files/api";
import { skillStanding } from "../../files/definitions";
import { SKILLS_PART, skillsLaidOut, skillsWhole } from "../../files/skills";
import { answer, argumentsOf, fieldsOf, type OwnTool, text } from "../kit";
import { type BaseToolsDeps, linesOf } from "./deps";

/** The tool an agent chooses a workflow and marks its phases with: an agent whose fixed list holds it is given the workflows' index. */
export const WORKFLOW = "workflow";
/** The prompt part that lays out the workflows' index (`.prompts/workflows.md`). */
export const WORKFLOWS_PART = "workflows";
/** The prompt part that holds every line `workflow` answers with (`.prompts/workflow.md`). */
const WORKFLOW_PART = "workflow";

/** A `workflow` record of the trace. */
export type WorkflowEvent = Extract<TraceEvent, { kind: "workflow" }>;

/** What one agent's run holds of workflows. */
interface AgentWorkflows {
  /** The workflow it follows now: the one it named last. */
  chosen?: string;
  /** Every workflow whose body it was given in this run. */
  loaded: Set<string>;
  /** The skills a phase gave it whole in this run. */
  skills: Set<string>;
}

/** What `workflow` keeps of each agent's run, by the agent's id: the workflow it chose, those it was given, and the skills their phases gave it whole. */
export class WorkflowRuns {
  readonly #by = new Map<string, AgentWorkflows>();

  #of(agent: AgentRef): AgentWorkflows {
    let kept = this.#by.get(agent.id);
    if (kept === undefined) {
      kept = { loaded: new Set(), skills: new Set() };
      this.#by.set(agent.id, kept);
    }
    return kept;
  }

  /** The workflow the agent follows now; none before it chose one. */
  chosen(agent: AgentRef): string | undefined {
    return this.#by.get(agent.id)?.chosen;
  }

  /** Whether the agent was given the workflow's body in this run. */
  loaded(agent: AgentRef, name: string): boolean {
    return this.#by.get(agent.id)?.loaded.has(name) === true;
  }

  /** The agent chose `name`, and holds its body from here on. */
  choose(agent: AgentRef, name: string): void {
    const kept = this.#of(agent);
    kept.chosen = name;
    kept.loaded.add(name);
  }

  /** The skills a phase gave the agent whole in this run, by name. */
  skillsGiven(agent: AgentRef): string[] {
    return [...(this.#by.get(agent.id)?.skills ?? [])];
  }

  /** A phase gave the agent these skills whole. */
  gave(agent: AgentRef, names: readonly string[]): void {
    const kept = this.#of(agent);
    for (const name of names) kept.skills.add(name);
  }
}

/** What `workflow` works with beside the base tools' own. */
export interface WorkflowDeps {
  /** What it keeps of each agent's run. */
  runs: WorkflowRuns;
  /** Records a choice or a phase entered on the agent's trace; none records nothing. */
  traced?(agent: AgentRef, event: WorkflowEvent): void;
  /** The workflows the agent's briefing was handed whole this run, for a situation of its turn, by name: each stands before it already. */
  handed?(agent: AgentRef): readonly string[];
}

/** The workflows' index as an agent is given it: each workflow in force that says when it fits (`when:`), by name, with that line and its phases, laid out by the workflows part. Empty where none says when it fits, or the part is not a template. */
export async function workflowsIndex(guidance: Pick<Guidance, "part" | "workflows">): Promise<string> {
  const listed = (await guidance.workflows()).filter((workflow): workflow is WorkflowEntry & { when: string } => workflow.when !== undefined);
  if (listed.length === 0) return "";
  const part = await guidance.part(WORKFLOWS_PART);
  if (part?.format !== "template") return "";
  const workflows = listed.map((workflow) => ({
    name: workflow.name,
    when: workflow.when,
    ...(workflow.phases.length > 0 ? { phases: workflow.phases.map((phase) => phase.name).join(", "), steps: workflow.phases.map((phase) => ({ name: phase.name, line: phase.line, ...(phase.skills !== undefined ? { skills: phase.skills } : {}) })) } : {}),
  }));
  return part.render({ workflows }).text.replace(/^\n+/, "").trimEnd();
}

export function workflowTool(deps: BaseToolsDeps, own: WorkflowDeps): OwnTool {
  const file = deps.texts.get(WORKFLOW);
  const { guidance } = deps;
  return {
    name: WORKFLOW,
    family: WORKFLOW,
    tier: "read",
    description: file?.description ?? "",
    parameters: argumentsOf({ name: { type: "string" }, phase: { type: "string" } }, [], file),
    async run(args, ctx) {
      const given = fieldsOf(args);
      const named = text(given, "name")?.trim() || undefined;
      const phase = text(given, "phase")?.trim() || undefined;
      const agent = ctx.agent;
      const words = await linesOf(guidance, WORKFLOW_PART);
      const inForce = async (): Promise<{ names: string[]; workflow_count: number }> => {
        const names = (await guidance.workflows()).map((workflow) => workflow.name);
        return { names, workflow_count: names.length };
      };
      const chosen = own.runs.chosen(agent);
      const target = named ?? chosen;
      if (target === undefined) return answer(words(phase === undefined ? "nothing_named" : "none_chosen", await inForce()), true);
      const workflow = await guidance.workflow(target);
      if (workflow === undefined) return answer(words("not_found", { name: target, ...(await inForce()) }), true);
      const phases = workflow.phases.map((p) => p.name);
      const entered = phase === undefined ? undefined : workflow.phases.find((p) => p.name === phase);
      if (phase !== undefined && entered === undefined) return answer(words("no_phase", { name: workflow.name, phase, phases, phase_count: phases.length }), true);

      const out: (string | undefined)[] = [];
      // A name with no phase, or a workflow other than the one it follows, is a choice: the body is given, or said to be before it already.
      if (named !== undefined && (entered === undefined || named !== chosen)) {
        const handed = own.handed?.(agent).includes(workflow.name) === true;
        const before = handed || own.runs.loaded(agent, workflow.name);
        own.runs.choose(agent, workflow.name);
        own.traced?.(agent, { kind: "workflow", workflow: workflow.name, by: "chosen" });
        if (before) out.push(words("already", { name: workflow.name, ...(handed ? { handed: true } : {}), ...(phases.length > 0 ? { phases, phase_count: phases.length } : {}) }));
        else {
          out.push(words("loaded", { name: workflow.name, ...(phases.length > 0 ? { phases, phase_count: phases.length } : {}) }));
          out.push(workflow.body.replace(/^\n+/, "").trimEnd());
          const listed = workflow.phases.flatMap((p) => words("phase_listed", { phase: p.name, line: p.line, ...(p.skills !== undefined ? { skills: p.skills.join(", ") } : {}) }) ?? []);
          if (listed.length > 0) out.push(listed.join("\n"));
        }
      }
      if (entered !== undefined) {
        // The skills the phase names that stand before the agent already: always before it, put there by a rule this run, or given by a phase.
        const skills = entered.skills ?? [];
        const [definition, part] = skills.length > 0 ? await Promise.all([guidance.definition(agent.definition), guidance.part(SKILLS_PART)]) : [];
        const choices = skills.length > 0 ? deps.skills(agent.definition) : undefined;
        const rules = deps.skillsGiven?.(agent) ?? [];
        const phased = own.runs.skillsGiven(agent);
        const isBefore = (skill: string): boolean => (part?.format === "template" && skillStanding(skill, definition?.skills, choices).mode === "always") || rules.includes(skill) || phased.includes(skill);
        const whole = await skillsWhole(guidance, skills.filter((skill) => !isBefore(skill)));
        const gave = whole.map((skill) => skill.name);
        const before = skills.filter(isBefore);
        own.runs.gave(agent, gave);
        own.traced?.(agent, { kind: "workflow", workflow: workflow.name, by: "chosen", phase: entered.name, ...(gave.length > 0 ? { skills: gave } : {}) });
        out.push(words("phase", { name: workflow.name, phase: entered.name, line: entered.line, ...(gave.length > 0 ? { skills: gave.join(", ") } : {}), ...(before.length > 0 ? { before: before.join(", ") } : {}) }));
        if (whole.length > 0) out.push(await skillsLaidOut(guidance, { loaded: whole }));
      }
      const said = joined(out.flatMap((line) => (line === undefined ? [] : [line])));
      return answer(said === "" ? undefined : said);
    },
  };
}
