// A classifier that answers from a script, standing where a user's classifier does (4.94): a provider on pi-ai of the
// rig's own with a classifier (`createProvider({ classifiers })`), listed in a pi-ai `Models`, so that every question
// reaches it through pi-ai's `Models.classify`, as a question reaches a user's connection. Each question takes the
// script's next answer: how likely yes is, with what it spent, or a failure by its code. Every question is kept as it
// came (what it was handed, its options' session), for tests to assert on. Its usage is priced by pi-ai's
// `calculateCost` where the classifier is given a price and marked unpriced where it is not.
//
// Built on Pi: pi-ai's `createProvider`, `createModels` and `calculateCost`. The script is the rig's own: pi-ai's
// faux provider has no classifier.

import type { ClassifierApi, ClassifierContext, ClassifierModel, ClassifierResult, Provider, Usage as PiUsage } from "@earendil-works/pi-ai";
import { calculateCost, createModels, createProvider } from "@earendil-works/pi-ai/models";
import type { ClassifyFailure } from "../../contract";
import { usageOf } from "../../loop/budget";
import type { Classified, ClassifiedWhole, ClassifyAsk, ClassifyCall, ClassifyWholeAsk } from "../../model/classify";
import type { ModelSource } from "../../model/source";

/** One scripted answer: how likely yes is, with the tokens it read; or a failure, by its code (the question then goes to the judging model), with what it spent where it spent anything. */
export type ClassifierAnswer = { probability: number; input?: number } | { failure: ClassifyFailure; input?: number };

/** A question the classifier received: what it was handed, and its session. */
export interface ClassifiedRequest {
  context: ClassifierContext;
  sessionId?: string;
}

export interface ScriptedClassifierOptions {
  id?: string;
  /** The id of the pi-ai provider it answers as: `rig-classifier` when not given. */
  provider?: string;
  /** Its price, in US dollars per million tokens: each answer's usage is priced by pi-ai's `calculateCost`. None: its answers are unpriced. */
  cost?: ClassifierModel<ClassifierApi>["cost"];
  /** Why every question cannot be put to it, as the layer would find before any call (`ModelSource.classifierCannot`); none: each can. */
  cannot?: ClassifyFailure;
}

export interface ScriptedClassifier {
  readonly model: ClassifierModel<ClassifierApi>;
  /** Every question received, in order. */
  readonly requests: readonly ClassifiedRequest[];
  /** How many of the script's answers are still to be given. */
  readonly left: number;
  add(...answers: ClassifierAnswer[]): void;
  /** `ModelSource.classify`, `classifyWhole` and `classifierCannot`, as the model layer gives them: each question made through a pi-ai `Models` holding the classifier's provider. */
  readonly source: Required<Pick<ModelSource, "classify" | "classifyWhole" | "classifierCannot">>;
}

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function scriptedClassifier(answers: readonly ClassifierAnswer[], options: ScriptedClassifierOptions = {}): ScriptedClassifier {
  const script = [...answers];
  const requests: ClassifiedRequest[] = [];
  const price = options.cost;
  const model: ClassifierModel<ClassifierApi> = { type: "classifier", id: options.id ?? "scripted-classifier", name: "Scripted classifier", api: "scripted-classifier", provider: options.provider ?? "rig-classifier", baseUrl: "", input: ["text"], cost: price ?? NO_COST, contextWindow: 0 };
  /** The failure each answer that failed was scripted with, by the answer pi-ai handed back. */
  const failures = new WeakMap<ClassifierResult, ClassifyFailure>();
  const classify = async (asked: ClassifierModel<ClassifierApi>, context: ClassifierContext, given?: { sessionId?: string }): Promise<ClassifierResult> => {
    requests.push({ context, ...(given?.sessionId !== undefined ? { sessionId: given.sessionId } : {}) });
    const next = script.shift();
    if (next === undefined) throw new Error("The scripted classifier has no answer left for this question.");
    const input = next.input ?? 0;
    const usage: PiUsage = { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    if (price === undefined) usage.cost.unpriced = 1;
    else calculateCost(asked, usage);
    const [name] = Object.keys(context.questions);
    const base = { api: asked.api, provider: asked.provider, model: asked.id, usage, timestamp: 0 };
    if ("failure" in next) {
      const result: ClassifierResult = { ...base, answers: {}, stopReason: "error" };
      failures.set(result, next.failure);
      return result;
    }
    return { ...base, answers: { [name ?? ""]: { type: "bool", probability: next.probability } }, stopReason: "stop" };
  };
  const provider: Provider = createProvider({ id: model.provider, name: "Rig classifier", auth: { apiKey: { name: "Rig", resolve: async () => ({ auth: {} }) } }, models: [model], classifiers: { "scripted-classifier": { classify } } });
  const listed = createModels();
  listed.setProvider(provider);
  const classifyWhole = async (ask: ClassifyWholeAsk, call: ClassifyCall, signal?: AbortSignal): Promise<ClassifiedWhole> => {
    if (options.cannot !== undefined) return { status: "failed", failure: options.cannot, tries: 0 };
    const result = await listed.classify(model, ask.context, { ...(signal !== undefined ? { signal } : {}), ...(call.sessionId !== undefined ? { sessionId: call.sessionId } : {}) });
    if (result.usage !== undefined) call.spent?.(result.usage, `${model.provider}/${model.id}`);
    const usage = { ...usageOf(result.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, price !== undefined), calls: 1 };
    // A failure the script did not give is a failed call, as a provider's is, but where the run's signal stopped it.
    const unscripted = (): ClassifyFailure => (result.stopReason === "aborted" || signal?.aborted === true ? { code: "stopped" } : { code: "failed", connection: ask.connection, model: model.id, kind: "other", ...(result.errorMessage !== undefined ? { said: result.errorMessage } : {}), tries: 1 });
    const failure = failures.get(result) ?? (result.stopReason !== "stop" ? unscripted() : undefined);
    if (failure !== undefined) return { status: "failed", failure, usage, tries: 1 };
    return { status: "answered", connection: ask.connection, model: model.id, result, usage, tries: 1 };
  };
  return {
    model,
    requests,
    get left() {
      return script.length;
    },
    add: (...more) => void script.push(...more),
    source: {
      async classify(ask: ClassifyAsk, call: ClassifyCall, signal?: AbortSignal): Promise<Classified> {
        const context: ClassifierContext = { state: ask.state, questions: { [ask.name]: { type: "bool", instructions: ask.instructions, criteria: { true: ask.meansYes, false: ask.meansNo } } } };
        const whole = await classifyWhole({ connection: ask.connection, model: ask.model, context }, call, signal);
        if (whole.status === "failed") return whole;
        const { usage } = whole;
        const answer = whole.result.answers[ask.name];
        if (answer?.type !== "bool") return { status: "failed", failure: { code: "no_answer", connection: ask.connection, model: model.id, tries: 1 }, usage, tries: 1 };
        if (!(answer.probability >= 0 && answer.probability <= 1)) return { status: "failed", failure: { code: "no_answer", connection: ask.connection, model: model.id, tries: 1, probability: answer.probability }, usage, tries: 1 };
        return { status: "answered", connection: ask.connection, model: model.id, probability: answer.probability, usage, tries: 1 };
      },
      classifyWhole,
      classifierCannot: async () => options.cannot,
    },
  };
}
