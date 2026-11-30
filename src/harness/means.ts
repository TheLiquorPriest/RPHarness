// What a turn's run and a job's run (§13.5) both make their agents with: a part of a given
// format, the texts the runners send a model from the tool answers' file, as each definition reads
// them, the connection a definition names, and the connection an agent of it goes on once a call of
// its was refused under its provider's policy.
import { joined } from "../agents/attachments";
import type { Log, ModelsApi, RunScope } from "../contract";
import type { AgentDefinition, Guidance, LinesPart, PromptPart, TemplatePart } from "../files/api";
import type { RunnerTexts, RunsOn } from "../loop";
import { connectionNamed } from "../model/runs-on";
import type { ModelSource, UserChoice } from "../model/source";
import { errorWords } from "../model/words";
import { invalidFields, type Words } from "../tools";
import { agentEffort, type Settings } from "./settings";

export function template(part: PromptPart | undefined): TemplatePart | undefined {
  return part?.format === "template" ? part : undefined;
}

export function lines(part: PromptPart | undefined): LinesPart | undefined {
  return part?.format === "lines" ? part : undefined;
}

/**
 * The texts a run's runners send a model, each from a file: the line an agent goes on under after a
 * rule stopped its call (`continue-after-rule`) and after its call broke off and is made again
 * (`continue-after-break`), and the tool answers' lines for a call that could not run or whose tool
 * failed; a call that does not fit its tool is given its tool's whole schema only where it is no
 * longer than `schemaShown`.
 */
export function runnerTexts(words: Words, goOn: TemplatePart | undefined, broke: TemplatePart | undefined, schemaShown: number): RunnerTexts {
  return {
    continueAfterRule: (fields) => joined([goOn?.render(fields).text ?? ""]),
    continueAfterBreak: (fields) => joined([broke?.render(fields).text ?? ""]),
    notFound: (fields) => words("not_held", fields),
    invalid: (fields) => words("invalid", invalidFields(fields, schemaShown)),
    cutShort: (fields) => words("cut_short", fields),
    failed: (fields) => words("failed", fields),
    unfinished: (fields) => words("unfinished", fields),
    notStarted: (fields) => words("not_started", fields),
    pastAnswerCount: (fields) => words("past_answer_count", fields),
    pastMessageCount: (fields) => words("past_message_count", fields),
    said: (fields) => words("said", fields),
  };
}

/** The texts a run's runners send a model, from the files as `guidance` reads them: read as a definition (`Guidance.as`), its own wording of them where it has one. */
export async function runnerTextsOf(guidance: Guidance, schemaShown: number): Promise<RunnerTexts> {
  const [notices, goOn, broke] = await Promise.all([guidance.part("tool-notices"), guidance.part("continue-after-rule"), guidance.part("continue-after-break")]);
  const answers = lines(notices);
  return runnerTexts((name, fields) => answers?.line(name, fields), template(goOn), template(broke), schemaShown);
}

/** A definition's connection, as its header names it among the user's connections: the choice for the model layer, and the connection's id and name where they are known. */
export interface Connection {
  choice: UserChoice;
  id: string | null;
  name: string | null;
  /** How the trace names it. */
  label: string;
}

/**
 * The connection a definition (or a rule's `judge:`) names among the scope's user's connections
 * (`connectionNamed`): `default` (or none) is his default connection; any other name is a
 * connection's name or id. The choice carries the run's scope, so its calls read the model layer's
 * settings at its chat's levels. The effort is the one the settings and its header give an agent of
 * the definition (`agentEffort`); where they give none, the connection's own. How long its prompts
 * are kept is the definition's own setting where it has one (`agents.<definition>.cacheRetention`);
 * else the model layer reads its connection's, then every call's. A judging call is no agent's
 * (`settings` undefined): the definition's effort alone.
 */
export async function connectionOf(connections: ModelsApi, scope: RunScope, definition: Pick<AgentDefinition, "model" | "effort" | "toolsAs"> & { name?: string }, log: Log, settings: Pick<Settings, "agents" | "efforts"> | undefined): Promise<Connection> {
  const named = definition.model === undefined || definition.model === "default" ? null : definition.model;
  const list = await connections.list(scope.user).catch((error: unknown) => {
    log.warn("The connections could not be listed.", { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  });
  const view = list === undefined ? undefined : connectionNamed(list, definition.model);
  const id = view?.id ?? named;
  const name = view?.name ?? named;
  const effort = settings === undefined ? definition.effort : agentEffort(settings, definition, { id: id ?? null, name });
  const kept = settings !== undefined && definition.name !== undefined && Object.hasOwn(settings.agents, definition.name) ? settings.agents[definition.name]?.cacheRetention : undefined;
  return {
    choice: { user: scope.user, scope, connectionId: named === null ? null : id, model: null, ...(effort !== undefined ? { effort } : {}), ...(definition.toolsAs !== undefined ? { toolsAs: definition.toolsAs } : {}), ...(kept !== undefined && kept !== null ? { cacheRetention: kept } : {}) },
    id: id ?? null,
    name,
    label: name ?? "default",
  };
}

/**
 * Where an agent of `definition` goes on once a call of its was refused under its provider's policy
 * and its retries are spent (`calls.refusalFallback`, `named`): that connection, found as `connect`
 * finds the one a definition names, so the effort is the one the settings give an agent of the
 * definition on it, with that connection's own model; or the model layer's words for why it could
 * not be had. None where the setting names none.
 */
export function refusalFallback(named: string | null | undefined, definition: AgentDefinition, connect: (definition: AgentDefinition) => Promise<Pick<Connection, "choice" | "label">>, models: Pick<ModelSource, "agentModel">): (() => Promise<RunsOn | { error: string }>) | undefined {
  if (named === null || named === undefined || named.trim() === "") return undefined;
  return async () => {
    try {
      const connection = await connect({ ...definition, model: named });
      const model = await models.agentModel({ ...connection.choice, model: null });
      return { model: model.model, streamFn: model.streamFn, connection: connection.label, thinkingLevel: model.thinkingLevel, ...(model.asked !== undefined ? { effortSet: model.asked } : {}) };
    } catch (error) {
      return { error: errorWords(error) };
    }
  };
}
