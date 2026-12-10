// What a runner asks for to run an agent: the model its loop is given, the level it thinks at,
// the stream function the agent calls its model through, and the model's limits. The model layer
// gives one for a connection's model (index.ts); the scripted-model rig gives one for a script
// (testing/rig), in the same shape, so a runner takes either.

import type { Api, AssistantMessageEventStream, Message, Model, Models, ModelThinkingLevel, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import type { CacheLifetime, CacheMark, ClassifyFailure, ModelLimits, RunScope, ToolsAs, TraceEvent, UsageCost } from "../contract";
import type { Classified, ClassifiedWhole, ClassifyAsk, ClassifyCall, ClassifyWholeAsk } from "./classify";
import type { FailureFacts } from "./failure";

/**
 * How hard an agent's model reasons: `inherit` and `auto` leave it to the connection's own effort
 * (where it sets none, the provider's default); `off` turns reasoning off; the rest ask for that
 * level, or the nearest the model has.
 */
export type ModelEffort = "inherit" | "auto" | ModelThinkingLevel;

/**
 * How long a provider is asked to keep a prompt, as the user's settings say it (series 1.2's plan,
 * its section 5.1): one lifetime of everything (`short`, `long`), none, or `auto`: the long one of
 * what turns share while the chat is in play, the short one of the rest and of everything otherwise.
 */
export type CacheSetting = "none" | "short" | "long" | "auto";

/** What an agent runs on, among one user's connections: a connection (null: his default), a model on it (null: the connection's own), how hard it reasons (absent: `inherit`), how its tools are offered (absent: `auto`), and how long its prompts are kept where its definition has a setting of its own for that (absent: its connection's, else `calls.cacheRetention`). */
export interface AgentChoice {
  connectionId: string | null;
  model: string | null;
  effort?: ModelEffort;
  toolsAs?: ToolsAs;
  cacheRetention?: CacheSetting;
  /** Per-definition deferred override (`config.yml` `deferred`), resolved for this run (`4.111`). */
  deferred?: "on" | "off";
}

/**
 * An agent's choice as the harness asks for it: the user it acts for, whose connections the choice is
 * among. A connection's id, and which connection is the default, are one user's alone (READINGS R-52).
 * `scope` is the scope of the run the agent is in: its calls read the model layer's settings at its
 * chat's levels. Absent, the agent has no chat in view, and its calls read the levels every chat shares.
 */
export interface UserChoice extends AgentChoice {
  user: string;
  scope?: RunScope;
}

/** The model an agent's next call goes on, and its level (`AgentModel.next`). */
export interface NextModel {
  model: Model<Api>;
  thinkingLevel: ModelThinkingLevel;
  asked?: ModelThinkingLevel;
  /** Whether the underlying Pi provider implements `fetchDeferred` (`4.111 (a)`). */
  canDefer?: boolean;
}

/** A model call as an agent's calls are made: on a model, with a request's messages and tools, its answer streamed as it comes (settled first where the call waits before it is made). */
export type StreamFn = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export interface AgentModel {
  /** The model of the agent's loop (`LoopOptions.model`): the model as the user's pi-ai models list it (`models`), under its connection's provider (`connection:<id>`), which a seat's conversation is configured to. */
  model: Model<Api>;
  /** The level of the agent's loop (`LoopOptions.thinkingLevel`). */
  thinkingLevel: ModelThinkingLevel;
  /** The level its choice set (its definition's, a setting's or its connection's), before it was fitted to the levels the model has (`thinkingLevel` is what it is sent); absent where the provider's own default stands. */
  asked?: ModelThinkingLevel;
  /** The agent's `streamFn`. */
  streamFn: StreamFn;
  /**
   * The model its next call goes on, as its connection stands now (`model` as the user's models list
   * it, and the level, as `thinkingLevel` and `asked` are): another where its connection was removed
   * (the default's stands in) or its model changed since it was made. Absent: always `model`.
   */
  next?(): Promise<NextModel>;
  limits: ModelLimits;
  /** How long its provider keeps a prompt it is asked to keep for the long lifetime, in milliseconds, where the layer knows it: what a chat is judged to be in play by (series 1.2's plan, its section 5.1). */
  cacheLong?: number;
  /** Whether the underlying Pi provider implements `fetchDeferred` (`4.111 (a)`). */
  canDefer?: boolean;
}

/**
 * What the layer tells the run an agent's call is made in, beside the call's answer (§13.2): a wait
 * for its connection's throttle, a stand-in connection, a thinking level its provider refused and the
 * level sent instead, or the limit a call cannot be made within (bigger than its connection's whole
 * minute), at which the work ends; and, as a call ends, failed or stopped, before its request ever went
 * out (`call_unmade`: stopped while it waited for its connection, no key, too big for the minute), that
 * it was no call: the run gives back the call it counted as it began. As each request goes out, what
 * it asked of its provider's cache (`cache`): the lifetime asked, the marks it placed, and how long
 * the provider keeps what it was asked to keep, in milliseconds, where the layer knows it
 * (`lifetime`), which the run judges a lapse of the cache by. And, between an agent's calls, a warm
 * read of its last request (`warm`: what it used and how long it took, or the words it failed with),
 * or, once a session, that none can be made because its request cannot be replayed (`warm_unmade`).
 */
export type LayerEvent =
  | Extract<TraceEvent, { kind: "connection_wait" | "connection_stand_in" | "effort_lowered" | "limit" }>
  | { kind: "call_unmade" }
  /** The call is priced: the price of the model it is sent to is known (`ModelLimits.cost`), so the cost pi-ai reckons of its answer is what it cost; `price` is that model's, in pi-ai's terms, which a cost the run reckons itself is reckoned on. */
  | { kind: "priced"; price: Model<Api>["cost"] }
  | { kind: "cache"; asked: CacheLifetime; marks: CacheMark[]; lifetime?: number }
  /** A warm read was made: its provider's counts (`input` without what the cache read and wrote), and where its model is priced or its provider billed it, what it cost as pi-ai reckoned it. */
  | { kind: "warm"; model: string; usage: { input: number; cacheRead: number; cacheWrite: number; output: number }; cost?: UsageCost; ms: number; after: number; error?: string }
  | { kind: "warm_unmade"; why: "unreplayable" }
  /** Under `calls.cacheWarmWhen: pays`, a read that fell due was reckoned (made or let go), or, once a session, could not be (its model has no known price) and was made. */
  | Extract<TraceEvent, { kind: "warm_judged" | "warm_unjudged" }>;

/**
 * What a run knows of its agent's requests that the layer places its cache marks and its warm read
 * by (series 1.2's plan, its section 5.1): the layer holds no session's history itself.
 */
export interface CacheShape {
  /** The chat is in play: the session's last two turns began within the long lifetime of each other. Under `auto`, what turns share is then asked the long lifetime. Absent: it is not. */
  inPlay?: boolean;
  /** The texts of the last whole messages of what this request shares with the request the session's previous turn sent, the last first: a mark goes at the end of the first of them the request holds. Absent: no such mark. */
  front?: readonly string[];
  /** The agent's opening, as its requests lay it at the head of the system prompt: on Anthropic's API a system block of its own, marked. Absent: the system stands as laid. */
  opening?: string;
  /** The agent holds no tool and its conversation is never read again: it makes one call, and its request asks no cache unless its definition's own setting names a lifetime. Absent: it asks what the settings say. */
  oneCall?: boolean;
  /** Whether the agent's work is still under way, asked when a warm read falls due: an agent whose work has ended is read no more. Absent: no warm read is made. */
  working?(): boolean;
  /** The agent whose request it is, by its handle. Agents that send under one session (a fork sends under its caller's) each have the warm read of their own last request: one's request does not let go of another's. Absent: the session's one. */
  by?: string;
}

/** What the runner hands an agent's stream function besides pi-ai's options: where the layer tells the agent's run of each such event (absent: nobody is told), how many times the layer makes a call that failed before any of its answer came again, and what the run knows that the cache's marks and warm read go by. */
export interface LayerOptions {
  heard?(event: LayerEvent): void;
  /** Absent: its connection's own count, else `calls.retries`. An agent's run, whose tries are Pi Durable's attempts, says 0. */
  retries?: number;
  cache?: CacheShape;
  /** Whether the active run is eligible for async deferred answers (`4.111 (b)`: background jobs and work owed, never waited-on runs). */
  deferEligible?: boolean;
  /** The characters to a token the run counts this agent's connection at (its reports' ratio, `model/ratio.ts`), read as the call is shaped, after the layer said which connection carries it (`connection_stand_in`): what the call's throttle estimate and reply room are made at. Absent: its connection's own reports', else `tokens.charsPerToken`. */
  ratio?(): number;
}

export interface ModelSource {
  /** The model an agent runs on, from the connections of the user the choice names; rejects, in words that say what to do, when there is none to run on. */
  agentModel(choice: UserChoice): Promise<AgentModel>;
  /** One of the user's agent sessions ended: what is kept for its prompt cache is let go, his alone (the model layer's `ended`). Absent: nothing is kept. */
  ended?(user: string, sessionId: string): void;
  /** The user's pi-ai models, in which every model `agentModel` gives is listed: what his seats' conversations find their models in. The harness's own, never handed to a host. Absent: a seat finds each as its agent's loop holds it. */
  models?(user: string): Models;
  /** A rule's question classified on the connection and model the ask names, under the scope its call names (classify.ts): how likely yes is, or why not. Absent: nothing classifies, and every question goes to the judging model. */
  classify?(ask: ClassifyAsk, call: ClassifyCall, signal?: AbortSignal): Promise<Classified>;
  /** Questions put whole to the classifier the ask names (a script's in code mode), as `classify` puts one: pi-ai's result, or why not. Absent: nothing classifies a script's questions. */
  classifyWhole?(ask: ClassifyWholeAsk, call: ClassifyCall, signal?: AbortSignal): Promise<ClassifiedWhole>;
  /** Why a question cannot be put to the classifier the ask names, its connection and its model looked up as `classify` does, before any call; none where it can. */
  classifierCannot?(user: string, ask: Pick<ClassifyAsk, "connection" | "model" | "api">): Promise<ClassifyFailure | undefined>;
}
