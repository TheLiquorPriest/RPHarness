// §5.delegation. Assignment and delivery projections over Pi Durable tasks, submissions,
// signals, timers and checkpoints. A join observes existing pieces and never owns them.
import type { AuthorityUse } from "./authority";
import type { AgentRef, RunScope } from "./common";
import type { Basis, BasisCheck, EventAck, Id, Receipt, Ref, Revision, ScopeRef, Sequence, SourceMaterial, TrustedRunScope, TrustedScope } from "./evidence";
import type { JobLimits } from "./harness";
import type { Page, PageRequest, RangeRequest, ReadRange, Unavailable } from "./reads";

export interface WorkRef {
  assignment: Id;
  piece?: Id;
  attempt: Id;
  parentPiece?: Id;
  run?: Id;
  conversation?: Id;
  job?: Id;
  session?: Id;
  talk?: Id;
}

/** A first assignment cites an authenticated root request, never a made-up parent. */
export type WorkOrigin = WorkRef | { root: Ref; assignment?: never; attempt?: never };
export interface SubmissionTarget {
  piece: Id;
  attempt: Id;
  submission: Id;
  generation: Id;
}

export type Lifetime = "scoped" | "standing" | "job";
export type PieceState = "queued" | "running" | "waiting" | "paused" | "interrupted" | "completed" | "failed" | "cancelled" | "refused";
export type WorkChange = PieceState | "started" | "partial" | "question" | "answer" | "steer" | "correction"
  | "progress" | "delivery" | "transfer" | "join" | "detach" | "subscription" | "stale" | "effect" | "release" | "artifact";

export interface WorkEvent {
  id: Id;
  sourceStore: Id;
  generation: Id;
  seq: Sequence;
  scope: ScopeRef;
  work: WorkRef;
  kind: WorkChange;
  causeId?: Id;
  at: number;
  audience: Id[];
  rev: Revision;
  payloadRef?: Ref;
}

export type Selector = { after?: Sequence; until?: number } & (
  | { kind: "one"; pieces: [Id] }
  | { kind: "named"; pieces: [Id, ...Id[]] }
  | { kind: "any" | "all"; pieces?: [Id, ...Id[]] }
);

/** Resolve these slots to pinned piece ids atomically with creation. */
export type InitialSelector = { until?: number } & (
  | { kind: "one"; slots: [number] }
  | { kind: "named"; slots: [number, ...number[]] }
  | { kind: "any" | "all"; slots?: [number, ...number[]] }
);

export interface WatchSpec {
  changes: WorkChange[];
  checkEveryMs?: number;
  recipient: Id;
  mode: "passive" | "interrupt" | "wake";
}

export interface Subscription extends WatchSpec {
  id: Id;
  generation: Id;
  lastSeen: Sequence;
  nextDue?: number;
  rev: Revision;
}

export interface WorkLimits {
  /** Ceilings only. Resolve the actual grant again at each use. */
  rightsLimit: string[];
  budgetLimit: JobLimits & { cost?: number; depth?: number; atOnce?: number };
  lifetime: Lifetime;
}

export interface StartPiece extends WorkLimits {
  slot: number;
  target: Id;
  briefRef: Ref;
  material: Ref[];
  reportTo: Id;
}

export interface Start {
  op: Id;
  origin: WorkOrigin;
  basis: Basis;
  pieces: [StartPiece, ...StartPiece[]];
  join?: InitialSelector;
  notice?: WatchSpec;
}

export interface WaitRef {
  id: Id;
  rev: Revision;
  since: number;
}

/** Internal durable shape. Interactive reads use compact summaries and pinned pages. */
export interface Piece {
  id: Id;
  assignment: Id;
  slot: number;
  parentPiece?: Id;
  owner: Id;
  supervisor: Id;
  executor: Id | null;
  reportTo: Id;
  grantRef: Ref | null;
  basis: Basis;
  lifetime: Lifetime;
  rev: Revision;
  state: PieceState;
  reason?: string;
  attempts: WorkRef[];
  started?: number;
  changed: number;
  /** Immutable provisional versions, never terminal evidence. */
  partials: Ref[];
  result?: Ref;
  waits: WaitRef[];
  questionRefs: Ref[];
  effectRefs: Ref[];
  freshness: "current" | "stale" | "off-path" | "unknown";
  deliveryRefs: Ref[];
  lastSeq: Sequence;
  receipt: Receipt;
}

export type Interruption = "question" | "failure" | "urgent" | "input" | "stale" | "pause" | "stop"
  | "cancel" | "deadline" | "cycle" | "revoked" | "unavailable";

