// §5.delegation. Assignment and delivery projections over Pi Durable tasks, submissions,
// signals, timers and checkpoints. A join observes existing pieces and never owns them.
import type { AgentRef } from "./common";
import type { Basis, BasisCheck, EventAck, Id, Receipt, Ref, Revision, ScopeRef, Sequence, Span, TrustedScope } from "./evidence";
import type { JobLimits } from "./harness";
import type { ReadRange, Unavailable } from "./reads";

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

export type Lifetime = "scoped" | "standing" | "job";
export type PieceState = "queued" | "running" | "waiting" | "paused" | "interrupted" | "completed" | "failed" | "cancelled" | "refused";
export type WorkChange = PieceState | "started" | "partial" | "question" | "answer" | "steer" | "correction"
  | "progress" | "delivery" | "transfer" | "join" | "detach" | "subscription" | "stale" | "effect" | "release" | "artifact";

export interface WorkEvent {
  id: Id;
  sourceStore: Id;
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
  origin: WorkRef;
  basis: Basis;
  pieces: [StartPiece, ...StartPiece[]];
  join?: Selector;
  notice?: WatchSpec;
}

export interface WaitRef {
  id: Id;
  rev: Revision;
  since: number;
}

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

export interface Join {
  id: Id;
  caller: WorkRef;
  assignment: Id;
  selector: Selector;
  pinnedPieces: Id[];
  checkpoint: Id;
  generation: Id;
  watermark: Sequence;
  state: "waiting" | "ready" | "detached" | "interrupted";
  winningEvent?: Id;
  ready: Piece[];
  pending: Piece[];
  interrupt?: Interruption;
  cycle?: WaitRef[];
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

export interface WorkPage<T = Piece> {
  asOf: Revision;
  watermark: Sequence;
  items: T[];
  next?: string;
  unavailable?: Unavailable;
}

export interface WorkSnapshot extends WorkPage {
  assignment: Id;
  origin: WorkRef;
  rev: Revision;
  status: "active" | "owed" | "blocked" | "unknown" | "stale" | "empty" | "settled";
  joins: Join[];
  subscriptions: Subscription[];
}

export interface WorkFilter {
  owner?: Id;
  session?: Id;
  origin?: WorkRef;
  state?: PieceState[];
  at?: Revision;
  limit?: number;
}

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
  start(scope: TrustedScope, start: Start): Promise<WorkReply<{ assignment: Id; rev: Revision; pieces: Piece[]; join?: Join }>>;
  read(scope: TrustedScope, id: Id, at?: Revision): Promise<WorkSnapshot | { unavailable: Unavailable }>;
  list(scope: TrustedScope, filter: WorkFilter, cursor?: string): Promise<WorkPage<WorkSnapshot>>;
  events(scope: TrustedScope, id: Id, after: Sequence, limit: number): Promise<WorkPage<WorkEvent>>;
  result(scope: TrustedScope, piece: Id, rev: Revision, range: Span): Promise<ReadRange & { provisional: boolean }>;
  check(scope: TrustedScope, id: Id, since: Sequence): Promise<WorkPage<WorkEvent>>;
  subscribe(scope: TrustedScope, command: Command, spec: WatchSpec): Promise<WorkReply<{ subscription: Subscription }>>;
  unsubscribe(scope: TrustedScope, command: Command, subscription: Id): Promise<WorkReply>;
  join(scope: TrustedScope, command: Command, selector: Selector): Promise<WorkReply<{ join: Join }>>;
  detach(scope: TrustedScope, command: Command, join: Id): Promise<WorkReply<{ join: Join }>>;
  transfer(scope: TrustedScope, command: Command, to: Id, limits: WorkLimits & { acceptance: Ref }): Promise<WorkReply>;
  steer(scope: TrustedScope, command: Command, recipient: Id, bodyRef: Ref, priority: WorkPriority): Promise<WorkReply<{ message: WorkMessage }>>;
  answer(scope: TrustedScope, command: Command, question: Ref, choice: Ref): Promise<WorkReply<{ message: WorkMessage }>>;
  cancel(scope: TrustedScope, command: Command, target: "assignment" | "piece" | "submission"): Promise<WorkReply<{ survivors: WorkRef[] }>>;
  resume(scope: TrustedScope, command: Command, cut: Ref): Promise<WorkReply>;
  retry(scope: TrustedScope, command: Command & { piece: Id }, newBasis: Basis): Promise<WorkReply<{ work: WorkRef }>>;
}

export interface WorkEdge {
  origin: WorkRef;
  target: Id;
  basis: Basis;
  recipient?: Id;
}

export type WorkAction = keyof WorkApi | "admit" | "deliver" | "effect" | "ask" | "settle" | "publishPartial";
export type WorkAuthorization =
  | { allowed: true; grant: Ref; limits: WorkLimits }
  | { allowed: false; reason: string };

export interface WorkPort {
  authorize(scope: TrustedScope, edge: WorkEdge, action: WorkAction, limits: WorkLimits): Promise<WorkAuthorization>;
  resolveRecipient(scope: TrustedScope, ref: Id): Promise<
    { resolved: true; recipient: Id; generation: Id; agent?: AgentRef } | { resolved: false; reason: string }
  >;
  checkBasis(scope: TrustedScope, basis: Basis): Promise<BasisCheck>;
  record(scope: TrustedScope, event: WorkEvent): Promise<EventAck>;
}
