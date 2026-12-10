// What a turn's run and a job's run (§13.5) both make their agents with: a part of a given
// format, the texts the runners send a model from the tool answers' file, as each definition reads
// them, what an agent runs on and is held to in its run (its connection, model and effort, its
// limits, sampling and skills, how many of its jobs run at once), read from its files for that run
// by the one order (`runs-on.ts`), and the connection an agent goes on once a call of its was
// refused under its provider's policy.
import { joined } from "../agents/attachments";
import type { DefinitionRun, Log, ModelsApi, RunAs, RunScope, RunsOnResolved, Sampling } from "../contract";
import type { DefinitionLimits, DefinitionSizes, Guidance, LinesPart, PromptPart, SkillChoices, TemplatePart } from "../files/api";
import type { RunnerTexts, RunsOn } from "../loop";
import { connectionNamed } from "../model/runs-on";
import type { ModelSource, UserChoice } from "../model/source";
import { errorWords } from "../model/words";
import { invalidFields, type Words } from "../tools";
import { readOrder, runsOn } from "./runs-on";
import { isConnectionOwn, type Settings } from "./settings";
import { CALLS } from "./settings/calls";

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
    picturesFitted: (fields) => words("pictures_fitted", fields),
  };
}

/** The texts a run's runners send a model, from the files as `guidance` reads them: read as a definition (`Guidance.as`), its own wording of them where it has one. */
export async function runnerTextsOf(guidance: Guidance, schemaShown: number): Promise<RunnerTexts> {
  const [notices, goOn, broke] = await Promise.all([guidance.part("tool-notices"), guidance.part("continue-after-rule"), guidance.part("continue-after-break")]);
  const answers = lines(notices);
  return runnerTexts((name, fields) => answers?.line(name, fields), template(goOn), template(broke), schemaShown);
}

/** An agent's connection among the user's connections: the choice for the model layer, and the connection's id and name where they are known. */
export interface Connection {
  choice: UserChoice;
  id: string | null;
  name: string | null;
  /** How the trace names it. */
  label: string;
}

/**
 * What resolves what an agent runs on in its runs: the user's connections, the run's scope (its
 * calls read the model layer's settings at its chat's levels), the log, the files as the run's
 * guidance reads them, and of the settings the profile in force and each connection's effort.
 */
export interface RunsOnDeps {
  connections: Pick<ModelsApi, "list">;
  scope: RunScope;
  log: Log;
  guidance: Guidance;
  settings: Pick<Settings, "profile" | "efforts">;
}

/** What one run of an agent runs on and is held to, by the one order. */
export interface RunMeans {
  connection: Connection;
  /** Its limits, `time` and `callTime` in milliseconds; none where nothing sets one. */
  limits: DefinitionLimits | undefined;
  /** Its own sampling, each by the name providers take it by; none where nothing sets any. */
  sampling: Sampling | undefined;
  /** How skills stand before it; none where its files say nothing, and every skill is listed. */
  skills: SkillChoices | undefined;
  /** How many jobs whose first agent it is run at once; none where nothing sets it: no limit of its own. */
  jobsAtOnce: number | undefined;
  /** Its window sizing keys from `context.yml` (`sizes.*`, 4.51), where any are set. */
  sizes?: DefinitionSizes;
}

/** Each sampling key as an agent's files write it (`topP`), with the name providers take it by (`top_p`). */
const SAMPLED: ReadonlyMap<string, keyof Sampling> = new Map(Object.values(CALLS).flatMap((def) => ("file" in def ? [[def.file.key.slice("sampling.".length), def.at.split(".").at(-1) as keyof Sampling] as const] : [])));

