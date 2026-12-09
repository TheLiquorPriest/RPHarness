// The judging model of the `question:` rules (§5.4, Appendix D.1): after each message an agent
// finishes, each question rule due on its text or its thinking is put to a model in one call under
// the run's budget, written from `.prompts/judge.md`, whose `yes:` names the answer that fires the
// rule; a question about the reply is put the moment the reply is released, in whichever form, and
// what it fires is held for the next briefing, the reply being shown already. The model is reached
// through the connection the rule's own `judge:` names, else the `rules.judge` setting's, else the
// Author's, the chat's lead's (Appendix D.1). A question that cannot be put (no part, no `yes:`, no
// model) is shown in the run's trace as `rule_failed` each time, never taken as a "no". Each call is
// a session of its own, let go when the call ends: it never carries the lead's session id (§11,
// §10.2), and its start record names the rule and the agent it judges. What fires goes in front of
// the agent as every rule's text does (the runner's work; a run does not end while one is
// unanswered); the rules keep to their `repeat:`. The run waits for judgments still running before
// it keeps what the rules remembered.
//
// Where the user has named a classifier for rules' questions (`rules.classifier.*`, 4.94) and the rule
// names no `judge:` of its own, the question is put first to the classifier, through the model layer's
// call on pi-ai's `Models.classify` (`ModelSource.classify`), written from `.prompts/classifier.md`, and
// fires where how likely yes is reaches the rule's own `bar:`, else `rules.classifier.bar`. Its call is
// told as a judge's is, an agent of its own under the run (`judges`, operation `judge`) with its call's
// records, so the run's usage and the day's count it as every call; what it spent is kept in Pi's
// ledger of the asking agent's conversation, where its seat keeps one, as a picture a tool of its drew
// is, and no conversation is made for it. Where the classifier cannot answer (its part missing, its
// connection or model none, its call failed or answered nothing), the question is put to the judging
// model as with none named, and it is said: once for each question in the trace
// (`rule_unclassified`), once a run for each cause in the log.
import { joined } from "../agents/attachments";
import type { AgentRef, ClassifyFailure, Environment, ModelsApi, RuleView, TraceEvent, Usage } from "../contract";
import type { Guidance, PromptPart, Question, RuleRun, TemplatePart } from "../files/api";
import { AgentRunner, type Budget, type Finished, type Judged, type Judgment, type KeepRequest, type QuestionRules, type RunTrace, type Work } from "../loop";
import { emptyUsage } from "../loop/budget";
import type { LoopMaker } from "../loop/types";
import { classifierPartOf } from "../model/classify";
import type { AgentModel, ModelSource } from "../model/source";
import { connectionNamed } from "../model/runs-on";
import { type Connection, judgeConnection, template } from "./means";
import { userMessage } from "./prompt";
import { callTerms, type Settings } from "./settings";

/** The prompt part the judging model is sent (`.prompts/judge.md`). */
const JUDGE_PART = "judge";
/** The prompt part a classifier is put a question by (`.prompts/classifier.md`). */
const CLASSIFIER_PART = "classifier";

export interface JudgeDeps {
  env: Pick<Environment, "log" | "clock">;
  /** The run's trace: a judge's call is shown and counted as an agent of the run. */
  trace: RunTrace;
  guidance: Guidance;
  rules: RuleRun;
  ids(): string;
  models: ModelSource;
  connections: ModelsApi;
  settings: Settings;
  /** The run's limits, which a judge's call counts against. */
  budget: Budget;
  /** The Author's connection, the chat's lead's (Appendix D.1): a question's judge where neither its rule nor `rules.judge` names one. */
  author(agent: AgentRef): Promise<Connection>;
  /** A judge's work began: the run stops it with the rest. Gives what forgets it once it ends. */
  track(entry: { runner: AgentRunner; work: Work }): () => void;
  /** A rule that fired once its agent's work had ended. */
  late(agent: AgentRef, judged: Judged): void;
  /** Keeps what a judge's call is sent, as the run keeps every agent's (`trace.requests`). */
  keep?(agent: AgentRef): KeepRequest | undefined;
  /** The loop a judge's call runs on: a conversation of its own on the run's seat (`TeamLoops.own`). */
  loop(agent: AgentRef): Promise<LoopMaker>;
  /** The run's work of an agent, where it is at work: a classifier's spend on a question about what it wrote is kept with its conversation's, and observed under its span. Absent, or none at work: kept in the run's records alone. */
  runner?(agent: AgentRef): AgentRunner | undefined;
  /** The run's stop: a classifier's call ends with it. */
  signal?(): AbortSignal;
}

