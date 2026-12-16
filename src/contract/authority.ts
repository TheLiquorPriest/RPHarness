// §5.revisions. Pi Durable owns sessions and submissions. Only the host can
// identify the authenticated operation, the stores it owns and the current
// path. None of these values is a credential to present on another call.
import type { AgentRef } from "./common";
import type { ActionId, ArtifactsApi, ContractsApi, Fence } from "./contracts";
import type { OwnerCommand } from "./controls";
import type { Basis, EffectIntent, EvidenceApi, Id, Receipt, Ref, TrustedRunScope } from "./evidence";
import type { ActivitySnapshot, HostUserScope } from "./harness";
import type { DeliveryPacket } from "./evidence";
import type { AssignmentChild, AssignmentLocator, AssignmentMember, WorkAction, WorkOrigin, WorkRef } from "./work";

/** Physical comparisons on one enrolled writer. The issuer retains all authority. */
export type WriterWork =
  | { kind: "task"; key: { kind: "generation" | "reporter"; task: number; conversation: number } }
  | { kind: "launch"; child: AssignmentChild; task: number; input?: number }
  | { kind: "placement"; locator: AssignmentLocator; member: AssignmentMember; work: WorkRef; previous?: AssignmentLocator }
  | { kind: "delivery"; scope: TrustedRunScope; packet: DeliveryPacket };

/** Resolved at the destination. Compare the target revision as well as the
 * effective action, including for a nested call or a deferred command. */
export type AuthorityUse =
  | { kind: "summary" | "detail"; target: Ref; field?: string }
  | { kind: "command"; action: OwnerCommand["kind"]; op: Id; target: Ref }
  | { kind: "work"; action: WorkAction; target: Ref }
  | { kind: "artifact"; action: keyof ArtifactsApi | keyof ContractsApi; target: Ref }
  | { kind: "evidence"; action: keyof EvidenceApi | "record" | "publish"; target: Ref }
  | { kind: "effect"; action: ActionId; intent: EffectIntent; bindingRev: Id; local: boolean }
  | { kind: "recover"; op: Id; index: number };

export interface AuthorityLimits {
  rows: number;
  bytes: number;
  scan: number;
  preview: number;
  chunk: number;
  nodes: number;
  depth: number;
  documentBytes: number;
  pieces: number;
  observers: number;
  graph: number;
  inputBytes: number;
  minCheckMs: number;
  maxCheckMs: number;
  retryMs: number;
}

/** Host-held facts, valid only through release. Root is the actual root
 * session even for a nested actor. Store is an opaque persistent identity.
 * Keep credentials and cursor material out of all projections. */
export interface AuthorityLease {
  readonly scope: TrustedRunScope;
  readonly root: Id;
  /** Independently authorized aggregate for chatless talk heads. Both
   * selections and grants remain pinned by current() through publication. */
  readonly catalog?: { scope: TrustedRunScope; root: Id; store: Id };
  readonly store: Id;
  readonly actor: Id;
  readonly run?: Id;
  readonly agent?: AgentRef;
  readonly origin: WorkOrigin;
  readonly checkpoint: Id;
  readonly basis: Basis;
  readonly use: AuthorityUse;
  readonly limits: AuthorityLimits;
  readonly cursorKey: Uint8Array;
  /** Recheck the pinned identity, grant, generation, path and dependencies
   * synchronously inside the commit. No seat access or network work. */
  current(): boolean;
  /** Verify a peer pin or exact committed result at its owning store. */
  held(fence: Fence): boolean;
  confirmed(intent: EffectIntent, receipt: Receipt): boolean;
  release(): void;
}

export type InventoryState = "ready" | Extract<ActivitySnapshot, { state: "unknown" }>["reason"];

export interface AuthorityPort {
  readonly producer?: import("./producer").ProducerPort;
  /** Resolve only from the authenticated request or verified producer
   * checkpoint. No caller-supplied scope, action or target selects authority.
   * Recovery is restricted to the original committed op and index. */
  acquire(): Promise<AuthorityLease | undefined>;
  /** Constant time. Ready only while admission is barred, every store has
   * been accounted for and every writer lease and recovery check is current. */
  inventory(scope: HostUserScope): InventoryState;
  /** Exclusive writer observation for this open only. No task or run id on
   * its own proves ownership. Recheck the writer and checkpoint on each call. */
  seat?(owner: { user: Id; chat: Id | undefined; session: Id }): {
    check(key: { task: number; conversation: number; kind: "generation" | "reporter" | "listen" }): "owned" | "held" | "unknown";
    until?(key: { task: number; conversation: number; kind: "generation" | "reporter" | "listen" }): Promise<void> | undefined;
    interrupted(run: Id): boolean;
    work?(query: WriterWork): "live" | "completed" | "unknown";
  } | undefined;
}
