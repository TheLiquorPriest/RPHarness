// §5.delegation. Pi Durable session documents keep bounded active assignments and
// independently addressed history rows. Only a writer acquires document drafts.
import { createHash, randomUUID } from "node:crypto";
import { defineDocFamily, type Tx, type TaskId, type ConversationId, type SubmissionId } from "@earendil-works/pi-durable";
import type { Seat } from "../durable/seat";
import type { HeldSeat } from "../durable/seats";
import type { Basis, Ref, Sequence, TrustedScope, Receipt } from "../contract/evidence";
import type { RangeRequest, ReadRange } from "../contract/reads";
import type { ExecutorScope } from "../contract/executor";
import type {
  AssignmentSummary, Join, PieceSummary, WorkAction, WorkEvent, WorkLimits, WorkMessage, WorkPort,
  WorkRef, WorkRow, WorkSection, StartPiece, Subscription, WorkOrigin, WorkPriority
} from "../contract/work";

export interface Bounds {
  pieces: number;
  observers: number;
  graph: number;
  rows: number;
  bytes: number;
  scan: number;
  inputBytes: number;
  minCheckMs: number;
  maxCheckMs: number;
  retryMs: number;
}

// Only the authenticated adapter binds execution, custody and queue identity.
// A checkpoint identifies the calling invocation, independent of its command id.
export interface Caller {
  checkpoint: string;
  node: string;
  work?: WorkRef;
  tool?: TaskId;
  /** Independently verified owner mandate for this exact control. */
  control?: boolean;
  session: string;
}

export interface Placement {
  executor: ExecutorScope;
  node: string;
  peer: boolean;
  owed: boolean;
  expires?: number;
}

export interface Dispatch {
  executor: ExecutorScope;
  limits: WorkLimits;
  basis: Basis;
  input: StartPiece;
  supervisor: string;
  grant: Ref;
  cut?: Ref;
  prior?: WorkRef;
}

export interface Notice {
  id: string;
  recipient: string;
  generation: string;
  event: WorkEvent;
  mode: "interrupt" | "wake" | "join";
  priority: WorkPriority;
  covered: string[];
  join?: Join;
  message?: WorkMessage;
}

// Supplied only by the storage adapter after authenticating an existing
// submission and its custodian. No legacy record is guessed from a name.
export interface LegacyLink {
  conversation: ConversationId;
  submission: SubmissionId;
  request: string;
  reporter?: TaskId;
  wait?: WorkRow["waits"];
  result?: Ref;
  job?: string;
}

export interface WorkHost {
  hold(scope: TrustedScope): Promise<HeldSeat>;
  port: WorkPort;
  now(): number;
  limits: Bounds;
  cursorKey: Uint8Array;
  // Validate the authenticated operation, origin, mandate, references and live
  // grant inside the owning fence. A read must never acquire a writer.
  caller(scope: TrustedScope, action: WorkAction, input: unknown, tx?: Tx): Promise<Caller | null>;
  // Pin placement, lifetime, membership and aggregate allowance by submission.
  // A refusal leaves no reservation. No external effects inside Pi commits.
  reserve(tx: Tx, scope: TrustedScope, input: StartPiece, work: WorkRef & { piece: string },
    submission: string, basis: Basis, limits: WorkLimits, prior?: WorkRef, existing?: LegacyLink): Promise<Placement | null>;
  transfer(tx: Tx, scope: TrustedScope, dispatch: Dispatch, to: string, acceptance: Ref, limits: WorkLimits): Promise<TrustedScope | null>;
  // All of these callbacks use the supplied Pi transaction. The admission
  // callback resolves a prior receipt before submitting under the same key.
  admit(tx: Tx, dispatch: Dispatch): Promise<"admitted" | "held" | "unknown" | "refused">;
  deliver(tx: Tx, notice: Notice): Promise<"admitted" | "held" | "undeliverable">;
  stop(tx: Tx, dispatch: Dispatch, target: "submission" | "owned" | "expiry"): Promise<void>;
  // External session queue edges, read at the same cut as internal join edges.
  dependencies(tx: Tx, node: string, remaining: number): Promise<string[]>;
  range(scope: TrustedScope, ref: Ref, request: RangeRequest): Promise<ReadRange>;
}

