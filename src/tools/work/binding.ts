// §5.delegation, §5.delivery. A private registration binds a Pi invocation to
// its authenticated service. These projections grant no authority of their own.
import type { SignalToken, TaskId, Tx } from "@earendil-works/pi-durable";
import { equal } from "@earendil-works/pi-schema";
import type {
  AgentRef, Join, OwnerScope, Receipt, Ref, ResultTarget, SourceMaterial, ToolAdmission, TrustedScope,
  WorkApi, WorkLimits, WorkMessage,
} from "../../contract";
import type { LoopToolCtx } from "../../loop/types";
import type { ToolText, Words } from "../kit";
import type { Request } from "./inputs";

type Reads = Pick<WorkApi, "list" | "read" | "details" | "events" | "check" | "result">;
export type Writes = Omit<WorkApi, keyof Reads | "start">;
export type Continuation = Join | { state: "interrupted"; rev: string; interrupt: "revoked" };
export interface WorkService {
  work: Reads;
  inTransaction(tx: Tx): { writes: Writes };
  continuation(tx: Tx, scope: TrustedScope, assignment: string, join: string): Promise<Continuation>;
  pieceDetail(scope: TrustedScope, assignment: string, ref: Ref): Promise<{ receipt: Receipt } | undefined>;
  messageDetail(scope: TrustedScope, assignment: string, piece: string, ref: Ref): Promise<WorkMessage | undefined>;
}

// Never serialize an internal Ref, arbitrary cursor body or private WorkRef to a tool.
// Seal and resolve under the same reader, grant, generation and path across requests.
type PieceKey = { assignment: string; piece: string; rev: string };
export type Handle =
  | { kind: "cursor"; cursor: string }
  | { kind: "park"; receipt: Receipt; assignment: string; join: string; task: TaskId; invocation: string }
  | { kind: "result"; target: ResultTarget }
  | ({ kind: "question"; question: Ref } & PieceKey);

export type WorkCall = Request & Pick<LoopToolCtx, "agent" | "callId" | "run" | "signal"> & {
  admission: ToolAdmission;
  resuming: boolean;
  task?: TaskId;
  parent?: NonNullable<LoopToolCtx["pi"]>["api"]["parent"];
};

export type Access = (
  | { kind: "observe" }
  | { kind: "continuation" } // only the proven, redacted end of an existing park
  | { kind: "supervise" }
  | { kind: "control"; intent: OwnerScope["intent"] }
) & { waiter?: { task: TaskId; checkpoint: string } };

export interface WorkBinding {
  service: WorkService;
  // Recheck the exact invocation, parent, role, reach, current grant, attempt,
  // arguments, payload rights and any independent mandate at each boundary.
  authorize(phase: "admit" | "return" | "write", tx?: Tx): Promise<Access | undefined>;
  // A mounted destination closes the producer unit in the assignment writer.
  record?(tx: Tx, receipt: Receipt): Promise<Receipt>;
  seal(value: Handle): string;
  open(handle: string): Handle | undefined;
  // Only authorized, bounded excerpts, never the contents of a private queue.
  inspect(kind: "question" | "delivery", key: PieceKey, ref: Ref, bytes: number): Promise<{
    source: SourceMaterial; text: string;
  } | undefined>;
  // Bind the active child, or its authorized parent, from the exact piece.
  // Reuse the admitted operation's original material on a replay.
  steer(tx: Tx): Promise<{ recipient: string; body: Ref } | undefined>;
  // Check the actual question, addressee and decision rights inside the writer.
  answer(tx: Tx, question: Ref): Promise<Ref | undefined>;
  transfer(tx: Tx): Promise<{ recipient: string; limits: WorkLimits & { acceptance: Ref } } | undefined>;
  cut(tx: Tx): Promise<Ref | undefined>;
}

export interface WorkToolDeps {
  texts: ReadonlyMap<string, ToolText>;
  words(agent: AgentRef): Promise<Words>;
  host: string;
  limits: { rows: number; scan: number; bytes: number; inputBytes: number };
  joined: SignalToken<{ rev: string }>;
  // Registration itself never admits work. This lookup must be read-only.
  bind(call: WorkCall): Promise<WorkBinding | undefined>;
  // Only classify a known service refusal after the Pi commit has rolled back.
  refusal(error: unknown): string | undefined;
}

export interface ScopedWorkTools extends Omit<WorkToolDeps, "limits" | "bind"> {
  within<T>(call: WorkCall, run: (binding: WorkBinding, limits: WorkToolDeps["limits"]) => Promise<T>): Promise<T>;
}

export class Forbidden extends Error {}
export class Unavailable extends Error {}

// WorkReply.cause can also come from a host. Keep private diagnostics out.
const causes = new Set(["attempt", "busy", "conflict", "cycle", "forbidden", "generation", "inactive",
  "invalid", "overloaded", "piece", "placement", "question", "refused", "revoked", "selection",
  "stale", "stopped", "submission", "subscription", "superseded", "supervisor", "unknown"]);

export function causeOf(value: string) {
  return causes.has(value) ? value : "unknown";
}

export interface Bound {
  call: WorkCall;
  binding: WorkBinding;
  deps: Pick<WorkToolDeps, "limits" | "joined">;
  access?: Access;
}

export async function verify(b: Bound, phase: "admit" | "return" | "write", tx?: Tx) {
  const { call, binding, access: prior } = b;
  call.signal.throwIfAborted();
  const access = await binding.authorize(phase, tx);
  call.signal.throwIfAborted();
  if (!access || (access.kind === "control" && !access.intent?.digest) ||
    (access.kind === "continuation" && (!call.resuming || call.name !== "work_wait")) ||
    (access.kind === "observe" && !isRead(call.name))) throw new Forbidden();
  if (phase === "admit") b.access = access;
  else if (prior?.kind !== access.kind || (access.kind === "control" &&
    (prior.kind !== "control" || !equal(prior.intent, access.intent)))) throw new Forbidden();
  if (phase === "write" && call.name === "work_wait" && (!access.waiter ||
    access.waiter.task !== call.task || access.waiter.checkpoint !== call.admission.invocation)) throw new Forbidden();
}

export function isRead(name: Request["name"]) {
  return name === "work_list" || name === "work_read" || name === "work_result";
}
