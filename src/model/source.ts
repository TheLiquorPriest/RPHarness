// What a runner asks for to run an agent: the model pi's `Agent` is given, the level it thinks at,
// the stream function the agent calls its model through, and the model's limits. The model layer
// gives one for a connection's model (index.ts); the scripted-model rig gives one for a script
// (testing/rig), in the same shape, so a runner takes either.

import type { StreamFn, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { CacheLifetime, CacheMark, ModelLimits, RunScope, ToolsAs, TraceEvent } from "../contract";
import type { FailureFacts } from "./failure";

/**
 * How hard an agent's model reasons: `inherit` and `auto` leave it to the connection's own effort
 * (where it sets none, the provider's default); `off` turns reasoning off; the rest ask for that
 * level, or the nearest the model has.
 */
export type ModelEffort = "inherit" | "auto" | ModelThinkingLevel;

/** What an agent runs on, among one user's connections: a connection (null: his default), a model on it (null: the connection's own), how hard it reasons (absent: `inherit`), and how its tools are offered (absent: `auto`). */
export interface AgentChoice {
  connectionId: string | null;
  model: string | null;
  effort?: ModelEffort;
  toolsAs?: ToolsAs;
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

export interface AgentModel {
  /** `initialState.model` of the agent's `Agent`. */
  model: Model<Api>;
  /** `initialState.thinkingLevel`. */
  thinkingLevel: ThinkingLevel;
  /** The level its choice set (its definition's, a setting's or its connection's), before it was fitted to the levels the model has (`thinkingLevel` is what it is sent); absent where the provider's own default stands. */
  asked?: ModelThinkingLevel;
  /** The agent's `streamFn`. */
  streamFn: StreamFn;
  limits: ModelLimits;
}

/**
 * What the layer tells the run an agent's call is made in, beside the call's answer (§13.2): a wait
 * for its connection's throttle, a stand-in connection, a thinking level its provider refused and the
 * level sent instead, or the limit a call cannot be made within (bigger than its connection's whole
 * minute), at which the work ends; just before a call's answer ends in a failure, what the layer
 * knew of it (`call_facts`), by which the run sorts it and decides whether to make it again: the run
 * traces that as `call_failed`; and, as a call ends, failed or stopped, before its request ever went
 * out (`call_unmade`: stopped while it waited for its connection, no key, too big for the minute), that
 * it was no call: the run gives back the call it counted as it began. As each request goes out, what
 * it asked of its provider's cache (`cache`): the lifetime asked, the marks it placed, and how long
 * the provider keeps what it was asked to keep, in milliseconds, where the layer knows it
 * (`lifetime`), which the run judges a lapse of the cache by.
 */
export type LayerEvent = Extract<TraceEvent, { kind: "connection_wait" | "connection_stand_in" | "effort_lowered" | "limit" }> | { kind: "call_facts"; facts: FailureFacts } | { kind: "call_unmade" } | { kind: "cache"; asked: CacheLifetime; marks: CacheMark[]; lifetime?: number };

/** What the runner hands an agent's stream function besides pi-ai's options: where the layer tells the agent's run of each such event (absent: nobody is told), and how many times the layer makes a call that failed before any of its answer came again. */
export interface LayerOptions {
  heard?(event: LayerEvent): void;
  /** Absent: its connection's own count, else `calls.retries`. A run that makes its failed calls again itself, each a call of its own, says 0. */
  retries?: number;
}

export interface ModelSource {
  /** The model an agent runs on, from the connections of the user the choice names; rejects, in words that say what to do, when there is none to run on. */
  agentModel(choice: UserChoice): Promise<AgentModel>;
  /** One of the user's agent sessions ended: what is kept for its prompt cache is let go, his alone (the model layer's `ended`). Absent: nothing is kept. */
  ended?(user: string, sessionId: string): void;
}
