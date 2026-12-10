// What a run a restart cut off spent, read from its conversations' records (task 4.87), so that every
// book of the harness gains each of its calls once. Built on Pi Durable's record of a conversation:
// every try of a call is an assistant entry of its own, appended in the commit that adds its usage to
// the conversation's ledger (`pi.usage`), an answer, a failed try, a call a stop cut (its last message
// as its stream gave it) and a call a restart cut (the piece Pi had stored of it) alike; read through
// Pi's scan of a conversation's entries. Pi's ledger is not read: it is a sum over the conversation's
// life, with no run, no time and no call in it.
//
// Each call is stamped as its stream passes, before Pi stores any piece of it, with its key (the run,
// its agent's handle, the call's number in its agent's work) and what the books split a run's spend by
// (its agent, what its calls are for, the connection and model it went out on, and whether its model
// is priced): a diagnostic of the harness's own on the answer (`STAMP`), beside `rph.ruleCut`, which no
// API module of pi-ai sends to a provider and Pi keeps with the entry. A call whose request never went
// out counts no call. A call a restart cut before any of its answer came is in no entry: its run's
// take-up knows it by Pi's record of the tries (`cutCall`), and it is the one call of a run with no
// stamp.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AssistantMessageDiagnostic } from "@earendil-works/pi-ai/utils/diagnostics";
import { AssistantEntry, type Cursor, type EntryRecord, type Page } from "@earendil-works/pi-durable";
import type { AgentOperation, AgentRef } from "../contract";
import { emptyUsage, usageOf } from "../loop/budget";
import type { RunCall } from "../loop/types";
import { unmadeCodeOf } from "../model/unmade";

/** The diagnostic a call's answer is stamped with: the harness's own, read by nobody but the harness. */
export const STAMP = "rph.call";

/** What a call's stamp says: its key, its agent, what its calls are for, where it went out, and whether its model is priced (absent: unknown, so it counts unpriced, never free). */
export interface CallStamp {
  run: string;
  agent: AgentRef;
  call: number;
  connection: string;
  model: string;
  operation?: AgentOperation;
  priced?: true;
}

/** A stamp's details as a diagnostic keeps them. */
type StampDetails = NonNullable<AssistantMessageDiagnostic["details"]>;

/**
 * Stamps a call's answer, or the piece of it its stream gives (the message pi-ai goes on writing
 * into, which Pi copies as it stores a piece), once, `at` the time the call was made on the harness's
 * clock, which the day counts it at: a message that carries a stamp keeps it. Answers
 * the stamp's details as kept on the message, so a fact learnt later in the call (its price) is set on
 * the same object.
 */
export function stamp(message: { diagnostics?: AssistantMessageDiagnostic[] }, at: number, of: CallStamp): StampDetails {
  const kept = message.diagnostics?.find((diagnostic) => diagnostic.type === STAMP)?.details;
  if (kept !== undefined) return kept;
  const details = JSON.parse(JSON.stringify(of)) as StampDetails;
  message.diagnostics = [...(message.diagnostics ?? []), { type: STAMP, timestamp: at, details }];
  return details;
}

/** A call's stamp on its answer; none where it carries none (an answer of an earlier build, a carried one, the seat's own). */
export function stampOf(message: { diagnostics?: readonly AssistantMessageDiagnostic[] }): CallStamp | undefined {
  const details = message.diagnostics?.find((diagnostic) => diagnostic.type === STAMP)?.details;
  if (details === undefined) return undefined;
  const { run, agent, call, connection, model, operation, priced } = details;
  if (typeof run !== "string" || !isAgentRef(agent) || typeof call !== "number" || typeof connection !== "string" || typeof model !== "string") return undefined;
  const { id, definition, parent, job, plays } = agent;
  return {
    run,
    agent: { id, definition, ...(typeof parent === "string" ? { parent } : {}), ...(typeof job === "string" ? { job } : {}), ...(typeof plays === "string" ? { plays } : {}) },
    call,
    connection,
    model,
    ...(typeof operation === "string" ? { operation: operation as AgentOperation } : {}),
    ...(priced === true ? { priced: true as const } : {}),
  };
}

