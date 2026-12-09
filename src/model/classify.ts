// A rule's yes-or-no question put to a classifier model on a connection of the user's (4.94): the harness names the
// connection and the model (`rules.classifier.*`), and this asks it, by pi-ai's own call, how likely yes is.
//
// On Pi: the call is pi-ai's `Models.classify`, with the classifier model on the connection's provider (provider.ts), so
// pi-ai resolves the connection's key and headers through its auth as it does for a chat call. The connection's
// provider hands the request to pi-ai's own provider of the connection's kind, whose classifier module (OpenAI's
// Decisions, System One, Pi's own decision protocol) builds and sends it. Which providers classify, their classifier
// models and their APIs are read from pi-ai's catalogue (`getModelsOfType("classifier", kind)`), never from a list of
// the harness's. A model newer than the catalogue is asked where `rules.classifier.api` names one of the APIs its
// provider's classifier models speak; its price is then the provider's bill where it gives one, else none. The
// question goes as pi-ai's own `bool` question: the instructions, and what yes and no mean, as the caller gives them.
//
// The tries are pi-ai's, as a picture's are (draw.ts): its engine for a whole call (`retryAssistantCall`, by this
// repository's patch of pi-ai) makes each try a whole classification, under the user's `calls.*` terms and the
// connection's own, the wait on the layer's clock. pi-ai's tries inside a request (`maxRetries`, 2 in its JSON
// requests) are set to none, so that every try is one the user's terms decide and the caller hears. A failed try is
// judged by `failureOf` on what the layer's fetch saw (draw.ts `seeingFetch`), never by pi-ai's words. A response that
// came whole and answered nothing (a refusal among them) is no failure of the connection: it is not tried again, and
// what it was billed is counted with the rest.
//
// What stays the layer's own, each with its case:
// - The words: pi-ai answers every failure as a sentence of its own (`errorMessage`). None of it is read or passed on;
//   a failure is a code with its data (`ClassifyFailure`), the provider's own words quoted where its failed response
//   gave any.
// - Whether the text judged fits the classifier's window: pi-ai sends it and the provider refuses it. It is counted
//   first, by the one count at the connection's ratio, so that a question too long for the classifier goes to the
//   judging model without a call spent.
//
// Each try holds the connection's throttle, as every call does, and goes out through the layer's fetch, which follows
// no redirect, so the connection's key goes nowhere but where it was given for.

import type { ClassifierApi, ClassifierContext, ClassifierModel, ClassifierOptions, ClassifierResult, JsonObject, Usage as PiUsage } from "@earendil-works/pi-ai";
import { retryAssistantCall } from "@earendil-works/pi-ai/utils/retry";
import { addUsage as addPiUsage } from "@earendil-works/pi-durable";
import type { ClassifyFailure, Scope, Usage, UserScope } from "../contract";
import type { PromptPart } from "../files/api";
import type { ModelSettings } from "../harness/settings";
import { addUsage, emptyUsage, usageOf } from "../loop/budget";
import type { Connection } from "./book";
import { providerIdOf } from "./book";
import { type CallDeps, sleepOn, throttleOf } from "./call";
import { type DrawEvent, type Seen, seeingFetch } from "./draw";
import { type CallFailure, failureOf, retried, retriesOf, retryTermsOf, retryWait } from "./failure";
import { kindOf, type ProviderKind } from "./kinds";
import { charsTokens } from "./tokens";
import { unmadeIn } from "./unmade";
import { failureWords, redact } from "./words";

/** The key a classifier call's record rides pi-ai's options under, as a picture call's does (`PICTURE_CALL`). */
export const CLASSIFY_CALL = "rphClassifyCall";

/** What a classifier call tells its caller as it goes: a wait for the connection's throttle, and each failed try (as a picture call's, draw.ts). */
export type ClassifyEvent = DrawEvent;

/**
 * The classifier's part as a question is put by it (`.prompts/classifier.md`): the name the question is sent under, what
 * yes and no mean, the key the text judged is handed under for each of an agent's texts, and its body, the
 * instructions, filled in with a question's fields.
 */
export interface ClassifierPart {
  name: string;
  meansYes: string;
  meansNo: string;
  keys: { reply: string; text: string; thinking: string };
  instructions(fields: Record<string, unknown>): string;
}

