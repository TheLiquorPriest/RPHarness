// What a turn's run and a job's run (§13.5) both make their agents with: a part of a given
// format, the texts the runners send a model from the tool answers' file, as each definition reads
// them, the connection, model and effort an agent of a definition runs on (the profiles of where it
// runs, its settings, the profile in force, its header, as `settings/profiles.ts` orders them), and
// the connection an agent of it goes on once a call of its was refused under its provider's policy.
import { joined } from "../agents/attachments";
import type { ConnectionList, DefinitionRun, Log, ModelsApi, RunScope } from "../contract";
import type { AgentDefinition, Guidance, LinesPart, PromptPart, TemplatePart } from "../files/api";
import type { RunnerTexts, RunsOn } from "../loop";
import { connectionNamed } from "../model/runs-on";
import type { ModelSource, UserChoice } from "../model/source";
import { errorWords } from "../model/words";
import { invalidFields, type Words } from "../tools";
import { agentConnection, agentEffort, agentModel, isConnectionOwn, profileInForce, type RunAt, type RunOf, type Settings } from "./settings";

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
    notHeldReachable: (fields) => words("not_held_reachable", fields),
    invalid: (fields) => words("invalid", invalidFields(fields, schemaShown)),
    cutShort: (fields) => words("cut_short", fields),
    failed: (fields) => words("failed", fields),
    unfinished: (fields) => words("unfinished", fields),
    notStarted: (fields) => words("not_started", fields),
    pastAnswerCount: (fields) => words("past_answer_count", fields),
    pastMessageCount: (fields) => words("past_message_count", fields),
    said: (fields) => words("said", fields),
    leftOut: (fields) => words("left_out", fields),
  };
}

/** The texts a run's runners send a model, from the files as `guidance` reads them: read as a definition (`Guidance.as`), its own wording of them where it has one. */
export async function runnerTextsOf(guidance: Guidance, schemaShown: number): Promise<RunnerTexts> {
  const [notices, goOn, broke] = await Promise.all([guidance.part("tool-notices"), guidance.part("continue-after-rule"), guidance.part("continue-after-break")]);
  const answers = lines(notices);
  return runnerTexts((name, fields) => answers?.line(name, fields), template(goOn), template(broke), schemaShown);
}

/** A definition's connection, as the settings and its header name it among the user's connections: the choice for the model layer, and the connection's id and name where they are known. */
export interface Connection {
  choice: UserChoice;
  id: string | null;
  name: string | null;
  /** How the trace names it. */
  label: string;
}

/** What of the settings an agent's connection, model and effort are resolved by. */
type RunSettings = Pick<Settings, "agents" | "efforts" | "profile" | "profiles" | "standing">;

/** Marks a definition whose `model:` is the connection it runs on, given outright (`onConnection`). */
const GIVEN = Symbol("connection given outright");

/**
 * A definition to run on `connection` outright, over its settings and the profile in force: where a
 * run goes on on a connection named for it (a resume's), or on the one for refused calls. Its model
 * is that connection's own; its effort the one the settings give an agent of the definition on it.
 */
export function onConnection<D extends object>(definition: D, connection: string): D & { model: string } {
  return { ...definition, model: connection, [GIVEN]: true };
}

/**
 * The connection an agent of a definition (or a rule's `judge:`) runs on among the scope's user's
 * connections (`connectionNamed`), as the settings resolve it (`agentConnection`): where it runs
 * (`at`: a standing session's stretch by its key, a job's first agent), the profile set for that
 * (`standing.<key>.profile`, then `agents.<definition>.jobs.profile`); its own setting, the profile
 * in force, its header's `model:`, else his default connection; `default` is his default, any other
 * name a connection's name or id. The choice carries the run's scope, so its calls read the model
 * layer's settings at its chat's levels. The model is the one those profiles, its setting or the
 * profile in force names (`agentModel`), the effort the one they, the settings and its header give
 * (`agentEffort`); where they give none, the connection's own. How long its prompts are kept is the
 * definition's own setting where it has one (`agents.<definition>.cacheRetention`); else the model
 * layer reads its connection's, then every call's. A judging call is no agent's (`settings`
 * undefined): the connection it names and its effort alone. A connection given outright
 * (`onConnection`) stands over the settings, with its own model.
 */
