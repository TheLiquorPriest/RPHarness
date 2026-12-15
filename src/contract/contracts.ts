// §5.contracts. Effective workflow data describes checks on actions. Pi Durable
// versioned documents retain definitions, part references and decisions across runs.
import type { Basis, EffectIntent, Id, Receipt, Ref, Revision, ScopeRef, TrustedScope } from "./evidence";
import type { WorkflowView } from "./harness";
import type { JsonValue } from "./json";
import type { Page, PageRequest, RangeRequest, ReadRange } from "./reads";
import type { WorkRef } from "./work";

export type Primitive = "text" | "number" | "boolean" | "time" | "ref" | "part";
export type Field = Primitive | `${Primitive}?` | `${Primitive}[]` | `enum(${string})` | FieldSpec;
export type FieldSpec = { required?: boolean; label?: string; hint?: string } & (
  | { type: Primitive }
  | { enum: string[] }
  | { type: "record"; fields: Record<string, Field> }
  | { type: "list"; items: Field; min?: number; max?: number }
);

export type PartDefinition = FieldSpec & { key: string; repeat?: string; min?: number; max?: number };
export type Definition = {
  version: number;
  storage: "window" | "document";
  label?: string;
  display?: string;
} & (
  | { parts: PartDefinition[]; fields?: never }
  | { fields: Record<string, Field>; parts?: never }
);

/** Names are resolved against the host's registry before selection. No expression evaluation. */
export type ActionId = string;
export interface Condition {
  field: string;
  op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
  value: string | number | boolean;
}
export type Use = {
  id: Id;
  definition: `${string}@${number}`;
  role: string;
  scope: string;
  window?: string;
  fresh: "current" | "pinned";
  before: ActionId[];
  when?: Condition;
  signer?: string;
  require: "present" | "locked" | "approved";
};

export type ContractHeader = { version: 1; definitions: Record<string, Definition>; uses: Use[] };
export interface ContractIssue {
  origin: Ref;
  field: string;
  code: "version" | "role" | "action" | "duplicate" | "reference" | "predicate" | "cycle" | "type" | "missing";
  remedy: string;
}

export type Resolution =
  | { status: "resolved"; source: Ref; digest: string; effective: ContractHeader; origins: Record<string, Ref> }
  | { status: "invalid"; source: Ref; errors: ContractIssue[] }
  | { status: "forbidden" | "unresolved" };

/** The paired projection. The legacy host compares WorkflowView's opaque JSON header exactly. */
export interface ContractWorkflowView extends WorkflowView {
  header: WorkflowView["header"] & { contracts?: ContractHeader };
  resolution: Resolution;
  checks: Check[];
}

export interface ArtifactRevision {
  artifact: Id;
  rev: Revision;
  parent?: Revision;
  definition: Ref;
  space: Id;
  branch?: Id;
  scope: ScopeRef;
  author: Id;
  at: number;
  audience: Id[];
  aclRev: Revision;
  parts: Ref[];
  contentDigest: string;
  basis: Basis;
  origin: WorkRef | null;
  reasonRef?: Ref;
  state: "draft" | "locked" | "amended" | "approved" | "unverified";
}

/** An empty policy is an affirmative, audited selection. Missing evidence is pending. */
export type Requirement<U> =
  | { state: "bound"; use: U; artifact: Ref }
  | { state: "pending"; use: U; artifact?: never }
  | { state: "empty"; proof: Ref; use?: never; artifact?: never };

export type Binding = Requirement<Use> & {
  id: Id;
  work: WorkRef;
  workflow: Ref;
  contractDigest: string;
  scope: ScopeRef;
  basis: Basis;
  rev: Revision;
};

export interface Attestation {
  ref: Ref;
  artifact: Ref;
  definition: Ref;
  scope: ScopeRef;
  by: Id;
  role: string;
  kind: "lock" | "approval" | "decline";
  at: number;
  op: Id;
  index: number;
  digest: string;
}

export type CheckStatus = "satisfied" | "missing" | "invalid" | "forbidden" | "unlocked"
  | "approval_needed" | "stale" | "changed_definition" | "unresolved";

export interface Check {
  action: ActionId;
  work: WorkRef;
  bindingRev: Revision;
  expected: Ref[];
  actual?: Ref[];
  owner: Id | null;
  fixers: Id[];
  source: Ref | null;
  missing: { field: string; code: string; remedy: string; ref?: Ref }[];
  status: CheckStatus;
  checkedAt: number;
  fence?: Id;
}

export type ArtifactRight = "read" | "write" | "lock" | "sign" | "interpret" | "share" | "bind";
export interface ArtifactWrite {
  op: Id;
  expectedRev: Revision;
  artifact: Id;
  definition: Ref;
  basis: Basis;
}

export interface PartChange {
  key: string;
  value: JsonValue;
  sources: Ref[];
}

interface SelectionBasis {
  work: WorkRef;
  workflow: Ref;
  contractDigest: string;
  basis: Basis;
}