/** Whether an answer gives the word that fires the rule: as its first word, whatever the case of its letters. */
function saysYes(answer: string, yes: string): boolean {
  const said = answer.trim().toLowerCase();
  const word = yes.trim().toLowerCase();
  return said.startsWith(word) && !/[\p{L}\p{N}]/u.test(said.charAt(word.length));
}

/**
 * What keeps a scope's question rules from being asked, for the Rules page (§17.2): the judging
 * model's part missing or switched off, or naming no `yes:`; or a `rules.judge` that names none of
 * the user's connections. None where they can be.
 */
export async function questionsCannot(guidance: Guidance, connections: ModelsApi, user: string, judge: string | undefined): Promise<RuleView["judge"]> {
  const part = template(await guidance.part(JUDGE_PART));
  if (part === undefined) return "part";
  const yes = part.header["yes"];
  if (typeof yes !== "string" || yes.trim() === "") return "yes";
  if (judge === undefined) return undefined;
  return connectionNamed(await connections.list(user), judge) === undefined ? "connection" : undefined;
}

/**
 * What keeps the classifier named for rules' questions from a scope's questions, for the Rules page: its part missing
 * or switched off, its connection none of his, its connection's provider classifying nothing, or its model none of
 * that provider's classifiers. None where none is named, or it can be asked. Its questions then go to the judging model.
 */
export async function classifierCannotView(guidance: Guidance, models: ModelSource, user: string, named: Settings["classifier"]): Promise<RuleView["classifier"]> {
  if (named.connection === undefined || named.model === undefined || models.classify === undefined) return undefined;
  if (classifierPartOf(await guidance.part(CLASSIFIER_PART)) === undefined) return "part";
  const failure = await models.classifierCannot?.(user, { connection: named.connection, model: named.model, ...(named.api !== undefined ? { api: named.api } : {}) });
  if (failure?.code === "connection_gone") return "connection";
  return failure?.code === "classifies_none" || failure?.code === "unknown_model" ? failure.code : undefined;
}

export class Judges implements QuestionRules {
  readonly #d: JudgeDeps;
  /** Judgments still running. */
  readonly #pending = new Set<Promise<unknown>>();
  #part: Promise<TemplatePart | undefined> | undefined;
  #classifier: Promise<PromptPart | undefined> | undefined;
  /** The causes the log has said a question went to the judging model for, this run: each once. */
  readonly #logged = new Set<string>();

  constructor(deps: JudgeDeps) {
    this.#d = deps;
  }

