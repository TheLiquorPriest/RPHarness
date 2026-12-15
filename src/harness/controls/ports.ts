// §5.1. Private integration points for the owning Pi transactions. No executor,
// store or callback is part of LiveApi. A pending result has a durable destination.
import type { Tx } from "@earendil-works/pi-durable";
import type {
  ApprovalDelivery, ApprovalsApi, Clock, CommandReceipt, CommandResult, Control, JobState, JobTarget, ForgetStandingResult, LiveCommand, OwnerCandidate, OwnerPort,
  OwnerScope, PlayerAsk, RunOnChange, TrustedScope,
} from "../../contract";
import type { ControlEvent } from "../../contract/trace";
import type { GenerationPin } from "../../durable/retry";
import type { Seat } from "../../durable/seat";
import type { AgentRunner } from "../../loop/runner";
import type { RunsOn } from "../../loop/types";
import type { RunTrace } from "../../loop/trace";
import type { HeldSeat } from "../../durable/seats";
import type { Activation, HoldSelector } from "../../jobs/hold";
import type { ControlHead, LiveMember } from "./targets";
import type { WaitLimits, WaitState } from "./waits";

type Command<K extends LiveCommand["kind"]> = Extract<LiveCommand, { kind: K }>;
export type Decision<T> =
  | { state: "effective"; value: T; event?: string }
  | { state: "pending" | "uncertain"; event: string }
  | { state: "refused"; reason: string };

export type Forgot = Omit<Extract<ForgetStandingResult, { forgot: true }>, "receipt">;
export type ForgetReason = Extract<ForgetStandingResult, { forgot: false }>["why"];
type LocalDecision<T> = Extract<Decision<T>, { state: "effective" | "refused" }>;
export type Action<C> = {
  tx: Tx; current(): boolean; candidate: OwnerCandidate; head: ControlHead; command: C;
  /** Reserve only in the current transaction. Deliver once it has committed. */
  stage?(pin: () => boolean, deliver: () => Promise<void>): void;
};
type Apply<K extends LiveCommand["kind"]> = (action: Action<Command<K>>) =>
  Promise<Decision<NonNullable<CommandResult<Command<K>>["value"]>>>;

export interface ControlPorts {
  /** Acquire a fresh lease for one public operation. */
  enter?<T>(scope: TrustedScope, request: OwnerCandidate | { op: string; answer?: true } | { waits: true; fields?: "all" }, call: () => Promise<T>, denied: () => T): Promise<T>;
  custody?(candidate: OwnerCandidate): string | undefined;
  forgetReceipt?(scope: OwnerScope, op: string): Promise<CommandReceipt | undefined>;
  closing(): boolean;
  clock: Pick<Clock, "now">;
  owner: OwnerPort;
  seat(scope: TrustedScope, signal?: AbortSignal): Promise<HeldSeat>;
  /** Exact active branch and selector only. Abort before replacing an alias.
   * Without a selector, return the current execution lifetime for live waits. */
  activation(scope: TrustedScope, selector?: HoldSelector): Activation | undefined;
  /** Synchronous final comparison against the authenticated grant and pinned
   * destination. Call again after awaiting and just before the local write. */
  current(candidate: OwnerCandidate, head: ControlHead): boolean;
  /** Verify the current authenticated scope, allowed projection and root before opening it. */
  access(scope: TrustedScope, mode: "waits" | "receipt" | "command" | "restore"): Promise<boolean>;
  limits(scope: TrustedScope): WaitLimits;
  /** Resolve independent authoritative facts, without a scan beyond the supplied budget. */
  head(tx: Tx, candidate: OwnerCandidate, scan: number): Promise<ControlHead | undefined>;
  /** Callbacks compare all domain fields and commit under the supplied transaction,
   * or stage a keyed conditional effect. No nested writer or out-of-transaction action. */
  captureStop?(candidate: OwnerCandidate, head: ControlHead, selected: readonly LiveMember[]): (() => Promise<boolean>) | undefined;
  stop?(action: Action<Extract<LiveCommand, { lane: string } | { incarnation: string } | { kind: "pauseTurn" | "letGoTurn" | "stopTurn" }>>,
    selected: readonly LiveMember[]): Promise<Decision<true>>;
  answer?(action: Action<Command<"answer">>, ask: PlayerAsk): Promise<LocalDecision<true> & { pin?: () => boolean }>;
  /** The exhausted standing checkpoint is distinct from Pi's live delay. */
  again?(action: Action<Command<"retry">>, checkpoint: string): Promise<Decision<"again">>;
  /** Resolve a complete allowed selection, including defaults for a changed connection. */
  resolveModel?(action: Omit<Action<Command<"runOn">>, "tx">, prior?: RunOnChange): Promise<Required<RunOnChange> | undefined>;
  say?: Apply<"say">;
  tell?: Apply<"tell">;
  answerJob?: Apply<"answerJob">;
  cancelJob?: Apply<"cancelJob">;
  confirmJob?(candidate: OwnerCandidate, event: string): Promise<{ target: JobTarget; state: JobState } | undefined>;
  /** Capture only this thread before entering Pi. Reserve under the writer,
   * then deliver solely from the operation which inserted pending. */
  stopTalk?(candidate: OwnerCandidate, seat: Seat): Promise<{
    current(): boolean;
    reserve(tx: Tx): Promise<boolean>;
    deliver(): Promise<boolean>;
  } | undefined>;
  letGoItems?: Apply<"letGoItems">;
  handoff?: Apply<"handoff">;
  approval?(action: Action<Extract<OwnerCandidate["variant"], { kind: "approval" }>>): Promise<LocalDecision<ApprovalDelivery> & { pin?: () => boolean }>;
  forgetStanding?(action: Action<Extract<OwnerCandidate["variant"], { kind: "forgetStanding" }>>):
    Promise<{ state: "effective"; value: Forgot } | { state: "refused"; reason: ForgetReason }>;
  /** At construction only. The assembly retains the private adapters. */
  connect?(hooks: ControlHooks): void;
}

export interface ControlActor {
  seat: Seat;
  runner: AgentRunner;
  scope: TrustedScope;
  trace: RunTrace;
  current?(): boolean;
  /** The seated writer has already verified the exact original operation and Pi pin. */
  deferred?(candidate: OwnerCandidate, pin: GenerationPin, on?: Required<RunOnChange>): Promise<(() => boolean) | undefined>;
  event(event: Extract<ControlEvent, { kind: "tried_again" | "runs_on" }>): void;
  /** Pure resolution. The synchronous installation is on the existing
   * runner only, immediately before its own stream. Never start a call. */
  resolve(on: Required<RunOnChange>): { route: RunsOn; current(): boolean } | undefined;
}

export interface ControlHooks {
  actor(actor: ControlActor): () => void;
  decide: NonNullable<ApprovalsApi["decide"]>;
  forgetStanding(user: string, chat: string, key: string, incarnation: string, control: Control, owner: OwnerScope): Promise<ForgetStandingResult>;
  /** Restore the exact selectors at run/agent admission, before the first Pi request. */
  restore(scope: TrustedScope, selectors: readonly HoldSelector[]): Promise<void>;
  /** Publish only committed records. Use the same hook on authenticated recovery. */
  projected(scope: TrustedScope, state: WaitState): Promise<void>;
  /** For original destination recovery. Never dispatch pending work on read. */
  pending(scope: OwnerScope, op: string): Promise<OwnerCandidate | undefined>;
}