/** The classifier's part as a question is put by it; none where the file is missing, switched off, not a template, or its header lacks one of its fields. */
export function classifierPartOf(part: PromptPart | undefined): ClassifierPart | undefined {
  if (part?.format !== "template") return undefined;
  const h = part.header;
  const text = (key: string): string | undefined => (typeof h[key] === "string" && h[key].trim() !== "" ? h[key] : undefined);
  const [name, meansYes, meansNo, reply, said, thinking] = [text("name"), text("means_yes"), text("means_no"), text("reply"), text("text"), text("thinking")];
  if (name === undefined || meansYes === undefined || meansNo === undefined || reply === undefined || said === undefined || thinking === undefined) return undefined;
  return { name, meansYes, meansNo, keys: { reply, text: said, thinking }, instructions: (fields) => part.render(fields as never).text.trim() };
}

/** A question to classify on a connection of the user's: where, and what the classifier is handed. */
export interface ClassifyAsk {
  /** The connection, by its id or its name. */
  connection: string;
  /** The classifier model on it. */
  model: string;
  /** The API a model newer than pi's catalogue is spoken to on, among those its provider's classifier models speak. */
  api?: string;
  /** The name the question is sent under. */
  name: string;
  instructions: string;
  meansYes: string;
  meansNo: string;
  /** What is judged, as the classifier is handed it. */
  state: JsonObject;
}

/** How a question is classified: the scope whose settings it is made under, its session, the span it is made in, who hears of its waits and tries, and who is handed what its tries spent in pi-ai's own report, with the model it was asked of (`provider/modelId`), for Pi's ledger. */
export interface ClassifyCall {
  scope: Scope | UserScope;
  sessionId?: string;
  telemetry?: ClassifierOptions["telemetry"];
  told?(event: ClassifyEvent): void;
  spent?(usage: PiUsage, model: string): void;
  /** Made once and never again, as a connection's test is. */
  once?: true;
}

/**
 * A question classified (`answered`: how likely yes is, from 0 to 1, on the connection and model that answered, with
 * what its tries spent); or why it was not (`failed`), with what its tries spent where any were made.
 */
export type Classified =
  | { status: "answered"; connection: string; model: string; probability: number; usage: Usage; tries: number }
  | { status: "failed"; failure: ClassifyFailure; usage?: Usage; tries: number };

/** Questions put to a classifier whole, as pi-ai takes them (a script's in code mode): on the connection and model named, every question of every type, pictures and all. */
export interface ClassifyWholeAsk {
  connection: string;
  model: string;
  api?: string;
  context: ClassifierContext;
}

/** Questions classified whole: pi-ai's result, on the connection and model that answered, with what its tries spent; or why not, as for one question (`Classified`). */
export type ClassifiedWhole =
  | { status: "answered"; connection: string; model: string; result: ClassifierResult; usage: Usage; tries: number }
  | { status: "failed"; failure: ClassifyFailure; usage?: Usage; tries: number };

/** A classifier call's record, riding the request's options to the connection's provider: what it is made under, who hears of it, and what it came to. */
interface ClassifierCall {
  settings: ModelSettings;
  told(event: ClassifyEvent): void;
  spent: Usage;
  piSpent?: PiUsage;
  failure?: ClassifyFailure;
  tries: number;
  once?: true;
}

/** What the connection's provider gives pi-ai for a classification: `classify`, where its kind's provider in pi-ai classifies. */
export type ClassifiesOn = (model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options?: ClassifierOptions) => Promise<ClassifierResult>;

/** The classifier APIs the classifier models of a kind's provider in pi-ai speak, read from its catalogue. */
export function classifierApis(deps: Pick<CallDeps, "pi">, kind: ProviderKind): string[] {
  return [...new Set(deps.pi.getModelsOfType("classifier", kind.id).map((m) => m.api))];
}

/** Whether a kind classifies in pi-ai: its provider has a classifier, and its catalogue lists classifier models. */
export function kindClassifies(deps: Pick<CallDeps, "pi">, kind: ProviderKind): boolean {
  return deps.pi.getProvider(kind.id)?.classify !== undefined && deps.pi.getModelsOfType("classifier", kind.id).length > 0;
}

