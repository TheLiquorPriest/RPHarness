// §4.88, §5.revisions, §5.delivery and §5.recovery. The host projects its revisions and
// receipts into Pi Durable documents. Pi ContextView supplies the entries of each request.
// Neither a reference nor a stored event authorizes another read or effect.
import type { RunScope, Scope, UserScope } from "./common";
import type { Page, PageRequest, RangeRequest, ReadRange } from "./reads";
import type { WorkEvent, WorkRef } from "./work";

export type Id = string;
export type Revision = string;
/** Per source store, decimal, compared as integers. TraceRecord.seq stays numeric. */
export type Sequence = `${bigint}`;

export interface ScopeRef {
  space: Id;
  branch: Id;
  epoch: Id;
  reality?: Id;
  scene?: Id;
  input?: Id;
  turn?: Id;
  attempt?: Id;
  take?: Id;
}

export interface Ref {
  space: Id;
  kind: string;
  id: Id;
  rev: Revision;
  part?: Id;
  digest: string;
}

/** Supplied by the authenticated host, never deserialized from an operation.
 * A chatless caller must explicitly supply chat: undefined and its own space. */
export interface TrustedScope extends UserScope {
  readonly chat: string | undefined;
  readonly host: Id;
  readonly principal: Id;
  readonly grant: Ref;
  readonly generation: Id;
  readonly path: ScopeRef;
}
export type TrustedRunScope = TrustedScope & RunScope;
export type TrustedChatScope = TrustedScope & Scope;
/** Evidence of a human press or express mandate. The host must check it against the exact action. */
export type OwnerScope = TrustedScope & { readonly intent: Ref };

export interface PredicateVersion {
  query: Ref;
  scope: ScopeRef;
  visibility: Ref;
  collection: Ref;
}

export interface Basis {
  scope: ScopeRef;
  sources: Ref[];
  reads: PredicateVersion[];
  contracts: Ref[];
}

export interface EvidenceEdge {
  id: Id;
  from: Ref;
  to: Ref;
  relation: "use" | "excerpt" | "support" | "contradiction" | "replacement" | "derivation" | "possible_match";
  producer: WorkRef;
  audience: Id[];
  recordedSeq: Sequence;
  reasonRef?: Ref;
  strength: "direct" | "independent" | "candidate" | "unknown";
}

/** Half-open UTF-16 offsets in the named part. */
export interface Span {
  from: number;
  to: number;
}

export interface SourceMaterial {
  source: Ref;
  size: number;
  unit: "bytes" | "utf16" | "tokens";
  mode: "required" | "reference";
  requiredBy?: Ref;
  recoveryRef?: Ref;
}

export interface Delivery extends SourceMaterial {
  id: Id;
  recipient: Id;
  conversation: Id;
  request: Id;
  entry?: Id;
  span?: Span & { part: Id; digest: string };
  form: "whole" | "range" | "outline" | "pointer" | "missing" | "superseded" | "unknown";
  status: "offered" | "admitted" | "request-visible" | "transport" | "response" | "acknowledged" | "unknown";
  offeredSeq: Sequence;
  placedSeq?: Sequence;
  visibleSeq?: Sequence;
  sentSeq?: Sequence;
  responseSeq?: Sequence;
  acknowledgedSeq?: Sequence;
}

export interface EffectIntent {
  op: Id;
  index: number;
  kind: string;
  actor: Id;
  origin: WorkRef;
  basis: Basis;
  target: Id;
  argsDigest: string;
  consentRef?: Ref;
}

export interface Receipt {
  op: Id;
  index: number;
  attempt: Id;
  state: "pending" | "staged" | "applied" | "committed" | "placed" | "declined" | "refused"
    | "conflict" | "uncertain" | "superseded" | "reversed";
  changes: Ref[];
  prior: Ref[];
  resultRefs: Ref[];
  cause?: string;
  seq: Sequence;
  undoGroup?: Id;
  destinationRef?: Ref;
}

export type BasisCheck =
  | { status: "current" }
  | { status: "conflict"; changed: Ref[] }
  | { status: "unknown" | "forbidden"; cause: string };

/** Host-only. The stage belongs to this generation task and its first placed input. */
export interface DeliveryPacket {
  event: WorkEvent;
  delivery: Delivery;
  task: number;
  input: number;
}

export interface DeliveryOutbox {
  pending(scope: TrustedRunScope, signal?: AbortSignal): Promise<DeliveryPacket | undefined>;
  flush(scope: TrustedRunScope, signal?: AbortSignal): Promise<number>;
}

export interface EventAck {
  generation: Id;
  sourceStore: Id;
  id: Id;
  seq: Sequence;
  status: "recorded" | "duplicate";
  /** Required for private deliveries after verifying the durable stage and work link.
   * SHA-256 hex of the canonical DeliveryPacket, including the original event. */
  deliveryDigest?: string;
}

export interface EvidencePort {
  /** The original agent's coverage hold can inspect the head. A separate
   * publish hold for that exact event and packet can advance it by one. */
  connectOutbox?(outbox: DeliveryOutbox): void;
  resolve(scope: TrustedScope, refs: readonly Ref[], recipient: Id): Promise<
    { status: "resolved"; sources: SourceMaterial[] } | { status: "missing" | "forbidden" | "unknown" }
  >;
  validate(scope: TrustedScope, basis: Basis): Promise<BasisCheck>;
  /** Bound to the authenticated producer at construction. Acknowledge only after durable intake. */
  publish(scope: TrustedScope, event: WorkEvent): Promise<EventAck>;
}

export interface EvidenceApi {
  /** Immutable field reader for trace, talk, window and work detail refs. */
  range(scope: TrustedScope, ref: Ref, field: string, request: RangeRequest): Promise<ReadRange>;
  coverage(scope: TrustedScope, query: PageRequest & { work: WorkRef; recipient: Id; request?: Id }): Promise<Page<Delivery>>;
  refresh(scope: TrustedScope, changedRefs: readonly Ref[], request?: PageRequest): Promise<Page<{ source: Ref; status: "replaced" | "held" }>>;
}

/** Release positions are Pi numeric ids within this seat. A prepared cut alone cannot be carried. */
export type ReleaseCut = {
  scope: ScopeRef;
  prepare: Id;
  lead: Id;
  writer?: Id;
  sessions: { key: Id; incarnation: Id; conversation: number; entry: number; stretch?: Id; inbox: Revision }[];
  windows: Ref[];
  parts: Ref[];
  high: Sequence;
} & ({ state: "complete"; completion: Id } | { state: "prepared" | "unresolved"; completion?: never });

export interface SourceNote {
  session: Id;
  author: Id;
  source: Ref;
  scope: ScopeRef;
  note: Ref;
}