function isAgentRef(value: unknown): value is Record<string, unknown> & { id: string; definition: string } {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Record<string, unknown>)["id"] === "string" && typeof (value as Record<string, unknown>)["definition"] === "string";
}

/** A call of a run as its answer's entry holds it: the call, and the answer whose stamp and spend it was read from. */
export interface ReadCall {
  call: RunCall;
  answer: AssistantMessage;
}

/** A conversation's entries, newest first, a page at a time (Pi's scan of a conversation, descending). */
export type EntryPages = (cursor: Cursor | undefined) => Promise<Page<EntryRecord, Cursor>>;

/**
 * The calls of `run` a conversation's record holds, oldest first, and the highest call number of each
 * of its agents there: what its take-up numbers on from, so no number is used twice in the run. The
 * record is read from its newest entry back to the newest answer of another run, so a run taken up
 * reads its own calls and none before them. Each try of a call is a call: a failed one, one a stop or
 * a restart cut (`cutShort`, counted as its stream last said), and an answer. One whose request never
 * went out counts no call and nothing spent. What each spent is its answer's usage as the books count
 * it, with its cost where its model is priced or its provider billed it; a call no price is known for
 * counts unpriced.
 */
export async function runCalls(pages: EntryPages, run: string): Promise<{ calls: ReadCall[]; through: Record<string, number> }> {
  const calls: ReadCall[] = [];
  const through: Record<string, number> = {};
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await pages(cursor);
    for (const entry of page.items) {
      const answer = entry.model?.[0];
      if (!AssistantEntry.is(entry) || answer === undefined || answer.role !== "assistant") continue;
      const stamped = stampOf(answer);
      if (stamped === undefined) continue;
      if (stamped.run !== run) return { calls: calls.reverse(), through };
      calls.push({ call: callOf(stamped, answer), answer });
      through[stamped.agent.id] = Math.max(through[stamped.agent.id] ?? 0, stamped.call);
    }
    if (page.next === undefined) return { calls: calls.reverse(), through };
    cursor = page.next;
  }
}

function callOf(stamped: CallStamp, answer: AssistantMessage): RunCall {
  const { run, agent, call, connection, model, operation } = stamped;
  const unmade = unmadeCodeOf(answer) !== undefined;
  // The harness marks an answer of a model no price is known for, and no bill, as unpriced as it ends; a piece a restart cut was never so marked, and its stamp says whether its model was priced.
  const priced = stamped.priced === true && answer.usage.cost.unpriced !== 1;
  const usage = unmade ? emptyUsage() : { ...usageOf(answer.usage, priced), calls: 1 };
  // When it was made: the time its stamp was given, on the harness's clock (an answer's own time is its provider's).
  const at = answer.diagnostics?.find((diagnostic) => diagnostic.type === STAMP)?.timestamp ?? answer.timestamp;
  return { key: { run, agent: agent.id, call }, agent, ...(operation !== undefined ? { operation } : {}), connection, model, at, usage, ...(answer.stopReason === "aborted" && !unmade ? { cutShort: true as const } : {}) };
}

/**
 * The call a restart cut before any of its answer came, which Pi's record holds no entry of: counted
 * as a call cut short, its tokens none and the harness's estimate of what it was sent and wrote kept
 * beside them (`Usage.estimated`), never as a cost.
 */
export function cutCall(of: CallStamp, at: number, estimated: { input: number; output: number }): RunCall {
  const { run, agent, call, connection, model, operation } = of;
  return { key: { run, agent: agent.id, call }, agent, ...(operation !== undefined ? { operation } : {}), connection, model, at, usage: { ...emptyUsage(), calls: 1, estimated: { calls: 1, ...estimated } }, cutShort: true };
}