/** Replace the entire use set atomically after reviewing the pinned previous revision. */
export type Selection = SelectionBasis & { comparison: Ref } & (
  | { state: "empty"; proof: Ref; requirements?: never }
  | { state: "declared"; requirements: [DeclaredRequirement, ...DeclaredRequirement[]] }
);
type DeclaredRequirement = Exclude<Requirement<Id>, { state: "empty" }>;

export type ContractWrite<T> =
  | ({ ok: true; receipt: Receipt } & T)
  | { ok: false; receipt: Receipt; status: Exclude<CheckStatus, "satisfied"> | "conflict"; checks: Check[] };

export type ArtifactReply<T = { attestation?: Attestation }> = ContractWrite<{ revision: ArtifactRevision; affected: Binding[] } & T>;

export interface ArtifactsApi {
  /** Exact stored schema, subject to current read and interpret rights. */
  definitionAt(scope: TrustedScope, id: Id, rev: Revision): Promise<Definition>;
  list(scope: TrustedScope, request: PageRequest & { definition?: Ref }): Promise<Page<ArtifactRevision>>;
  read(scope: TrustedScope, id: Id, rev: Revision, part: Id, range: RangeRequest): Promise<ReadRange>;
  attestations(scope: TrustedScope, artifact: Ref, request: PageRequest): Promise<Page<Attestation>>;
  history(scope: TrustedScope, id: Id, request: PageRequest): Promise<Page<ArtifactRevision>>;
  diff(scope: TrustedScope, id: Id, rev: Revision, compare: Revision, request: PageRequest): Promise<Page<{ key: Id; from?: Ref; to?: Ref }>>;
  create(scope: TrustedScope, input: Omit<ArtifactWrite, "expectedRev"> & { expectedRev: null; parts: PartChange[] }): Promise<ArtifactReply>;
  revise(scope: TrustedScope, input: ArtifactWrite & { parts: PartChange[] }): Promise<ArtifactReply>;
  lock(scope: TrustedScope, input: ArtifactWrite & { parts: Ref[]; role: string }): Promise<ArtifactReply<{ attestation: Attestation & { kind: "lock" } }>>;
  amend(scope: TrustedScope, input: ArtifactWrite & { lock: Ref; parts: [PartChange, ...PartChange[]]; reasonRef: Ref; relock?: boolean }): Promise<ArtifactReply>;
  sign<D extends "approve" | "decline">(scope: TrustedScope, input: ArtifactWrite & { role: string; decision: D }):
    Promise<ArtifactReply<{ attestation: Attestation & { kind: D extends "approve" ? "approval" : "decline" } }>>;
  share(scope: TrustedScope, input: ArtifactWrite & { aclRev: Revision; recipient: Id; rights: ArtifactRight[] }): Promise<ArtifactReply>;
  bind(scope: TrustedScope, input: ArtifactWrite & { bindingRev: Revision; selection: SelectionBasis & Extract<Requirement<Id>, { state: "bound" }> }): Promise<ArtifactReply>;
}

export interface ContractsApi {
  resolve(scope: TrustedScope, source: Ref): Promise<Resolution>;
  /** Omit at to discover the current revision. Null means verified absence only. */
  bindings(scope: TrustedScope, work: WorkRef, request: PageRequest): Promise<Page<Binding> & { bindingRev: Revision | null }>;
  check(scope: TrustedScope, work: WorkRef, action: ActionId, bindingRev: Revision): Promise<Check>;
  rebind(scope: TrustedScope, op: Id, expected: Revision | null, selection: Selection): Promise<ContractWrite<{ bindingRev: Revision }>>;
}

export interface Fence {
  id: Id;
  op: Id;
  index: number;
  scope: ScopeRef;
  action: ActionId;
  bindingRev: Revision;
  basis: Basis;
  grant: Ref;
  pinned: Ref[];
}

export type FenceDecision =
  | { state: "committed"; fence: Id; receipt: Receipt & { state: "committed" } }
  | { state: "aborted"; fence: Id; cause: string }
  | { state: "unresolved"; fence: Id };

/** Trusted transaction participants only. Never part of the owner's ContractsApi. */
export interface ContractFences {
  prepare(scope: TrustedScope, intent: EffectIntent, action: ActionId,
    proof: { bindingRev: Revision; decision?: Extract<FenceDecision, { state: "aborted" }> }): Promise<
    { prepared: true; fence: Fence; checks: Check[] } | { prepared: false; denied: Id; checks: Check[] }
  >;
  finish(scope: TrustedScope, op: Id, index: number, decision: FenceDecision): Promise<FenceDecision>;
  decision(scope: TrustedScope, op: Id, index: number): Promise<FenceDecision | undefined>;
}

/** Host implements one participant. At construction the harness supplies its peer
 * directly to the trusted host, which must revoke this handle when the harness closes. */
export interface ContractsPort extends ContractFences {
  connect(harness: ContractFences): void;
  registry(scope: TrustedScope): Promise<{ rev: Revision; actions: ActionId[]; roles: string[]; predicates: string[] }>;
}
