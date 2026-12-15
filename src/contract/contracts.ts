// §5.contracts. Effective workflow data describes checks on actions. Pi Durable
// versioned documents retain definitions, part references and decisions across runs.
import type { Basis, EffectIntent, Id, Receipt, Ref, Revision, ScopeRef, Span, TrustedScope } from "./evidence";
import type { WorkflowView } from "./harness";
import type { JsonValue } from "./json";
import type { Page, PageRequest, ReadRange } from "./reads";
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

export interface Binding {
  id: Id;
  work: WorkRef;
  workflow: Ref;
  contractDigest: string;
  use: Use;
  artifact: Ref;
  scope: ScopeRef;
  basis: Basis;
  rev: Revision;
}

export interface Attestation {
  artifact: Ref;
  definition: Ref;
  scope: ScopeRef;
  by: Id;
  role: string;
  kind: "lock" | "approval";
  at: number;
  op: Id;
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

export interface Selection {
  work: WorkRef;
  workflow: Ref;
  contractDigest: string;
  use: Id;
  artifact: Ref;
  basis: Basis;
}

export type ContractWrite<T> =
  | ({ ok: true; receipt: Receipt } & T)
  | { ok: false; receipt: Receipt; status: Exclude<CheckStatus, "satisfied"> | "conflict"; checks: Check[] };

export type ArtifactReply = ContractWrite<{ revision: ArtifactRevision; affected: Binding[]; attestation?: Attestation }>;

export interface ArtifactsApi {
  list(scope: TrustedScope, request: PageRequest & { definition?: Ref }): Promise<Page<ArtifactRevision>>;
  read(scope: TrustedScope, id: Id, rev: Revision, part: Id, range: Span): Promise<ReadRange>;
  history(scope: TrustedScope, id: Id, request: PageRequest): Promise<Page<ArtifactRevision>>;
  diff(scope: TrustedScope, id: Id, rev: Revision, compare: Revision, request: PageRequest): Promise<Page<{ key: Id; from?: Ref; to?: Ref }>>;
  create(scope: TrustedScope, input: Omit<ArtifactWrite, "expectedRev"> & { expectedRev: null; parts: PartChange[] }): Promise<ArtifactReply>;
  revise(scope: TrustedScope, input: ArtifactWrite & { parts: PartChange[] }): Promise<ArtifactReply>;
  lock(scope: TrustedScope, input: ArtifactWrite & { parts: Ref[]; role: string }): Promise<ArtifactReply>;
  amend(scope: TrustedScope, input: ArtifactWrite & { lock: Ref; parts: [PartChange, ...PartChange[]]; reasonRef: Ref; relock?: boolean }): Promise<ArtifactReply>;
  sign(scope: TrustedScope, input: ArtifactWrite & { role: string; decision: "approve" | "decline" }): Promise<ArtifactReply>;
  share(scope: TrustedScope, input: ArtifactWrite & { aclRev: Revision; recipient: Id; rights: ArtifactRight[] }): Promise<ArtifactReply>;
  bind(scope: TrustedScope, input: ArtifactWrite & { selection: Selection }): Promise<ArtifactReply>;
}

export interface ContractsApi {
  resolve(scope: TrustedScope, source: Ref): Promise<Resolution>;
  check(scope: TrustedScope, work: WorkRef, action: ActionId, bindingRev: Revision): Promise<Check>;
  rebind(scope: TrustedScope, op: Id, expected: Revision, selection: Selection): Promise<ContractWrite<{ binding: Binding }>>;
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
  | { state: "committed"; fence: Id; receipt: Receipt }
  | { state: "aborted"; fence: Id; cause: string }
  | { state: "unresolved"; fence: Id };

/** Trusted transaction participants only. Never part of the owner's ContractsApi. */
export interface ContractFences {
  prepare(scope: TrustedScope, intent: EffectIntent, action: ActionId): Promise<
    { prepared: true; fence: Fence; checks: Check[] } | { prepared: false; checks: Check[] }
  >;
  finish(scope: TrustedScope, op: Id, decision: FenceDecision): Promise<FenceDecision>;
  decision(scope: TrustedScope, op: Id, index: number): Promise<FenceDecision | undefined>;
}

/** The internal service held by the authenticated commit bridge. */
export interface ProtectedContractsApi extends ContractsApi, ContractFences {}

export interface ContractsPort extends ContractFences {
  registry(scope: TrustedScope): Promise<{ rev: Revision; actions: ActionId[]; roles: string[]; predicates: string[] }>;
}
