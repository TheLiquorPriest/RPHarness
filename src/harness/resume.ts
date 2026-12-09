// Going on with a turn's run that ended unfinished (the owner's word: an hour's work is not thrown away
// for one failure): what the session file says of the session's newest run, whether it can be gone
// on with, and what a host is shown of it (`ResumableTurn`); and, for the run that goes on, the work
// cut back to a point and what that leaves standing. Nothing here goes on by itself.
//
// A run that ended failed (after its tries), stopped or at one of the turn's limits, with no reply
// released, leaves a `halted` mark after its `spent` (`turn.ts`). A run a restart cut off leaves
// neither: its turn's newest entry is its own work. Either is the session's newest run only until
// another run of the session writes, and only while its turn is on the path (`turnLeft`,
// `turnShown`). Letting it go deletes nothing.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { HaltCause, LimitHit, ReplyError, ResumableTurn, ResumeRefusal, Scope } from "../contract";
import type { HaltedEntry, SessionLog } from "../sessions/file";
import { workPoints } from "../sessions/work";
import { CUT_RESULTS } from "../durable/view";

/** The session's newest run where it ended unfinished: its turn, why, its mark (none for a restart), the entry after which its work began, when it last wrote. */
export interface HaltedRun {
  turn: string;
  cause: HaltCause;
  halted?: HaltedEntry;
  from: string;
  at: number;
}

const HOUR_MS = 3_600_000;

/**
 * The session's newest run, where it ended unfinished and can be gone on with: `turn` names the turn
 * a request goes on with (none: whichever is newest). Why not, as a refusal, where it cannot: none
 * of the turn ended unfinished, or it left the path or a later run of the session let it go. Whether
 * a run of it works now is the caller's to know.
 */
export function haltedRun(log: SessionLog, turn?: string): HaltedRun | ResumeRefusal {
  const newest = log.newestRun;
  const want = turn ?? newest;
  const begun = want === undefined ? undefined : log.turn(want);
  if (want === undefined || begun === undefined) return { refused: "none" };
  if (log.left(want) || newest !== want) return { refused: "left" };
  const last = log.lastWorked(want);
  if (last?.type === "halted") return { turn: want, cause: last.cause, halted: last, from: last.from, at: last.at };
  if (last === undefined || last.type === "spent") return { refused: "none" };
  // A restart cut it off: its work began after the turn's last run that ended, or where that one's own began, when it ended unfinished.
  let from = begun.id;
  for (let at = log.entries.length - 1; at >= 0; at -= 1) {
    const entry = log.entries[at];
    if (entry === undefined || !("turn" in entry) || entry.turn !== want || (entry.type !== "spent" && entry.type !== "halted")) continue;
    from = entry.type === "halted" ? entry.from : entry.id;
    break;
  }
  return { turn: want, cause: "restart", from, at: last.at };
}

/** Whether a run that ended unfinished at `at` is older than `resume.keepHours` allows (none: never). */
export function tooOld(at: number, keepHours: number | undefined, now: number): boolean {
  return keepHours !== undefined && now - at > keepHours * HOUR_MS;
}

/** What a host is shown of a run that can be gone on with; `parked`: a restart left its run parked as it stood, which going on takes up. */
export function resumableOf(log: SessionLog, scope: Scope, run: HaltedRun, lead: ResumableTurn["lead"], whole: boolean, parked: boolean): ResumableTurn {
  const { points, calls } = workPoints(log, run.turn, run.from);
  const spent = log.spent(run.turn);
  const { halted } = run;
  return {
    scope: { ...scope, turn: run.turn },
    cause: run.cause,
    ...(halted?.error !== undefined ? { error: halted.error as unknown as ReplyError } : {}),
    ...(halted?.limit !== undefined ? { limit: halted.limit as unknown as LimitHit } : {}),
    at: run.at,
    calls,
    usage: spent?.usage ?? { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ms: spent?.ms ?? 0,
    shown: halted?.shown ?? "",
    lead,
    points,
    whole,
    parked,
  };
}

/**
 * The work cut back to just after the lead's whole answer number `call` (counted as `workPoints`
 * counts them: an answer that failed or was stopped is none) and its tools' results; what was cut
 * off; undefined where the work holds no such answer.
 */
export function cutAt(work: readonly AgentMessage[], call: number): { kept: AgentMessage[]; dropped: AgentMessage[] } | undefined {
  let seen = 0;
  for (let at = 0; at < work.length; at += 1) {
    const message = work[at];
    if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
    seen += 1;
    if (seen !== call) continue;
    let end = at + 1;
    while (work[end]?.role === "toolResult") end += 1;
    return { kept: work.slice(0, end), dropped: work.slice(end) };
  }
  return undefined;
}

/**
 * The calls of `dropped` whose tool writes (`writes(tool)`) and that ended without an error: the
 * writes a run that went back to a point leaves standing, each its tool and what came back to it
 * (`receipt`; none where nothing did).
 */
export function writesIn(dropped: readonly AgentMessage[], writes: (tool: string) => boolean): { tool: string; receipt?: string }[] {
  const results = new Map(dropped.flatMap((message) => (message.role === "toolResult" ? [[message.toolCallId, message] as const] : [])));
  const stood: { tool: string; receipt?: string }[] = [];
  for (const message of dropped) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type !== "toolCall" || !writes(part.name)) continue;
      const result = results.get(part.id);
      if (result?.isError === true) continue;
      const receipt = result?.content.flatMap((piece) => (piece.type === "text" ? [piece.text] : [])).join("\n");
      stood.push({ tool: part.name, ...(receipt !== undefined && receipt !== "" ? { receipt } : {}) });
    }
  }
  return stood;
}

/** Whether the work holds a call that was under way when it was cut off, answered as cut off: by its database at a stop or a restart, or in the runner's words for it (`unfinished`). */
export function holdsCutOff(work: readonly AgentMessage[], unfinished: (tool: string) => string | undefined): boolean {
  return work.some((message) => {
    if (message.role !== "toolResult") return false;
    if (CUT_RESULTS.has(message)) return true;
    const line = unfinished(message.toolName);
    return message.isError && line !== undefined && line !== "" && message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") === line;
  });
}

/**
 * The work with each call that has no answer in it answered as cut off, after the answers its
 * message has (a run stopped while a call was under way leaves it so on a seat). Each such answer is
 * a cut result (`CUT_RESULTS`), which the seat's loop words as the runner words one cut off.
 */
export function answerUnanswered(work: readonly AgentMessage[], underWay: ReadonlySet<string> = new Set()): AgentMessage[] {
  const answered = new Set(work.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])));
  const out: AgentMessage[] = [];
  let at = 0;
  while (at < work.length) {
    const message = work[at++]!;
    out.push(message);
    if (message.role !== "assistant") continue;
    while (at < work.length && work[at]!.role === "toolResult") out.push(work[at++]!);
    for (const part of message.content) {
      if (part.type !== "toolCall" || answered.has(part.id) || underWay.has(part.id)) continue;
      const cut: AgentMessage = { role: "toolResult", toolCallId: part.id, toolName: part.name, content: [], isError: true, timestamp: message.timestamp };
      CUT_RESULTS.add(cut);
      out.push(cut);
    }
  }
  return out;
}
