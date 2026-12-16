// §5.revisions. Host-only producer records. These are comparisons against
// the host's own authenticated operation, never tokens a tool can present.
import type { LiveSelection } from "./environment";
import type { PartRead, RunView } from "./harness";
import type { ContractFacet } from "./contract-tools";
import type { AgentRef } from "./common";
import type { TurnRequest } from "./turn";
import type { AuthorityLease, AuthorityUse } from "./authority";
import type { Check, Fence, FenceDecision } from "./contracts";
import type { Basis, Delivery, EffectIntent, Ref, SourceMaterial, Span, TrustedChatScope, TrustedRunScope } from "./evidence";
import type { WorkRef } from "./work";
import type { JsonValue } from "./json";
import type { ToolAdmission, ToolResult, ToolTier } from "./tools";
import type { AgentOperation, CallPermission } from "./trace";

export interface ProducerPart {
  call: number;
  fallback: boolean;
  role: "system" | "assistant" | "toolResult" | "user";
  id: string;
  material: SourceMaterial;
  position: {
    entry?: number;
    message: number;
    block: number;
    part: string;
    form: Delivery["form"];
    span: Span;
    digest: string;
    sourceSpan?: Span;
    alternative?: Ref;
  };
  wire?: { path: readonly (string | number)[]; span: Span };
}

/** The original preauthorized request and the lead resolved by this turn. */
export interface ProducerTurn {
  readonly request: TurnRequest;
  readonly scope: TrustedChatScope & { turn: string };
  readonly agent: AgentRef;
  readonly run: string;
}

/** A fresh owner start. The digest covers the original [scope, start]
 * arguments using SHA-256 of UTF-8 JSON with recursively sorted keys. */
export interface ProducerJobStart {
  readonly requestDigest: string;
  readonly session: string;
  readonly run: string;
}

export interface ProducerJobAssignment {
  current(): boolean;
  enter(agent: AgentRef, bind: () => Promise<void>): Promise<void>;
  release(): void;
}

/** The writer's committed placement for one preauthorized kept job. */
export interface ProducerJob {
  readonly scope: TrustedRunScope;
  readonly agent: AgentRef;
  readonly run: string;
  readonly task: number;
  readonly conversation: number;
  readonly resumed: boolean;
}

export interface ProducerJobAdmission {
  current(): boolean;
  enter(register: () => Promise<void>): Promise<void>;
  release(): void;
}

/** The committed lead session. These positions do not authorize another operation. */
export interface ProducerLeadSession {
  readonly key: string;
  readonly incarnation: string;
  readonly conversation: number;
  readonly turnId: string;
  readonly firstEntry: number;
  /** When present, the turn above owns this standing stretch. Use its
   * conversation for the work and its session for the stretch record. */
  readonly standing?: {
    readonly key: string;
    readonly session: string;
    readonly incarnation: string;
    readonly conversation: number;
  };
}

export interface ProducerTurnAdmission {
  current(): boolean;
  /** Optional at issuance. Inside enter only, synchronously check this
   * admission and all three original leases as for separate current() calls.
   * Verify the pending turn, entered writer and its distinct record binding
   * together on every call, including each holder's lifetime. */
  currentWith?(pending: AuthorityLease, writer: AuthorityLease, bound: AuthorityLease): boolean;
  /** Bind the verified writer, producer record and directory to the opened
   * session for one call to play. Restore the previous operation on exit. */
  enter(session: ProducerLeadSession, play: () => Promise<void>): Promise<void>;
  release(): void;
}

/** Supply the ordered reference and UTF-8 SHA-256 pairs at lead admission.
 * Set rendered once during the corresponding definition attachment callback.
 * Its digest covers the returned block, its half-open UTF-16 spans locate
 * the exact pointer representations within it, in issuance order. */
export interface ProducerBriefing {
  origin: "given";
  name: string;
  pointers: readonly { source: Ref; digest: string }[];
  rendered?: { digest: string; spans: readonly Span[] };
}

/** Compare only inside the current authorization. The first request's
 * given item starts at from in the user message. A response says nothing
 * about comprehension. Unknown wire stages include scripted requests. */
export interface ProducerBriefingReceipt extends ProducerBriefing {
  rendered: NonNullable<ProducerBriefing["rendered"]>;
  scope: TrustedRunScope;
  lead: ProducerLeadSession;
  recipient: AgentRef;
  role: "stretch";
  stretch: string;
  run: string;
  conversation: number;
  request: string;
  call: number;
  entry: number;
  contribution: number;
  message: number;
  messageRole: "user";
  block: 0;
  from: number;
  form: "pointer";
  status: "request-visible";
  transport: "unknown" | "transport";
  response: "unknown" | "response";
}

export interface ProducerRecord {
  /** Required for a lead admitted by turn. */
  lead?: ProducerLeadSession;
  briefing?: ProducerBriefing;
  session: string;
  role: AgentOperation;
  withdrawn: readonly string[];
  parts: readonly ProducerPart[];
  proofs?: readonly Ref[];
}