/** A record for a classifier call that came with none (a caller that is not the layer's): made at the levels every chat shares, telling nobody. */
async function recordOf(deps: CallDeps, options: ClassifierOptions | undefined): Promise<ClassifierCall> {
  const carried = (options as Record<string, unknown> | undefined)?.[CLASSIFY_CALL] as ClassifierCall | undefined;
  return carried ?? { settings: await deps.settings({ user: deps.user }), told: () => {}, spent: emptyUsage(), tries: 0 };
}

/** The characters a question puts before a classifier: its instructions, what yes and no mean, and what is judged. */
function charsOf(context: ClassifierContext): number {
  return JSON.stringify(context.state).length + Object.values(context.questions).reduce((n, q) => n + q.instructions.length + JSON.stringify(q.criteria).length, 0);
}

/**
 * The connection's `classify` (provider.ts), for a kind whose provider in pi-ai classifies: the connection's throttle
 * held, each try made on pi-ai's own provider of the kind at the connection's address with the key pi-ai's `Models`
 * resolved, and made again as a failed call is. It never rejects, as pi-ai's never does: what it came to is on the
 * call's record.
 */
export function classifiesOn(deps: CallDeps, connection: Connection, kind: ProviderKind, given: ReadonlySet<string>): ClassifiesOn {
  return async (model, context, options) => {
    const record = await recordOf(deps, options);
    const answer = await tried(model, context, options, record);
    return record.piSpent !== undefined ? { ...answer, usage: record.piSpent } : answer;
  };

  /** The call's tries, to the answer its last ended with. */
  async function tried(model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options: ClassifierOptions | undefined, record: ClassifierCall): Promise<ClassifierResult> {
    const { settings } = record;
    const fail = (failure: ClassifyFailure, stopReason: "error" | "aborted" = "error"): ClassifierResult => {
      record.failure = failure;
      // An answer of nothing, in pi-ai's shape and with no words: the record holds why.
      return { api: model.api, provider: model.provider, model: model.id, answers: {}, stopReason, timestamp: deps.now() };
    };
    const signal = options?.signal;
    const { unmade, env } = unmadeIn(options?.env);
    if (unmade !== undefined) return fail({ code: unmade.code, connection: connection.name });
    const own = deps.pi.getProvider(kind.id);
    const classify = own?.classify;
    if (own === undefined || classify === undefined) return fail({ code: "classifies_none", connection: connection.name, provider: kind.id });
    // An address its own auth gave stands over the connection's, as for a chat call; any other a model names is left aside (`addressOf`).
    const baseUrl = given.has(model.baseUrl) ? model.baseUrl : (addressOf(deps, connection, kind, model.id, model.api) ?? "");
    const sent: ClassifierModel<ClassifierApi> = { ...model, provider: kind.id, baseUrl };
    const { [CLASSIFY_CALL]: _record, ...rest } = (options ?? {}) as ClassifierOptions & Record<string, unknown>;
    // A model with a price: a call on it with no bill of its provider's is reckoned, not unpriced.
    const isPriced = Object.values(model.cost).some((price) => typeof price === "number" && price > 0);
    const estimate = charsTokens(charsOf(context), deps.ratioOf(connection.name) ?? settings.charsPerToken);
    const forever = new AbortController().signal;
    const taken = await deps.throttles.take(connection.id, throttleOf(settings, connection), estimate, signal ?? forever, (wait) => {
      const from = deps.now();
      record.told({ kind: "wait", connection: connection.name, for: wait });
      return () => record.told({ kind: "wait", connection: connection.name, for: wait, ms: deps.now() - from });
    });
    if (taken === undefined) return fail({ code: "stopped" }, "aborted");
    if ("tooBig" in taken) return fail({ code: "too_big", connection: connection.name, max: taken.tooBig.max, value: taken.tooBig.value });
    const terms = retryTermsOf(settings);
    const secrets = await deps.book.secretValues().catch(() => [] as string[]);
    let spentTokens: number | undefined;
    /** What ended the call, where a try did: an answer, a stop, a response that answered nothing. */
    let ended: ClassifierResult | undefined;
    /** The last try, where it failed: what its fetch saw, judged (none for a redirect refused, never tried again), and whether it was told. */
    let failed: { failure?: CallFailure; said?: string; used?: Usage; told: boolean } | undefined;
    const one = async (): Promise<ClassifierResult> => {
      ended = undefined;
      failed = undefined;
      const seen: Seen = {};
      deps.unsteer();
      const answer = await classify.call(own, sent, context, { ...rest, ...(env !== undefined ? { env } : {}), ...(signal !== undefined ? { signal } : {}), fetch: seeingFetch(deps.fetch, seen, deps.now), maxRetries: 0 });
      record.tries += 1;
      const used = answer.usage === undefined ? undefined : { ...usageOf(answer.usage, isPriced), calls: 1 };
      // A try whose answer reported no spend counts its call and no tokens, and on a priced model nothing spent, as a chat call broken before its answer does.
      const spent = used ?? { ...emptyUsage(), calls: 1, ...(isPriced ? { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } : {}) };
      if (answer.usage !== undefined) {
        // In pi's own form, for Pi's ledger, summed by Pi's own sum: a try on a model no price is known for, and no bill, is marked unpriced.
        const report = { ...answer.usage, cost: { ...answer.usage.cost, ...(!isPriced && answer.usage.cost.totalFromProvider !== true ? { unpriced: 1 } : {}) } };
        if (record.piSpent === undefined) record.piSpent = report;
        else addPiUsage(record.piSpent, report);
        spentTokens = (spentTokens ?? 0) + answer.usage.totalTokens;
      }
      addUsage(record.spent, spent);
      if (answer.stopReason === "stop") {
        ended = answer;
        return ended;
      }
      if (signal?.aborted === true) {
        ended = fail({ code: "stopped" }, "aborted");
        return ended;
      }
      // A response that came whole and answered nothing (a refusal, or answers its module could not read): billed, and no failure of the connection.
      if (seen.status !== undefined && seen.status >= 200 && seen.status < 300) {
        ended = fail({ code: "no_answer", connection: connection.name, model: model.id, tries: record.tries });
        return { ...ended, stopReason: "stop" };
      }
      if (seen.redirected === true) failed = { ...(used !== undefined ? { used } : {}), told: false };
      else {
        const said = seen.body === undefined ? undefined : redact(failureWords(`${seen.status ?? ""}: ${seen.body}`), secrets, settings);
        const failure = failureOf(said ?? "", { ...(seen.status !== undefined ? { status: seen.status } : {}), ...(seen.unreached === true ? { unreached: true } : {}), ...(seen.asked !== undefined ? { asked: seen.asked } : {}) }, terms);
        failed = { failure, ...(said !== undefined ? { said } : {}), ...(used !== undefined ? { used } : {}), told: false };
      }
      return { ...answer, stopReason: "error" };
    };
    /** Tells the last failed try: made again after `wait`, or not. */
    const tell = (last: NonNullable<typeof failed>, retries: number, wait?: number): void => {
      last.told = true;
      const { failure, said, used } = last;
      const usage = used !== undefined ? { usage: used } : {};
      if (failure === undefined) return record.told({ kind: "try_failed", connection: connection.name, model: model.id, failure: "redirected", tries: record.tries, retries: 0, retried: false, ...usage });
      record.told({ kind: "try_failed", connection: connection.name, model: model.id, failure: failure.kind, tries: record.tries, retries, retried: wait !== undefined, ...(failure.status !== undefined ? { status: failure.status } : {}), ...(said !== undefined ? { said } : {}), ...(wait !== undefined ? { wait } : {}), ...(failure.asked !== undefined ? { asked: failure.asked } : {}), ...usage });
    };
    try {
      // pi-ai's engine of tries for a whole call, its decision the user's: a failure is made again where its kind is switched on and a try is left, after the wait the settings give, on the layer's clock.
      const answer = await retryAssistantCall(one, { enabled: true, maxRetries: record.once === true ? 0 : Math.max(terms.refusals, connection.retries ?? terms.retries), baseDelayMs: terms.wait }, signal, {
        decide: (_answer, attempt) => {
          const last = failed;
          if (last?.failure === undefined) return undefined;
          const tried = attempt - 1;
          const retries = retriesOf(terms, last.failure, connection.retries);
          const wait = retried(terms, last.failure, tried, retries) ? retryWait(terms, tried, last.failure.asked) : undefined;
          tell(last, retries, wait);
          return wait;
        },
        sleep: sleepOn(deps),
      });
      if (ended !== undefined) return ended;
      if (answer.stopReason === "aborted" || failed === undefined) return fail({ code: "stopped" }, "aborted");
      if (!failed.told) tell(failed, failed.failure === undefined ? 0 : retriesOf(terms, failed.failure, connection.retries));
      const { failure, said } = failed;
      if (failure === undefined) return fail({ code: "redirected", connection: connection.name });
      return fail({ code: "failed", connection: connection.name, model: model.id, kind: failure.kind, tries: record.tries, ...(failure.status !== undefined ? { status: failure.status } : {}), ...(said !== undefined ? { said } : {}) });
    } finally {
      taken.hold.settle(spentTokens);
    }
  }
}

