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
  activeBytes: number;
  rawBytes: number;
  rawReads: number;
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
  checkpoint?: string;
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
  /** A registered seat binds each Pi phase afresh, independently of its submitting request. */
  writer?: {
    store: string;
    reporting: boolean;
    check(): void;
    absent(tx: Tx, executor: ExecutorScope): Promise<boolean>;
  };
  hold(scope: TrustedScope): Promise<HeldSeat>;
  port: WorkPort;
  now(): number;
  limits: Bounds;
  cursorKey: Uint8Array;
  // Validate the authenticated operation, origin, mandate, references and live
  // grant inside the owning fence. A read must never acquire a writer.
  preflight(scope: TrustedScope, action: WorkAction, input: unknown): Promise<boolean>;
  caller(scope: TrustedScope, action: WorkAction, input: unknown, tx?: Tx): Promise<Caller | null>;
  // Pin placement, lifetime, membership and aggregate allowance by submission.
  // A refusal leaves no reservation. No external effects inside Pi commits.
  reserve(tx: Tx, scope: TrustedScope, input: StartPiece, work: WorkRef & { piece: string },
    submission: string, basis: Basis, limits: WorkLimits, prior?: WorkRef, existing?: LegacyLink): Promise<Placement | null>;
  transfer(tx: Tx, scope: TrustedScope, dispatch: Dispatch, to: string, acceptance: Ref, limits: WorkLimits): Promise<TrustedScope | null>;
  // All of these callbacks use the supplied Pi transaction. The admission
  // callback resolves a prior receipt before submitting under the same key.
  admit(tx: Tx, dispatch: Dispatch, supervisor: TrustedScope): Promise<"admitted" | "held" | "unknown" | "refused">;
  deliver(tx: Tx, notice: Notice): Promise<"admitted" | "held" | "undeliverable">;
  stop(tx: Tx, dispatch: Dispatch, target: "submission" | "owned" | "expiry"): Promise<void>;
  // External session queue edges, read at the same cut as internal join edges.
  dependencies(tx: Tx, node: string, remaining: number): Promise<string[]>;
  range(scope: TrustedScope, ref: Ref, request: RangeRequest): Promise<ReadRange>;
}

export type Section = WorkSection["section"];
export interface Slot {
  view: PieceSummary;
  eventCount?: number;
  event?: string;
  finished?: { seq: Sequence; event: string };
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
  checkpoint: string;
  ids: string[];
  scope: TrustedScope;
  pending?: Notice[];
}

export interface State {
  summary: AssignmentSummary;
  scope: TrustedScope;
  source: string;
  owners: string[];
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
  held?: { key: string; task: TaskId; piece?: string; notice?: string; capacity?: boolean }[];
}

export type Job =
  | { type: "dispatch" | "stop" | "expire"; dispatch: Dispatch; peer: boolean }
  | { type: "notice"; scope: TrustedScope; sender?: TrustedScope; notice: Notice; tool?: TaskId; watch?: string }
  | { type: "record"; scope: TrustedScope; event: WorkEvent }
  | { type: "poke"; task: TaskId; key: string; heard?: boolean };

export function phaseAction(phase: Pick<import("./runtime").Phase, "packet" | "reporting">): WorkAction | "record" {
  const { packet, reporting } = phase;
  switch (packet?.type) {
    case "dispatch": return reporting ? "settle" : "admit";
    case "notice": return "deliver";
    case "stop": case "expire": return "cancel";
    case "record": return "record";
    default: return "effect";
  }
}

export function reporterLocator(store: string, phase: import("./runtime").Phase): import("../contract").AssignmentLocator {
  const { packet, task, assignment, key, reporting } = phase;
  return { store, task, assignment, checkpoint: key, reporting,
    action: phaseAction(phase), event: packet?.type === "record" ? packet.event : undefined,
    submission: packet && "dispatch" in packet ? packet.dispatch.executor.submission : undefined };
}

// The wire sentinel is valid only in a stored, explicitly chatless trusted
// scope. Never promote a missing property on an old or external object.
function scopeShape(v: unknown): v is TrustedScope {
  return !!v && typeof v === "object" && ["host", "principal", "grant", "user", "path", "generation", "chat"]
    .every(key => Object.hasOwn(v, key));
}
export function trusted(value: unknown): value is TrustedScope {
  return scopeShape(value) && (value.chat === undefined || typeof value.chat === "string") && !!value.path?.space;
}
function encode(value: unknown) {
  return JSON.stringify(value, (_, v) => scopeShape(v) && v.chat === undefined ? { ...v, chat: null } : v);
}
export function decode<T>(data: string): T {
  return JSON.parse(data, (_, v) => scopeShape(v) && v.chat === null ? { ...v, chat: undefined } : v);
}
export class RawLimit extends Error {}
export interface ReadSource {
  seat: Seat;
  reads: number;
  bytes: number;
  signal?: AbortSignal;
  verify: (() => Promise<boolean>)[];
}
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