export type Section = WorkSection["section"];
export interface Slot {
  view: PieceSummary;
  event?: string;
  input: StartPiece;
  owner: TrustedScope;
  limits: WorkLimits;
  basis: Basis;
  grant?: Ref;
  placement?: Placement;
  open?: WorkMessage;
  cut?: Ref;
  prior?: WorkRef;
  existing?: LegacyLink;
  receipt: Receipt;
  reason?: string;
  counts: Partial<Record<Section, number>>;
  children: string[];
  reported?: string;
  started?: number;
  beforePause?: PieceSummary["state"];
}

export interface Waiting {
  join: Join;
  ids: string[];
  positions: View["slots"];
  caller: Caller;
  scope: TrustedScope;
  after?: Sequence;
}

export interface Follow {
  watch: Subscription;
  scope: TrustedScope;
  pending?: Notice[];
}

export interface State {
  summary: AssignmentSummary;
  scope: TrustedScope;
  source: string;
  owner: string;
  session: string;
  slots: Slot[];
  joins: Waiting[];
  follows: Follow[];
  high: Sequence;
  events: number;
  joinCount: number;
  task?: TaskId;
  wake?: string;
  due?: number;
  stopped?: boolean;
}

export type Job =
  | { type: "dispatch" | "stop" | "expire"; dispatch: Dispatch; peer: boolean }
  | { type: "notice"; scope: TrustedScope; notice: Notice; tool?: TaskId; watch?: string }
  | { type: "record"; scope: TrustedScope; event: WorkEvent }
  | { type: "poke"; task: TaskId; key: string };

export const id = randomUUID;
export const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest("hex");
}

export const same = (a: unknown, b: unknown) => digest([a]) === digest([b]);
export const seq = (n: number | bigint): Sequence => `${BigInt(n)}`;
export const terminal = (s: PieceSummary["state"]) => ["completed", "failed", "cancelled", "refused"].includes(s);
export function domain(s: TrustedScope) {
  return [s.host, s.user, s.chat ?? null, s.path.space, s.path.branch, s.path.epoch, s.path.reality ?? null];
}
export function identity(s: TrustedScope) {
  return [...domain(s), s.principal, s.grant, s.generation, s.path];
}

export function detail(scope: TrustedScope, kind: string, key: string, rev: string, data: unknown): Ref {
  return { space: scope.path.space, kind, id: key, rev, digest: digest(data) };
}

export function receipt(op: string, attempt: string, sequence: Sequence, cause?: string, index = 0): Receipt {
  return { op, index, attempt, state: cause ? "refused" : "committed", changes: [], prior: [],
    resultRefs: [], seq: sequence, ...(cause ? { cause } : {}) };
}

export function dispatch(slot: Slot): Dispatch {
  return { executor: slot.placement!.executor, limits: slot.limits, basis: slot.basis, grant: slot.grant!,
    input: { ...slot.input, ...slot.limits }, supervisor: slot.owner.principal, cut: slot.cut, prior: slot.prior };
}

export function narrow(request: WorkLimits, ...ceilings: WorkLimits[]): WorkLimits | undefined {
  const rights = new Set(request.rightsLimit);
  const budget: WorkLimits["budgetLimit"] = {};
  for (const limit of [request, ...ceilings]) {
    if (request.lifetime !== limit.lifetime) return;
    for (const right of rights) if (!limit.rightsLimit.includes(right)) rights.delete(right);
    for (const [key, n] of Object.entries(limit.budgetLimit)) {
      if (!Number.isFinite(n) || n < 0) return;
      const k = key as keyof typeof budget;
      budget[k] = Math.min(budget[k] ?? n, n);
    }
  }
  return { lifetime: request.lifetime, rightsLimit: [...rights], budgetLimit: budget };
}

export async function rights(host: WorkHost, scope: TrustedScope, state: Pick<State, "scope" | "summary">, slot: Slot, action: WorkAction,
  recipient?: string, basis = slot.basis) {
  if (!same(domain(scope), domain(state.scope))) return;
  const auth = await host.port.authorize(scope, {
    origin: state.summary.origin, target: slot.input.target, basis, recipient,
    submission: slot.view.current ?? undefined
  }, action, slot.limits);
  if (!auth.allowed) return;
  const limits = narrow(slot.limits, auth.limits);
  if (!limits) return;
  return { grant: auth.grant, limits };
}