/** The connection named for the classifier, by its id or its name, and its kind; or why it classifies nothing. */
async function classifierConnection(deps: CallDeps, named: string): Promise<{ connection: Connection; kind: ProviderKind } | ClassifyFailure> {
  const connections = await deps.book.connections();
  const connection = connections.find((c) => c.id === named) ?? connections.find((c) => c.name === named);
  if (connection === undefined) return { code: "connection_gone", connection: named };
  const kind = kindOf(connection.provider);
  if (kind === undefined || !kindClassifies(deps, kind)) return { code: "classifies_none", connection: connection.name, provider: connection.provider };
  return { connection, kind };
}

/** Where a provider's catalogue classifiers of an API are sent, or else its own address; none where neither is known. */
function catalogueAddress(deps: Pick<CallDeps, "pi">, kind: ProviderKind, api: string): string | undefined {
  const listed = deps.pi.getModelsOfType("classifier", kind.id).find((m) => m.api === api && m.baseUrl !== "")?.baseUrl;
  const own = deps.pi.getProvider(kind.id)?.baseUrl;
  return listed ?? (own !== undefined && own !== "" ? own : undefined);
}

/**
 * Where a question to a classifier model goes: the connection's address, for a kind that takes one; else the catalogue's
 * for the model; else where its provider's catalogue classifiers of the model's API go, or its provider's own address.
 * None where none of them is known.
 */