export async function connectionOf(connections: ModelsApi, scope: RunScope, definition: Pick<AgentDefinition, "model" | "effort" | "toolsAs"> & RunOf, log: Log, settings: RunSettings | undefined, at?: RunAt): Promise<Connection> {
  const outright = settings === undefined || GIVEN in definition;
  const named = outright ? (definition.model === undefined || definition.model === "default" ? null : definition.model) : agentConnection(settings, definition, at).value;
  const list = await connections.list(scope.user).catch((error: unknown) => {
    log.warn("The connections could not be listed.", { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  });
  const view = list === undefined ? undefined : connectionNamed(list, named);
  const id = view?.id ?? named;
  const name = view?.name ?? named;
  const effort = settings === undefined ? { value: definition.effort ?? null, from: { by: "definition" } as const } : agentEffort(settings, definition, { id, name, ...(view?.effort !== undefined ? { effort: view.effort } : {}) }, at);
  const model = outright ? undefined : agentModel(settings, definition, view, at);
  const kept = settings !== undefined && definition.name !== undefined && Object.hasOwn(settings.agents, definition.name) ? settings.agents[definition.name]?.cacheRetention : undefined;
  return {
    choice: {
      user: scope.user,
      scope,
      connectionId: named === null ? null : id,
      // The connection's own model and effort are the model layer's to give where the choice names none.
      model: model === undefined || isConnectionOwn(model.from) ? null : model.value,
      ...(effort.value !== null && !isConnectionOwn(effort.from) ? { effort: effort.value } : {}),
      ...(definition.toolsAs !== undefined ? { toolsAs: definition.toolsAs } : {}),
      ...(kept !== undefined && kept !== null ? { cacheRetention: kept } : {}),
    },
    id,
    name,
    label: name ?? "default",
  };
}

/**
 * What a definition runs on among the user's connections, as `definitions.list` gives it: its
 * connection, model and effort, each resolved as `connectionOf` resolves them, with where each comes
 * from, and the profile in force. The level its model is sent is the model layer's to say.
 */
export function definitionRun(list: ConnectionList, settings: RunSettings, definition: RunOf): Omit<DefinitionRun, "sent" | "limits"> {
  const connection = agentConnection(settings, definition);
  const view = connectionNamed(list, connection.value);
  const model = agentModel(settings, definition, view);
  const effort = agentEffort(settings, definition, { id: view?.id ?? connection.value, name: view?.name ?? connection.value, ...(view?.effort !== undefined ? { effort: view.effort } : {}) });
  return {
    connection: view === undefined ? null : { id: view.id, name: view.name },
    model: model.value,
    effort: effort.value,
    from: { connection: connection.from, model: model.from, effort: effort.from },
    profile: profileInForce(settings),
  };
}

/**
 * Where an agent of `definition` goes on once a call of its was refused under its provider's policy
 * and its retries are spent (`calls.refusalFallback`, `named`): that connection, given outright over
 * the settings and the profile (`onConnection`), so the effort is the one the settings give an agent of the
 * definition on it, with that connection's own model; or the model layer's words for why it could
 * not be had. None where the setting names none.
 */
export function refusalFallback(named: string | null | undefined, definition: AgentDefinition, connect: (definition: AgentDefinition) => Promise<Pick<Connection, "choice" | "label">>, models: Pick<ModelSource, "agentModel">): (() => Promise<RunsOn | { error: string }>) | undefined {
  if (named === null || named === undefined || named.trim() === "") return undefined;
  return async () => {
    try {
      const connection = await connect(onConnection(definition, named));
      const model = await models.agentModel({ ...connection.choice, model: null });
      return { model: model.model, streamFn: model.streamFn, connection: connection.label, thinkingLevel: model.thinkingLevel, ...(model.asked !== undefined ? { effortSet: model.asked } : {}) };
    } catch (error) {
      return { error: errorWords(error) };
    }
  };
}
