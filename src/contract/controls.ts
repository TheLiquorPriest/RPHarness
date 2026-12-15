// §5.1. Owner commands and durable waits over Pi Durable request gates and
// parked signals. A control identifies an intended operation, never its authority.
import type { AgentRef, Effort, RunScope } from "./common";
import type { Id, Ref, Revision } from "./evidence";
import type { RunView, WaitOn } from "./harness";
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

export type LiveCommand =
  | { kind: "pauseLane" | "letGoLane" | "stopLane"; lane: string }
  | { kind: "pauseSession" | "letGoSession" | "stopSession"; key: Id; incarnation: Id }
  | { kind: "pause" | "letGo"; run: Id }
  | { kind: "pauseTurn" | "letGoTurn" | "stopTurn"; turn: Id }
  | { kind: "pauseJob" | "letGoJob"; job: Id }
  | { kind: "say"; run: Id; text: string }
  | { kind: "tell"; to: Id; text: string; urgent?: boolean; wake?: boolean }
  | { kind: "answer"; run: Id; agent: Id; question: Id; call: Id; text: string }
  | { kind: "retry"; run: Id; agent: Id }
  | { kind: "runOn"; run: Id; agent: Id; on: RunOnChange };

export interface CommandReceipt {
  op: Id;
  requested: LiveCommand["kind"] | "approval" | "forgetStanding";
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

export type CommandResult<C extends LiveCommand = LiveCommand> = {
  receipt: CommandReceipt & { requested: C["kind"] };
  value: C extends { kind: "retry" } ? RetryResult : C extends { kind: "tell" } ? TellResult : boolean;
};

export type ForgetStandingResult = { receipt: CommandReceipt } & (
  | { forgot: true; letGo: { words: number; payloads: number }; cutoff: Ref }
  | { forgot: false; why: "at-work" | "dependent" | "none" | "read-only" | "stale" | "forbidden" | "unresolved" }
);