function addressOf(deps: Pick<CallDeps, "pi">, connection: Connection, kind: ProviderKind, id: string, api: string): string | undefined {
  const set = kind.takesAddress ? connection.baseUrl : undefined;
  if (set !== undefined && set !== "") return set;
  const own = deps.pi.getModelOfType("classifier", kind.id, id)?.baseUrl;
  return own !== undefined && own !== "" ? own : catalogueAddress(deps, kind, api);
}

/**
 * The classifier model a connection answers with: pi's catalogue's, or, for one it does not list, one made on the API
 * `rules.classifier.api` names among those its provider's classifier models speak. Where no address can be known for
 * it (`addressOf`), whichever it is, it is not asked at all.
 */
function classifierModel(deps: CallDeps, connection: Connection, kind: ProviderKind, id: string, api: string | undefined): ClassifierModel<ClassifierApi> | ClassifyFailure {
  const apis = classifierApis(deps, kind);
  const unknown: ClassifyFailure = { code: "unknown_model", connection: connection.name, model: id, apis, ...(api !== undefined ? { api } : {}) };
  const listed = deps.pi.getModelOfType("classifier", providerIdOf(connection.id), id);
  if (listed !== undefined) return addressOf(deps, connection, kind, id, listed.api) === undefined ? unknown : listed;
  if (api === undefined || !apis.includes(api)) return unknown;
  const address = addressOf(deps, connection, kind, id, api);
  if (address === undefined) return unknown;
  // Nothing is known of it but its id and the way it is spoken to: no price (its provider's bill stands where it gives one), no window, and text alone.
  return { type: "classifier", id, name: id, api, provider: providerIdOf(connection.id), baseUrl: address, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 0 };
}