export function locate(state: State, piece: string) {
  return state.slots.find(s => s.view.id === piece);
}

// Keep the serialized value detached from Pi's tracked drafts, including for a
// second acquisition of a document in the same transaction.
function family<T>(name: string) {
  const token = defineDocFamily<{ data: string }, null>({
    kind: "rph.work-" + name, version: 1, scope: "session", family: true,
    initial: () => ({ data: "" }), checkpointWhen: () => true
  });
  const decode = (data?: string): T | undefined => data ? JSON.parse(data) : undefined;
  return {
    token,
    async read(seat: Seat, ...key: unknown[]) {
      return decode((await seat.harness.snapshot(token, digest(key), seat.own))?.data);
    },
    async get(tx: Tx, ...key: unknown[]) {
      return decode((await tx.doc(token, digest(key), null)).data);
    },
    async put(tx: Tx, value: T, ...key: unknown[]) {
      (await tx.doc(token, digest(key), null)).data = JSON.stringify(value);
    }
  };
}

export const attempts = family<ExecutorScope>("executor");
export const heads = family<State>("assignment");
// Immutable projections contain only position keys. A page never reads the
// mutable assignment, its full selections, material lists or sibling attempts.
export interface View {
  summary: AssignmentSummary;
  scope: TrustedScope;
  source: string;
  high: Sequence;
  events: number;
  joinCount: number;
  slots: { id: string; rev: string; state: PieceSummary["state"] }[];
  joins: { id: string; rev: string }[];
  subscriptions: Subscription[];
}
export const latest = family<View>("view");
export const versions = family<View>("revision");
export const pieces = family<Slot>("piece");
export const evidence = family<{ reason?: string; receipt: Receipt; grant?: Ref; owner: string; reportTo: string;
  lifetime: WorkLimits["lifetime"]; started?: number }>("detail");
export const memos = family<{ hash: string; assignment: string; reply: unknown }>("receipt");
export const history = family<WorkRow[Section]>("history");
export const resultVersions = family<string>("result-rev");
export const outcomes = family<WorkRow["partials"]>("result");
export const events = family<WorkEvent>("event");
export const counts = family<number>("count");
export const index = family<string>("index");
export const joins = family<Waiting>("join");
export const graph = family<{ id: string; any: boolean; nodes: string[] }>("edges");
export const effects = family<Ref>("effect");
export const messageLinks = family<string>("message-link");
export const messages = family<WorkMessage>("message");
export const late = family<{ scope: TrustedScope; cause: string; value: unknown }>("late");
export const clocks = family<{ store: string; seq: Sequence; projection?: string }>("clock");
export const packets = family<Job>("packet");
export const claims = family<string>("claim");
export const owners = family<ConversationId>("custody");

export function directory(scope: TrustedScope, owner?: string, session?: string, origin?: WorkOrigin) {
  return digest([domain(scope), owner, session, origin]);
}

export async function append(tx: Tx, dir: string, value: string) {
  const n = (await counts.get(tx, dir) ?? 0) + 1;
  await counts.put(tx, n, dir);
  await index.put(tx, value, dir, n);
}

export async function row<S extends Section>(tx: Tx, slot: Slot, section: S, value: WorkRow[S]) {
  const pos = (slot.counts[section] ?? 0) + 1;
  slot.counts[section] = pos;
  await history.put(tx, value, slot.view.id, section, pos);
}

export function status(state: State): AssignmentSummary["status"] {
  const active = state.slots.filter(s => !terminal(s.view.state));
  if (state.slots.some(s => s.view.freshness === "unknown")) return "unknown";
  if (state.slots.some(s => s.view.freshness !== "current")) return "stale";
  if (!active.length) return state.slots.length ? "settled" : "empty";
  if (active.some(s => s.placement?.owed)) return "owed";
  return active.some(s => ["running", "queued"].includes(s.view.state)) ? "active" : "blocked";
}