/** The user's connections, or none where they could not be listed (logged). */
function listed(d: Pick<RunsOnDeps, "connections" | "scope" | "log">) {
  return d.connections.list(d.scope.user).catch((error: unknown) => {
    d.log.warn("The connections could not be listed.", { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  });
}

/**
 * What an agent runs on and is held to in `run`, by the one order (`runs-on.ts`): its files as the
 * run's guidance reads them for that run, among the scope's user's connections (`connectionNamed`).
 * `default` names his default connection, any other name a connection's name or id. A connection
 * given outright (`RunAs.connection`: a resumed run's, `calls.refusalFallback`'s) stands with its
 * own model, its effort found by the rest of the order on it. Where the order gives the connection's
 * or the provider's own model or effort, the choice names none and the model layer gives it; how
 * long its prompts are kept, where its files set none, is the connection's, then every call's.
 */
export async function runMeans(d: RunsOnDeps, agent: string, run: RunAs): Promise<RunMeans & { resolved: RunsOnResolved }> {
  const [read, list] = await Promise.all([readOrder(d.guidance, agent, run, d.settings), listed(d)]);
  const resolved = runsOn(read.order, list);
  const { connection, model, effort, cacheRetention, deferred } = resolved;
  const id = connection.value?.id ?? connection.named;
  const name = connection.value?.name ?? connection.named;
  const sampling: Record<string, number> = {};
  for (const [key, value] of Object.entries(resolved.sampling)) {
    const as = SAMPLED.get(key);
    if (as !== undefined) sampling[as] = value.value;
  }
  const limits = read.definition?.limits;
  const toolsAs = read.definition?.toolsAs;
  return {
    connection: {
      choice: {
        user: d.scope.user,
        scope: d.scope,
        connectionId: connection.named === null ? null : id,
        model: isConnectionOwn(model.from) ? null : model.value,
        ...(effort.value !== null && !isConnectionOwn(effort.from) ? { effort: effort.value } : {}),
        ...(toolsAs !== undefined ? { toolsAs } : {}),
        ...(cacheRetention !== undefined ? { cacheRetention: cacheRetention.value } : {}),
        ...(deferred !== undefined && deferred.value !== null ? { deferred: deferred.value } : {}),
      },
      id,
      name,
      label: name ?? "default",
    },
    limits: limits !== undefined && Object.keys(limits).length > 0 ? limits : undefined,
    sampling: Object.keys(sampling).length > 0 ? (sampling as Sampling) : undefined,
    skills: read.definition?.skills,
    jobsAtOnce: resolved.jobsAtOnce?.value,
    ...(read.definition?.sizes !== undefined ? { sizes: read.definition.sizes } : {}),
    resolved,
  };
}

/** The connection an agent runs on in `run` (`runMeans`). */
export async function connectionOf(d: RunsOnDeps, agent: string, run: RunAs): Promise<Connection> {
  return (await runMeans(d, agent, run)).connection;
}

/** The connection a rule's `judge:` names, outright (`default`: the user's default), among the scope's user's connections: no agent's run, so it is sent on the connection's own model and effort. */
export async function judgeConnection(d: Pick<RunsOnDeps, "connections" | "scope" | "log">, named: string): Promise<Connection> {
  const value = named === "default" ? null : named;
  const list = await listed(d);
  const view = list === undefined ? undefined : connectionNamed(list, value);
  const id = view?.id ?? value;
  const name = view?.name ?? value;
  return { choice: { user: d.scope.user, scope: d.scope, connectionId: value === null ? null : id, model: null }, id, name, label: name ?? "default" };
}

/** What an agent runs on, as `definitions.list` gives it: its connection, model and effort, each with where it comes from, and the profile in force. The level its model is sent is the model layer's to say. */
export function definitionRun(resolved: RunsOnResolved): Omit<DefinitionRun, "sent" | "limits"> {
  return {
    connection: resolved.connection.value,
    model: resolved.model.value,
    effort: resolved.effort.value,
    from: { connection: resolved.connection.from, model: resolved.model.from, effort: resolved.effort.from },
    profile: resolved.profile,
  };
}

/**
 * Where an agent goes on once a call of its was refused under its provider's policy and its retries
 * are spent (`calls.refusalFallback`, `named`): that connection, given outright in the general run
 * (`connect`), so its model is that connection's own and its effort the one the rest of the order
 * gives the agent on it; or the model layer's words for why it could not be had. None where the
 * setting names none.
 */
export function refusalFallback(named: string | null | undefined, connect: (run: RunAs) => Promise<Pick<Connection, "choice" | "label">>, models: Pick<ModelSource, "agentModel">): (() => Promise<RunsOn | { error: string }>) | undefined {
  if (named === null || named === undefined || named.trim() === "") return undefined;
  return async () => {
    try {
      const connection = await connect({ connection: named });
      const model = await models.agentModel({ ...connection.choice, model: null });
      return { model: model.model, streamFn: model.streamFn, ...(model.next !== undefined ? { next: model.next } : {}), connection: connection.label, thinkingLevel: model.thinkingLevel, ...(model.asked !== undefined ? { effortSet: model.asked } : {}) };
    } catch (error) {
      return { error: errorWords(error) };
    }
  };
}
