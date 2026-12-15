// §5.delegation. The same projections are available as structured results to
// callers of the registered tools. Fields absent on an error remain optional.
import { DATA } from "../kit";
import type { Request } from "./inputs";

const { object, list, string, count, boolean } = DATA;
const position = { anyOf: [string, { type: "null" }] };
const span = { from: count, to: count };
const identity = { assignment: string, piece: string, attempt: string };
const result = { ...identity, result: string, provisional: boolean };
const page = {
  unavailable: string, asOf: string, watermark: string, oldest: position, high: position, through: position,
  more: boolean, next: string, gaps: list(object({ from: string, to: string, reason: string })),
};
const assignment = { assignment: string, rev: string, status: string };
const submit = object({ piece: string, attempt: string, submission: string, generation: string });
const receipt = object({ state: string, seq: string });
const piece = {
  assignment: string, piece: string, slot: count, rev: string, state: string, freshness: string,
  changed: count, lastSeq: string, current: { anyOf: [submit, { type: "null" }] },
  receipt: { anyOf: [receipt, { type: "null" }] },
  result: object({ ...result, rev: string }), latestPartial: object({ ...result, rev: string }),
};
const selection = object({ ...page, items: list(object(piece)) });
const join = {
  assignment: string, join: string, joinRev: string, selector: string, state: string, ready: count,
  pending: count, watermark: string, interrupt: string, winningEvent: string, deadline: count,
};
const message = {
  id: string, kind: string, state: string, rev: string, priority: string, seq: string, direction: string, replyTo: string, receipt,
};
const follow = {
  subscription: string, mode: string, changes: DATA.strings, rev: string, lastSeen: string, nextDue: count, checkEveryMs: count,
};
const status = { state: string, seq: string, cause: string };

export function schema(name: Request["name"]) {
  switch (name) {
    case "work_list": return object({ ...page, items: list(object(assignment)) });
    case "work_read": return object({ ...assignment, ...page, items: list({ anyOf: [
      object(piece, ["piece", "slot"]), object(join, ["join"]), object(follow, ["subscription"]),
      object({ ...message, ...identity, at: count, text: string, question: string, size: count, unit: string,
        since: count, submission: submit, result: string, provisional: boolean }),
    ] }) });
    case "work_result": return object({ ...result, ...span, revision: string, text: string, total: count,
      next: count, cursor: string, missing: list(object(span)), unavailable: string });
    case "work_wait": case "work_detach": return object({ ...status, join: object(join), rev: string,
      ready: selection, pending: selection, unavailable: string, interrupt: string });
    case "work_watch": return object({ ...status, subscription: object(follow) });
    case "work_steer": case "work_answer": return object({ ...status, message: object(message) });
    case "work_cancel": return object({ ...status, survivors: list(object(identity)) });
    case "work_retry": return object({ ...status, work: object(identity) });
    default: return object(status);
  }
}