/** Why a question cannot be put to the classifier a scope names, before any call: its connection and its model looked up as `classify` looks them up. None where it can be. */
export async function classifierCannot(deps: CallDeps, ask: Pick<ClassifyAsk, "connection" | "model" | "api">): Promise<ClassifyFailure | undefined> {
  const found = await classifierConnection(deps, ask.connection);
  if ("code" in found) return found;
  const model = classifierModel(deps, found.connection, found.kind, ask.model, ask.api);
  return "code" in model ? model : undefined;
}

/** A question classified on the connection and model the ask names (`ModelSource.classify`): see the head of this file. */
export async function classify(deps: CallDeps, ask: ClassifyAsk, call: ClassifyCall, signal?: AbortSignal): Promise<Classified> {
  const context: ClassifierContext = { state: ask.state, questions: { [ask.name]: { type: "bool", instructions: ask.instructions, criteria: { true: ask.meansYes, false: ask.meansNo } } } };
  const whole = await classifyWhole(deps, { connection: ask.connection, model: ask.model, ...(ask.api !== undefined ? { api: ask.api } : {}), context }, call, signal);
  if (whole.status === "failed") return whole;
  const { connection, model, usage, tries } = whole;
  const answered = whole.result.answers[ask.name];
  if (answered?.type !== "bool") return { status: "failed", failure: { code: "no_answer", connection, model, tries }, usage, tries };
  // How likely yes is, past 0 to 1, is no answer: some APIs check only that it is a number.
  if (!(answered.probability >= 0 && answered.probability <= 1)) return { status: "failed", failure: { code: "no_answer", connection, model, tries, probability: answered.probability }, usage, tries };
  return { status: "answered", connection, model, probability: answered.probability, usage, tries };
}

/** Questions classified whole on the connection and model the ask names (`ModelSource.classifyWhole`), as one question is (`classify`): see the head of this file. */
export async function classifyWhole(deps: CallDeps, ask: ClassifyWholeAsk, call: ClassifyCall, signal?: AbortSignal): Promise<ClassifiedWhole> {
  const settings = await deps.settings(call.scope);
  const found = await classifierConnection(deps, ask.connection);
  if ("code" in found) return { status: "failed", failure: found, tries: 0 };
  const { connection } = found;
  const model = classifierModel(deps, connection, found.kind, ask.model, ask.api);
  if ("code" in model) return { status: "failed", failure: model, tries: 0 };
  const { context } = ask;
  // Past the classifier's window by the one count, it is not sent: the provider would refuse it.
  const tokens = charsTokens(charsOf(context), deps.ratioOf(connection.name) ?? settings.charsPerToken);
  if (model.contextWindow > 0 && tokens > model.contextWindow) return { status: "failed", failure: { code: "too_long", connection: connection.name, model: model.id, window: model.contextWindow, tokens }, tries: 0 };
  const record: ClassifierCall = { settings, told: call.told ?? (() => {}), spent: emptyUsage(), tries: 0, ...(call.once === true ? { once: true as const } : {}) };
  const answer = await deps.pi.classify(model, context, {
    ...(signal !== undefined ? { signal } : {}),
    ...(call.sessionId !== undefined ? { sessionId: call.sessionId } : {}),
    ...(call.telemetry !== undefined ? { telemetry: call.telemetry } : {}),
    [CLASSIFY_CALL]: record,
  } as ClassifierOptions);
  // Under the model it was asked of, as pi's ledger keys a conversation's requests: what was billed is kept whether or not an answer came.
  if (record.piSpent !== undefined) call.spent?.(record.piSpent, `${providerIdOf(connection.id)}/${model.id}`);
  const usage = record.tries > 0 ? { usage: record.spent } : {};
  if (record.failure !== undefined) return { status: "failed", failure: record.failure, ...usage, tries: record.tries };
  // pi-ai answered before the connection's provider was reached (it holds no provider for the connection): nothing was sent.
  if (answer.stopReason !== "stop") return { status: "failed", failure: signal?.aborted === true ? { code: "stopped" } : { code: "connection_gone", connection: connection.name }, ...usage, tries: record.tries };
  return { status: "answered", connection: connection.name, model: model.id, result: answer, usage: record.spent, tries: record.tries };
}