  ask(message: Finished): Judgment[] {
    const d = this.#d;
    const questions = d.rules.questions(message.agent, { text: message.text, ...(message.thinking !== "" ? { thinking: message.thinking } : {}) });
    return questions.map((question) => ({ wait: question.interrupt, answer: this.#put(question) }));
  }

  /**
   * The reply `agent` wrote went out: each question rule due on the reply is put, once, now. Each
   * answer settles with the rule it fired, held for the next briefing, or undefined.
   */
  released(agent: AgentRef, reply: string): Promise<Judged | undefined>[] {
    return this.#d.rules.questions(agent, { text: "", reply }).map((question) => this.#put(question));
  }

  /** Puts one question; the run waits for it before it keeps what the rules remembered. */
  #put(question: Question): Promise<Judged | undefined> {
    const d = this.#d;
    const answer = this.#answer(question).then((yes) => d.rules.answered(question, yes));
    const pending = answer.catch(() => undefined);
    this.#pending.add(pending);
    void pending.finally(() => this.#pending.delete(pending));
    return answer;
  }

  late(agent: AgentRef, judged: Judged): void {
    this.#d.late(agent, judged);
  }

  /** Waits for every judgment still running. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  /** The question answered: by the classifier where one is named and the rule names no judge of its own and it can answer; else by the judging model. */
  async #answer(question: Question): Promise<boolean> {
    return (await this.#classify(question)) ?? this.#judge(question);
  }

  /**
   * The question put to the classifier named for rules' questions: whether how likely yes is reaches its bar. Undefined
   * where it goes to the judging model: none is named, the rule names its own judge, a limit of the run is reached (the
   * judging model's run shows it as it always has), or the classifier could not answer, which is said.
   */
  async #classify(question: Question): Promise<boolean | undefined> {
    const d = this.#d;
    const named = d.settings.classifier;
    const classify = d.models.classify;
    if (question.judge !== undefined || named.connection === undefined || named.model === undefined || classify === undefined) return undefined;
    // A judge of a job's agent is that job's, as the judging model's is.
    const agent: AgentRef = { id: d.ids(), definition: question.agent.definition, parent: question.agent.id, ...(question.agent.job !== undefined ? { job: question.agent.job } : {}) };
    if (d.budget.reached(agent).length > 0) return undefined;
    const part = classifierPartOf(await (this.#classifier ??= d.guidance.part(CLASSIFIER_PART)));
    if (part === undefined) {
      this.#unclassified(question, { code: "part" }, named.connection);
      return undefined;
    }
    const asker = d.runner?.(question.agent);
    const session = d.ids();
    const tell = (event: TraceEvent): void => d.trace.event(agent, undefined, event);
    tell({ kind: "agent_started", definition: question.agent.definition, connection: named.connection, model: named.model, session, given: [], judges: { rule: question.rule, agent: question.agent.id }, operation: "judge" });
    tell({ kind: "call_started", call: 1, connection: named.connection, model: named.model, messages: 0, tools: 0 });
    const begun = d.budget.begin();
    const from = d.env.clock.now();
    const telemetry = asker?.callTelemetry();
    const result = await classify(
      {
        connection: named.connection,
        model: named.model,
        ...(named.api !== undefined ? { api: named.api } : {}),
        name: part.name,
        instructions: part.instructions({ question: question.question, text: question.text, about: { [question.watched]: true }, rule: question.rule }),
        meansYes: part.meansYes,
        meansNo: part.meansNo,
        state: { [part.keys[question.watched]]: question.text },
      },
      {
        scope: d.trace.scope,
        sessionId: session,
        ...(telemetry !== undefined ? { telemetry } : {}),
        told: (event) => {
          if (event.kind === "wait") return tell({ kind: "connection_wait", connection: event.connection, for: event.for, ...(event.ms !== undefined ? { ms: event.ms } : {}) });
          if (event.failure === "redirected" || !event.retried) return;
          const { kind: _kind, connection: _connection, model: _model, failure, said, usage: _usage, ...facts } = event;
          tell({ kind: "call_failed", call: 1, failure: failure as Extract<TraceEvent, { kind: "call_failed" }>["failure"], words: said ?? "", at: "before", ...facts });
        },
        spent: (usage, model) => asker?.spentAside(usage, { of: "classify", model }),
      },
      d.signal?.(),
    );
    const usage: Usage = result.usage ?? emptyUsage();
    d.budget.end(usage, begun);
    d.budget.callEnded(begun);
    const model = result.status === "answered" ? result.model : named.model;
    const ended = (error?: string): void => tell({ kind: "call_ended", call: 1, model, text: "", toolCalls: [], stop: error === undefined ? "stop" : "error", usage, ms: d.env.clock.now() - from, ...(error !== undefined ? { error } : {}) });
    if (result.status === "answered") {
      const bar = question.bar ?? named.bar;
      const fired = result.probability >= bar;
      ended();
      tell({ kind: "rule_classified", rule: question.rule, path: question.path, probability: result.probability, bar, fired });
      tell({ kind: "agent_ended", status: "done", usage });
      return fired;
    }
    ended(result.failure.code);
    // A stop ends the question with the run: nothing more of it is asked.
    if (result.failure.code === "stopped") {
      tell({ kind: "agent_ended", status: "stopped", usage });
      return false;
    }
    tell({ kind: "agent_ended", status: "failed", usage });
    this.#unclassified(question, result.failure, named.connection);
    return undefined;
  }

  /** The classifier could not answer a question, which goes to the judging model: the trace says so as the asking agent's, each time; the log once in the run for each cause and connection. */
  #unclassified(question: Question, failure: ClassifyFailure, connection: string): void {
    const d = this.#d;
    d.trace.event(question.agent, undefined, { kind: "rule_unclassified", rule: question.rule, path: question.path, failure });
    const cause = JSON.stringify([failure.code, connection]);
    if (this.#logged.has(cause)) return;
    this.#logged.add(cause);
    d.env.log.warn("A rule's question was put to the judging model: the classifier named for rules' questions could not answer it.", { rule: question.rule, path: question.path, code: failure.code, connection });
  }

  /** One call to the judging model about the question: whether its answer gives the part's `yes:`. */
  async #judge(question: Question): Promise<boolean> {
    const d = this.#d;
    const part = await (this.#part ??= d.guidance.part(JUDGE_PART).then(template));
    const yes = part?.header["yes"];
    if (part === undefined || typeof yes !== "string" || yes.trim() === "") {
      this.#cannot(question, part === undefined ? "the judging model's part, .prompts/judge.md, is missing or switched off" : "the judging model's part names no yes: answer");
      return false;
    }
    const text = joined([part.render({ question: question.question, text: question.text, about: { [question.watched]: true }, rule: question.rule }).text]);
    const named = question.judge ?? d.settings.judge;
    const connection = named !== undefined ? await judgeConnection({ connections: d.connections, scope: d.trace.scope, log: d.env.log }, named) : await d.author(question.agent);
    let model: AgentModel;
    try {
      model = await d.models.agentModel(connection.choice);
    } catch (error) {
      this.#cannot(question, `the connection ${connection.label} gives no model: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    // A session of its own, for this one call, let go when it ends.
    const session = d.ids();
    // A judge of a job's agent is that job's: what it spends counts as the job's, against the jobs' day too.
    const agent: AgentRef = { id: d.ids(), definition: question.agent.definition, parent: question.agent.id, ...(question.agent.job !== undefined ? { job: question.agent.job } : {}) };
    const keep = d.keep?.(agent);
    const loop = await d.loop(agent);
    const runner = new AgentRunner({
      agent,
      trace: d.trace,
      model: model.model,
      streamFn: model.streamFn,
      ...(model.next !== undefined ? { next: model.next } : {}),
      connection: connection.label,
      session,
      thinkingLevel: model.thinkingLevel,
      terms: callTerms(d.settings),
      texts: { continueAfterRule: () => "" },
      turn: d.budget,
      ...(keep !== undefined ? { keep } : {}),
      loop,
      // Its start record says it is a judge, of which rule, about whose message.
      judges: { rule: question.rule, agent: question.agent.id },
      operation: "judge",
    });
    const work = runner.start({ messages: [userMessage(text, d.env.clock.now())] });
    const untrack = d.track({ runner, work });
    const outcome = await work.done.finally(() => {
      untrack();
      d.models.ended?.(d.trace.scope.user, session);
    });
    return outcome.status === "done" && saysYes(outcome.text, yes);
  }

  /** A question that cannot be put: the run's trace says so as the asking agent's (the Turn page reads it) and the log, each time; it is not answered "no". */
  #cannot(question: Question, detail: string): void {
    const d = this.#d;
    d.trace.event(question.agent, undefined, { kind: "rule_failed", rule: question.rule, path: question.path, why: "judge", detail });
    d.env.log.warn("A rule's question cannot be put.", { rule: question.rule, path: question.path, detail });
  }
}