export interface ProducerCall {
  name: string;
  tier: ToolTier;
  from: "rph" | "host" | "owner";
  requiredRight?: string;
  switchable?: import("./switches").Switchable;
  args: JsonValue;
  gateArgs?: JsonValue;
  op: string;
  invocation: string;
  parent?: string;
  permission?: CallPermission;
  permissions?: Readonly<Record<string, CallPermission>>;
  right?: string;
  actions?: readonly string[];
}

export interface ProducerPlan {
  approvals: Ref[];
  units: { action: string; target: Ref; kind: string; resolved: JsonValue;
    consentRef?: Ref; bindingRev?: string; local?: boolean }[];
}

type Effect = Extract<AuthorityUse, { kind: "effect" }>;
/** Host comparison for write_reply. Hashes are SHA-256 of recursively
 * key-sorted UTF-8 JSON, except template.hash which covers the file bytes.
 * Render the reviewed template with explicit permitted fields via PartsApi. */
export interface SpeechReply {
  admission: string;
  target: string;
  window: Ref;
  template: (Pick<PartRead, "path" | "level"> & { hash: string }) | null;
  fields: string;
  content: string;
}

export type SpeechLocator = { run: string; agent: string; call: string; op: string };
export interface SpeechMaterial {
  target: string;
  address?: string;
  window?: string;
  membershipRev?: string;
  attachments: readonly { name: string; digest: string }[];
  input: string;
  content?: string;
  waits?: boolean;
  onBehalfOf?: string;
  listening?: true;
  terminal?: { to: string; status: string; content: string; reason?: string; back: boolean };
  stretch?: string;
}

export interface SpeechHolder {
  scope: TrustedRunScope;
  member: LiveSelection;
  root: string;
  store: string;
  checkpoint: string;
  what: RunView["what"];
  scan: number;
  work: WorkRef;
  basis: Basis;
  record: Ref;
  destination?: Ref;
  expires?: number;
  current(): boolean;
  /** Independently reviewed before a protected standing writer can receive the brief. */
  reply?: SpeechReply;
  approve(material: SpeechMaterial): boolean;
}

export interface SpeechProducer {
  select(locator: SpeechLocator): SpeechHolder | undefined;
}

export interface ProducerPort {
  /** Before Answer, hold an evidence.record turn target for the assignment,
   * session and attempt, with id = turn, rev = generation and digest = SHA-256
   * of UTF-8 JSON [request] with object keys sorted recursively. Enter the
   * same target at rev = run under the enrolled lead, adding run and decimal
   * conversation to the work. Keep both grants current until release. */
  turn?(input: ProducerTurn, signal: AbortSignal): Promise<ProducerTurnAdmission | undefined>;
  /** With job, assign an independently authenticated start exactly once
   * to these new identities. Enter the assigned operation before acquire. */
  assignJob?(input: ProducerJobStart, signal: AbortSignal): Promise<ProducerJobAssignment | undefined>;
  /** Enter the same evidence.record job assignment with the committed decimal
   * conversation for one registration. Keep its captures live until release. */
  job?(input: ProducerJob, signal: AbortSignal): Promise<ProducerJobAdmission | undefined>;
  /** Host-only registration for protected window and artifact operations. */
  readonly contractTools?: ContractFacet;
  /** Host-only selection of the authenticated speaker for an admitted operation. */
  speech?: SpeechProducer;
  /** Capture at runner construction. Restore only the authenticated operation
   * for the lifetime of its pin, even across a scheduler callback. */
  capture(): (<T>(run: () => Promise<T>) => Promise<T>) | undefined;
  field?(name: string): boolean;
  record(): ProducerRecord | undefined;
  /** Resolve against the current actor, effective action and exact destination.
   * Repeated immediately before dispatch, with the original admission.
   * The private Pi digests are comparisons only and confer no authority. */
  authorize(call: ProducerCall, admission?: ToolAdmission, proof?: {
    identity: string; argsDigest: string; call?: string; briefing?: ProducerBriefingReceipt;
  }): Promise<ProducerPlan | undefined>;
  recover<T>(op: string, index: number, run: () => Promise<T>): Promise<T>;
  effect?<T>(use: Effect, run: () => Promise<T>): Promise<T>;
  prepare?(): Promise<{ prepared: true; fence: Fence; checks: Check[] } | { prepared: false; checks: Check[] }>;
  refused?(id: string): Promise<boolean>;
  reconcile?(intent: EffectIntent, action: string, fence: string, mode: "cancel" | "recover"): Promise<FenceDecision>;
  aborted?(intent: EffectIntent): Promise<boolean>;
  replay?(admission: ToolAdmission, receipts: NonNullable<ToolResult["receipts"]>): Promise<ToolResult>;
}