export async function inputOf(tx: Tx, slot: Slot): Promise<StartPiece> {
  const material = await materials.get(tx, slot.view.id);
  if (!material) throw new Error("work_material");
  return { ...slot.input, material };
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

export async function rights(host: WorkHost, scope: TrustedScope, state: Pick<State, "scope" | "summary">, slot: AccessSlot, action: WorkAction,
  recipient?: string, basis = slot.basis) {
  if (!trusted(scope) || !trusted(state.scope) || !trusted(slot.owner) || !same(domain(scope), domain(state.scope))) return;
  if (slot.view.state === "refused" && !slot.placement && same(identity(scope), identity(slot.owner)) &&
      ["read", "details", "start", "join", "list", "events", "check", "detach"].includes(action) &&
      await host.caller(scope, action, { refusal: slot.view.id, assignment: state.summary.assignment }))
    return { grant: scope.grant, limits: slot.limits };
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
export function family<T>(name: string) {
  const token = defineDocFamily<{ data: string }, null>({
    kind: "rph.work-" + name, version: 1, scope: "session", family: true,
    initial: () => ({ data: "" }), checkpointWhen: () => true
  });
  const valueOf = (data?: string): T | undefined => data ? decode<T>(data) : undefined;
  return {
    token,
    async read(source: ReadSource, ...key: unknown[]) {
      if (source.signal?.aborted || --source.reads < 0) throw new RawLimit();
      const { seat } = source;
      const data = (await seat.harness.snapshot(token, digest(key), seat.own))?.data;
      if (data && (source.bytes -= Buffer.byteLength(data)) < 0) throw new RawLimit();
      return valueOf(data);
    },
    async get(tx: Tx, ...key: unknown[]) {
      return valueOf((await tx.doc(token, digest(key), null)).data);
    },
    async put(tx: Tx, value: T, ...key: unknown[]) {
      (await tx.doc(token, digest(key), null)).data = encode(value);
    }
  };
}

export const materials = family<Ref[]>("material");
export const checkpoints = family<{ join?: string }>("checkpoint");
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
  slots: { id: string; rev: string; state: PieceSummary["state"]; eventCount?: number }[];
  joins: { id: string; rev: string }[];
  subscriptions: { watch: Subscription; ids: string[]; reader: string }[];
}
export const latest = family<View>("view");
export const versions = family<View>("revision");
// Material and basis lists have independent addresses. History rows carry
// only the fields needed to authorize and present this exact revision.
export type AccessSlot = Pick<Slot, "view" | "owner" | "limits" | "counts" | "basis"> & {
  input: Pick<StartPiece, "target">;
  placement?: Pick<Placement, "owed">;
};
export const bases = family<Basis>("basis");
export const pieces = family<Omit<AccessSlot, "basis"> & { basisKey: string }>("piece");
export const evidence = family<{ reason?: string; receipt: Receipt; grant?: Ref; owner: string; reportTo: string;
  lifetime: WorkLimits["lifetime"]; started?: number }>("detail");
export const memos = family<{ hash: string; proof?: string; transferCheckpoint?: string; assignment: string; reply: unknown; selected?: string[] }>("receipt");
export const history = family<WorkRow[Section]>("history");
export const resultVersions = family<string>("result-rev");
export const outcomes = family<WorkRow["partials"]>("result");
export const events = family<WorkEvent>("event");
export const eventPositions = family<number>("event-position");
export const counts = family<number>("count");
export const index = family<string>("index");
export const joins = family<Waiting>("join");
export const graph = family<{ id: string; any: boolean; nodes: string[]; visited?: string[] }>("edges");
export const affected = family<{ assignment: string; join: string }[]>("dependents");
export const effects = family<Ref>("effect");
export const messageLinks = family<{ submission: string; pieceRev: string; generation: string; sender: TrustedScope; owner: TrustedScope }>("message-link");
export const replies = family<string>("reply");
export const messages = family<WorkMessage>("message");
export const late = family<{ scope: TrustedScope; cause: string; value: unknown }>("late");
export const clocks = family<{ store: string; seq: Sequence }>("clock");
export const packets = family<Job>("packet");
export const claims = family<string>("claim");
export const owners = family<ConversationId>("custody");

export function directory(scope: TrustedScope, owner?: string, session?: string, origin?: WorkOrigin) {
  return digest([domain(scope), owner, session, origin]);
}

const positions = family<number>("position");
export async function remove(tx: Tx, dir: string, value: string) {
  const pos = await positions.get(tx, dir, value);
  if (!pos) return;
  const count = (await counts.get(tx, dir))!;
  if (pos !== count) {
    const moved = (await index.get(tx, dir, count))!;
    await index.put(tx, moved, dir, pos);
    await positions.put(tx, pos, dir, moved);
  }
  await positions.put(tx, 0, dir, value);
  await counts.put(tx, count - 1, dir);
}

export async function append(tx: Tx, dir: string, value: string) {
  if (await positions.get(tx, dir, value)) return;
  const n = (await counts.get(tx, dir) ?? 0) + 1;
  await counts.put(tx, n, dir);
  await index.put(tx, value, dir, n);
  await positions.put(tx, n, dir, value);
}

export async function row<S extends Section>(tx: Tx, slot: Slot, section: S, value: WorkRow[S]) {
  const pos = (slot.counts[section] ?? 0) + 1;
  slot.counts[section] = pos;
  await history.put(tx, value, slot.view.id, section, pos);
}

export function status(state: { slots: AccessSlot[] }): AssignmentSummary["status"] {
  const active = state.slots.filter(s => !terminal(s.view.state));
  if (state.slots.some(s => s.view.freshness === "unknown")) return "unknown";
  if (state.slots.some(s => s.view.freshness !== "current")) return "stale";
  if (!active.length) return state.slots.length ? "settled" : "empty";
  if (active.some(s => s.placement?.owed)) return "owed";
  return active.some(s => ["running", "queued"].includes(s.view.state)) ? "active" : "blocked";
}
