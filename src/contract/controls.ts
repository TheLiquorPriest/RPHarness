// §5.1. Owner commands and durable waits over Pi Durable request gates and
// parked signals. A control identifies an intended operation, never its authority.
import type { AgentRef, Effort, RunScope } from "./common";
import type { ApprovalAnswer, ApprovalTarget } from "./approvals";
import type { Id, OwnerScope, Ref, Revision } from "./evidence";
import type { JobAnswer, JobRefusal, JobState, RunView, StandingHandoffResult, StandingLetGoResult, WaitOn } from "./harness";
import type { CarryProgress } from "./trace";
import type { WorkRef } from "./work";

export type HoldReason = "run" | "turn" | "session" | "lane" | "user" | "job" | "settlement";
export type WaitReason =
  | WaitOn
  | ({ on: "carry" } & CarryProgress)
  | { on: "held" }
  | { on: "player"; call: Id; question: Id }
  | { on: "join"; join: Id; pieces: Id[] };

type DatabaseWait = Extract<WaitReason, { on: "held" | "carry" }>;
export type WaitRecord = {
  id: Id;
  scope: RunScope;
  run: Id;
  what: RunView["what"];
  work?: WorkRef;
  parent?: Id;
  since: number;
  ended?: number;
  rev: Revision;
} & (
  | { reason: DatabaseWait; agent?: never }
  | { reason: Exclude<WaitReason, DatabaseWait>; agent: AgentRef }
);

export interface RunOnChange {
  connection?: string;
  model?: string;
  effort?: Effort;
}

export interface PlayerAsk {
  agent: AgentRef;
  call: Id;
  text: string;
  attach?: string[];
  at: number;
  id: Id;
  run: Id;
  work?: WorkRef;
  rev: Revision;
  state: "open";
}

export interface Control {
  op: Id;
  expectedRev: Revision;
  epoch: Id;
  run?: Id;
  turn?: Id;
  sessionIncarnation?: Id;
  attempt?: Id;
}

/** Compare under the same lock as the mutation. A queued job can have no run. */
export interface JobTarget {
  job: Id;
  generation: Id;
  rev: Revision;
  run: Id | null;
}

export interface JobQuestionTarget extends JobTarget {
  run: Id;
  question: Id;
  questionRev: Revision;
}

export interface StandingTarget {
  key: Id;
  incarnation: Id;
  rev: Revision;
}

export interface HeldTarget {
  name: string;
  rev: Revision;
}

/** The observed thread, independent of any reply still in progress. */
export interface TalkCloseTarget {
  id: Id;
  generation: Id;
  rev: Revision;
  run: null;
}

export type LiveCommand =
  | { kind: "answerJob"; target: JobQuestionTarget; answer: JobAnswer }
  | { kind: "cancelJob"; target: JobTarget }
  | { kind: "stopTalk"; session: Id; run: Id; generation: Id; rev: Revision }
  | { kind: "letGoItems"; target: StandingTarget; items: (HeldTarget & { note?: string })[]; why?: string }
  | { kind: "handoff"; target: StandingTarget; note: string; keep: HeldTarget[]; why?: string }
  | { kind: "pauseLane" | "letGoLane" | "stopLane"; lane: string }
  | { kind: "pauseSession" | "letGoSession" | "stopSession"; key: Id; incarnation: Id }
  | { kind: "pause" | "letGo"; run: Id }
  | { kind: "pauseTurn" | "letGoTurn" | "stopTurn"; turn: Id }
  | { kind: "pauseJob" | "letGoJob"; target: JobTarget }
  | { kind: "say"; run: Id; text: string }
  | { kind: "tell"; to: Id; text: string; urgent?: boolean; wake?: boolean; session?: Id; turn?: Id; purpose?: string; leave?: string[] }
  | { kind: "answer"; run: Id; agent: Id; question: Id; call: Id; text: string }
  | { kind: "retry"; run: Id; agent: Id }
  | { kind: "runOn"; run: Id; agent: Id; on: RunOnChange };

/** The host independently verifies the canonical scope, control and complete variant
 * against the request identified by scope.intent. Repeat immediately before mutation. */
export type OwnerCommand = LiveCommand
  | { kind: "closeTalk"; target: TalkCloseTarget }
  | { kind: "approval"; target: ApprovalTarget; answer: ApprovalAnswer }
  | { kind: "forgetStanding"; key: Id; incarnation: Id };

export interface OwnerCandidate {
  readonly scope: OwnerScope;
  readonly control: Control;
  readonly argsDigest: string;
  readonly variant: OwnerCommand;
}

export interface CommandReceipt {
  op: Id;
  requested: OwnerCommand["kind"];
  argsDigest: string;
  observed: Revision;
  generation: Id;
  target: Id;
  affected: Id[];
  survivors: Id[];
  state: "requested" | "pending" | "effective" | "refused" | "uncertain";
  reason?: string;
  event?: Id;
  effectiveAt?: number;
}

export type RetryResult = "now" | "again" | null;
export type TellResult = "at-work" | "inbox" | "woken" | "window" | false;

type CommandValue<C extends LiveCommand> = C extends { kind: "retry" } ? RetryResult
  : C extends { kind: "tell" } ? TellResult
  : C extends { kind: "answerJob" | "cancelJob" } ? { target: JobTarget; state: JobState } | JobRefusal
  : C extends { kind: "letGoItems" } ? StandingLetGoResult
  : C extends { kind: "handoff" } ? StandingHandoffResult
  : boolean;

export type CommandResult<C extends LiveCommand = LiveCommand> = C extends LiveCommand ? {
  receipt: CommandReceipt & { requested: C["kind"] };
  /** No fabricated outcome for a pending, uncertain or refused operation. */
  value: CommandValue<C> | null;
} : never;

export type ForgetStandingResult = { receipt: CommandReceipt } & (
  | { forgot: true; letGo: { words: number; payloads: number }; cutoff: Ref }
  | { forgot: false; why: "at-work" | "dependent" | "none" | "read-only" | "stale" | "forbidden" | "unresolved" }
);
