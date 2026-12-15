// §5.delegation. Pi Schema supplies both the declarations and the checked
// argument types for the registry, including calls carried by another tool.
import { arr, bool, compile, int, obj, oneOf, opt, str, type Schema } from "@earendil-works/pi-schema";
import type { CancelCommand, JsonObject, JsonValue, PieceState, Selector, Sequence, WorkChange, WorkSection } from "../../contract";

const id = str({ pattern: "\\S" });
const offset = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const positive = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const after = opt(str({ pattern: "^[0-9]+$" }));
const page = { cursor: opt(id), limit: opt(positive) };
const command = { assignment: id, rev: id };
const states = ["queued", "running", "waiting", "paused", "interrupted", "completed", "failed",
  "cancelled", "refused"] as const satisfies readonly PieceState[];
const changes = [...states, "started", "partial", "question", "answer", "steer", "correction",
  "progress", "delivery", "transfer", "join", "detach", "subscription", "stale", "effect", "release",
  "artifact"] as const satisfies readonly WorkChange[];
const sections = ["joins", "subscriptions", "ready", "pending", "attempts", "waits", "partials",
  "questions", "effects", "deliveries"] as const satisfies readonly WorkSection["section"][];
const list = { minItems: 1, uniqueItems: true };

function tool<const N extends string, T>(name: N, schema: Schema<T>) {
  const validator = compile(schema);
  return {
    name,
    // Pi's builders return plain JSON Schema objects.
    schema: schema as JsonObject,
    parse(input: JsonValue) {
      const result = validator.validate(input);
      return result.ok ? { name, args: result.value } : undefined;
    },
  };
}

export const definitions = [
  tool("work_list", obj({ state: opt(arr(oneOf(states), list)), ...page })),
  tool("work_read", obj({
    assignment: id, rev: opt(id), section: opt(oneOf(["pieces", "events", "check", ...sections])),
    after, join: opt(id), joinRev: opt(id), piece: opt(id), pieceRev: opt(id), ...page,
  })),
  tool("work_result", obj({ result: id, from: offset, to: offset, cursor: opt(id) })),
  tool("work_wait", obj({ ...command, kind: oneOf(["one", "any", "all", "named"]),
    pieces: opt(arr(id, list)), after, until: opt(offset) })),
  tool("work_detach", obj({ ...command, join: id })),
  tool("work_watch", obj({ ...command, mode: oneOf(["passive", "interrupt", "wake", "unsubscribe"]),
    changes: opt(arr(oneOf(changes), list)), checkEveryMs: opt(positive), subscription: opt(id) })),
  tool("work_steer", obj({ ...command, piece: id, text: id, urgent: opt(bool()) })),
  tool("work_answer", obj({ ...command, piece: id, question: id, text: id })),
  tool("work_cancel", obj({ ...command, target: oneOf(["assignment", "piece", "submission"]),
    piece: opt(id), attempt: opt(id), submission: opt(id), generation: opt(id) })),
  tool("work_transfer", obj({ ...command, piece: opt(id), acceptance: id })),
  tool("work_retry", obj({ ...command, piece: id })),
  tool("work_resume", obj({ ...command, piece: opt(id), cut: id })),
];

export type Request = NonNullable<ReturnType<typeof definitions[number]["parse"]>>;
export type Args<N extends Request["name"]> = Extract<Request, { name: N }>["args"];

export class Invalid extends Error {}

export function sequence(value: string): Sequence {
  if (!/^\d+$/.test(value)) throw new Invalid();
  return value as Sequence;
}

export function selector({ kind, pieces, after, until }: Args<"work_wait">): Selector {
  if (after !== undefined && kind !== "any") throw new Invalid();
  const cursor = { ...(after !== undefined && { after: sequence(after) }), ...(until !== undefined && { until }) };
  if (kind === "one") {
    if (pieces?.length !== 1) throw new Invalid();
    return { ...cursor, kind, pieces: [pieces[0]] };
  }
  if (pieces?.length) return { ...cursor, kind, pieces: [pieces[0], ...pieces.slice(1)] };
  if (kind === "named" || pieces) throw new Invalid();
  return { ...cursor, kind };
}

export function cancellation({ assignment, rev: expectedRev, target, piece, attempt, submission, generation }: Args<"work_cancel">, op: string): CancelCommand {
  const base = { assignment, expectedRev, op };
  if (target === "submission" && piece && attempt && submission && generation)
    return { ...base, target, piece, attempt, submission, generation };
  if (attempt || submission || generation) throw new Invalid();
  if (target === "piece" && piece) return { ...base, target, piece };
  if (target === "assignment" && !piece) return { ...base, target };
  throw new Invalid();
}

export function sectionOf(a: Args<"work_read">): WorkSection | "pieces" | "events" | "check" {
  const { section = "pieces", assignment, rev, piece, pieceRev, join, joinRev, after } = a;
  if (section === "events" || section === "check") {
    if (piece || pieceRev || join || joinRev || rev) throw new Invalid();
    return section;
  }
  if (after !== undefined) throw new Invalid();
  if (section === "pieces") {
    if (piece || pieceRev || join || joinRev) throw new Invalid();
    return section;
  }
  if (!rev) throw new Invalid();
  if (section === "ready" || section === "pending") {
    if (!join || !joinRev || piece || pieceRev) throw new Invalid();
    return { assignment, rev, section, join, joinRev };
  }
  if (join || joinRev) throw new Invalid();
  if (section === "joins" || section === "subscriptions") {
    if (piece || pieceRev) throw new Invalid();
    return { assignment, rev, section };
  }
  if (!piece || !pieceRev) throw new Invalid();
  return { assignment, rev, section, piece, pieceRev };
}