/** Only a reference to the full selection and cycle is carried in the summary. */
export interface Join {
  id: Id;
  caller: WorkRef;
  assignment: Id;
  rev: Revision;
  selector: Selector["kind"];
  detail: Ref;
  checkpoint: Id;
  generation: Id;
  watermark: Sequence;
  state: "waiting" | "ready" | "detached" | "interrupted";
  winningEvent?: Id;
  ready: number;
  pending: number;
  interrupt?: Interruption;
  cycle?: Ref;
  deadline?: number;
}

export interface Command {
  op: Id;
  expectedRev: Revision;
  assignment: Id;
  piece?: Id;
  generation?: Id;
  reasonRef?: Ref;
}

export type CancelCommand = Command & (
  | { target: "assignment"; piece?: never; submission?: never }
  | { target: "piece"; piece: Id; submission?: never }
  | ({ target: "submission" } & SubmissionTarget)
);

export interface ResultTarget {
  work: WorkRef & { piece: Id };
  result: Ref;
  provisional: boolean;
}

export interface PieceSummary extends Pick<Piece, "id" | "assignment" | "slot" | "rev" | "state" | "changed" | "freshness" | "lastSeq"> {
  detail: Ref;
  current: SubmissionTarget | null;
  result?: ResultTarget;
  latestPartial?: ResultTarget;
}

/** Watermark is the source event cut. Through is the last scanned index position.
 * The opaque next cursor also retains ties and membership for non-event indexes. */
export type WorkPage<T = PieceSummary> = Page<T, Sequence> & { sourceStore: Id; watermark: Sequence };
/** Event audiences may be large or private. Only the scoped detail may expose them. */
export type WorkEventSummary = Omit<WorkEvent, "audience"> & { detail: Ref };
export type WorkRequest = Pick<PageRequest, "cursor" | "limit" | "bytes" | "scan" | "signal">;

export interface AssignmentSummary {
  assignment: Id;
  origin: WorkOrigin;
  rev: Revision;
  status: "active" | "owed" | "blocked" | "unknown" | "stale" | "empty" | "settled";
}

export type WorkSnapshot = AssignmentSummary & WorkPage;

export interface WorkFilter extends WorkRequest {
  owner?: Id;
  session?: Id;
  origin?: WorkOrigin;
  state?: PieceState[];
  at?: Revision;
}

export type WorkSection = { assignment: Id; rev: Revision } & (
  | { section: "joins" | "subscriptions" }
  | { section: "ready" | "pending"; join: Id; joinRev: Revision }
  | { section: "attempts" | "waits" | "partials" | "questions" | "effects" | "deliveries"; piece: Id; pieceRev: Revision }
);

export type WorkRow = {
  joins: Join;
  subscriptions: Subscription;
  ready: PieceSummary;
  pending: PieceSummary;
  attempts: WorkRef & { submission?: SubmissionTarget };
  waits: WaitRef;
  partials: ResultTarget;
  questions: Ref;
  effects: Ref;
  deliveries: Ref;
};

export type WorkPriority = "urgent" | "normal";
export interface WorkMessage {
  id: Id;
  request: Id;
  replyTo?: Id;
  from: Id;
  recipient: Id;
  kind: "question" | "progress" | "correction" | "answer" | "failure" | "steer";
  bodyRef: Ref;
  priority: WorkPriority;
  rev: Revision;
  scope: ScopeRef;
  seq: Sequence;
  state: "queued" | "admitted" | "sent" | "acknowledged" | "superseded" | "rejected" | "undeliverable";
  receipt: Receipt;
}

export type WorkReply<T = object> =
  | ({ ok: true; receipt: Receipt } & T)
  | { ok: false; receipt: Receipt; cause: string; cycle?: WaitRef[] };

export interface WorkApi {
  /** Continue the first piece page via read at the returned assignment revision. */
  start(scope: TrustedScope, start: Start): Promise<WorkReply<{ assignment: Id; rev: Revision; pieces: WorkPage; join?: Join }>>;
  read(scope: TrustedScope, id: Id, at?: Revision, request?: WorkRequest): Promise<WorkSnapshot | { unavailable: Unavailable }>;
  list(scope: TrustedScope, filter: WorkFilter): Promise<WorkPage<AssignmentSummary>>;
  details<S extends WorkSection>(scope: TrustedScope, section: S, request: WorkRequest): Promise<WorkPage<WorkRow[S["section"]]>>;
  events(scope: TrustedScope, id: Id, after: Sequence, request: WorkRequest): Promise<WorkPage<WorkEventSummary>>;
  result(scope: TrustedScope, target: Pick<ResultTarget, "work" | "result">, range: RangeRequest): Promise<ReadRange & ResultTarget>;
  check(scope: TrustedScope, id: Id, since: Sequence, request?: WorkRequest): Promise<WorkPage<WorkEventSummary>>;
  subscribe(scope: TrustedScope, command: Command, spec: WatchSpec): Promise<WorkReply<{ subscription: Subscription }>>;
  unsubscribe(scope: TrustedScope, command: Command, subscription: Id): Promise<WorkReply>;
  join(scope: TrustedScope, command: Command, selector: Selector): Promise<WorkReply<{ join: Join }>>;
  detach(scope: TrustedScope, command: Command, join: Id): Promise<WorkReply<{ join: Join }>>;
  transfer(scope: TrustedScope, command: Command, to: Id, limits: WorkLimits & { acceptance: Ref }): Promise<WorkReply>;
  steer(scope: TrustedScope, command: Command, recipient: Id, bodyRef: Ref, priority: WorkPriority): Promise<WorkReply<{ message: WorkMessage }>>;
  answer(scope: TrustedScope, command: Command, question: Ref, choice: Ref): Promise<WorkReply<{ message: WorkMessage }>>;
  cancel(scope: TrustedScope, command: CancelCommand): Promise<WorkReply<{ survivors: WorkRef[] }>>;
  resume(scope: TrustedScope, command: Command, cut: Ref): Promise<WorkReply>;
  retry(scope: TrustedScope, command: Command & { piece: Id }, newBasis: Basis): Promise<WorkReply<{ work: WorkRef }>>;
}

export interface WorkEdge {
  origin: WorkOrigin;
  submission?: SubmissionTarget;
  target: Id;
  basis: Basis;
  recipient?: Id;
}

export type WorkAction = keyof WorkApi | "admit" | "deliver" | "effect" | "ask" | "settle" | "publishPartial";
export type WorkAuthorization =
  | { allowed: true; grant: Ref; limits: WorkLimits }
  | { allowed: false; reason: string };

/** Comparison values only. The host resolves the authenticated physical
 * writer, enrollment and original checkpoint independently of this locator.
 * A placed input names the original reporter and the generation taking it up. */
export interface AssignmentLocator {
  store: Id;
  assignment: Id;
  task: number;
  checkpoint: Id;
  reporting: boolean;
  action: WorkAction | "record";
  event?: WorkEvent;
  submission?: Id;
  conversation?: number;
  input?: number;
  generationTask?: number;
}

export interface AssignmentMember {
  agent?: AgentRef;
  run?: Id;
  scope: TrustedRunScope;
  custody: Ref;
  limits: WorkLimits;
  expires: number;
  peer: boolean;
  owed: boolean;
  key: Id;
  node: Id;
  conversation: number;
  supervisor: TrustedRunScope;
  parent: number;
}

/** Immutable comparisons for one admitted launch. The slot is the requested piece index. */
export interface AssignmentChild {
  readonly scope: Readonly<RunScope>;
  readonly run: string;
  readonly parent: number;
  readonly call: string;
  readonly task: number;
  readonly slot: number;
  readonly agent: Readonly<AgentRef>;
  readonly session: string;
  readonly role: "sub" | "task";
  readonly conversation: number;
  readonly kept: boolean;
  readonly fork: boolean;
}

/** Host facts for assignments. No writer, executor or transaction crosses
 * this boundary. Retain and revalidate custody through the callback, including
 * when resolving a secondary subject or a producer after a restart. */
export interface AssignmentAuthority {
  /** Enter the independently enrolled child producer for one capture. */
  child?(facts: AssignmentChild, capture: () => void): Promise<void>;
  /** Observation only. All commands and placements still require their own custody. */
  saved?(facts: AssignmentChild): Promise<void>;
  writer(owner: { user: Id; chat: Id | undefined; session: Id }, file: string): Promise<{ store: Id; retryMs: number } | undefined>;
  request(): Extract<AuthorityUse, { kind: "work" }> | undefined;
  producer<T>(locator: AssignmentLocator, run: (scope: TrustedRunScope, use: AuthorityUse) => Promise<T>): Promise<T>;
  edge<T>(scope: TrustedScope, action: WorkAction, run: () => Promise<T>): Promise<T>;
  invocation(scope: TrustedScope, action: WorkAction, input: unknown, writing: boolean):
    Promise<{ node: Id; task?: number; control?: boolean } | undefined>;
  member(actor: Id, by?: "node"): Promise<AssignmentMember | undefined>;
  material(recipient: Id, refs: Ref[], bytes: number): Promise<{ source: SourceMaterial; name: string; text: string }[] | undefined>;
}

export interface WorkPort {
  assignments?: AssignmentAuthority;
  authorize(scope: TrustedScope, edge: WorkEdge, action: WorkAction, limits: WorkLimits): Promise<WorkAuthorization>;
  resolveRecipient(scope: TrustedScope, ref: Id): Promise<
    { resolved: true; recipient: Id; generation: Id; agent?: AgentRef } | { resolved: false; reason: string }
  >;
  checkBasis(scope: TrustedScope, basis: Basis): Promise<BasisCheck>;
  record(scope: TrustedScope, event: WorkEvent): Promise<EventAck>;
}
