// §5.3. Project authenticated records in the Pi Durable trace commit. The .21
// chunk and inline representations have no generation proof of their own.
import type { Tx } from "@earendil-works/pi-durable";
import type {
  Ref, RunHead, StockTraceRecord, StreamPiece, Target, TraceLifecycle, TraceSummary,
  TrustedRunScope, WatchesApi,
} from "../contract";
import { capacity, charge, current, digest, identifier, key, trusted, plain, position, preview, put, Read, type ReadHost, type ReadLimits, size, source, updateTree, writeField } from "./read-index";
import { noteRun } from "./talk-index";

function runKey(scope: TrustedRunScope, run: string): string {
  return key("runs", source(scope), scope.session, scope.turn, run);
}
function traceKey(target: Target): string {
  return key("trace", runKey(target.scope, target.run), target.generation);
}
export function matches(scope: TrustedRunScope, record: StockTraceRecord | StreamPiece): boolean {
  return trusted(scope) && identifier(record.run) && identifier(scope.session) && !!record.path && scope.session === record.scope.session && scope.turn === record.scope.turn
    && scope.user === record.scope.user && scope.chat === record.scope.chat && !!scope.generation
    && scope.generation === record.generation && source(scope) === source({ ...scope, path: record.path });
}

function lifecycle(event: StockTraceRecord["event"]): TraceLifecycle | undefined {
  switch (event.kind) {
    case "run_started": return { kind: event.kind, run: event.run };
    case "resumed": return "run" in event
      ? { kind: event.kind, run: event.run, after: event.after, previousRun: event.previousRun }
      : { kind: event.kind, call: event.call };
    case "paused": return { kind: event.kind, call: event.call };
    case "agent_ended": return { kind: event.kind, status: event.status };
    case "run_ended": return { kind: event.kind, status: event.outcome.status, released: event.outcome.released };
  }
}

export async function appendStream(tx: Tx, scope: TrustedRunScope, piece: StreamPiece, limits: ReadLimits, signal?: AbortSignal): Promise<void> {
  if (charge(piece, capacity(limits), signal) < 0) throw new RangeError("stream-budget");
  if (!matches(scope, piece) || !identifier(piece.agent) || ![piece.call, piece.attempt, piece.fromSeq, piece.toSeq].every(n => Number.isSafeInteger(n) && n >= 0)
    || piece.fromSeq > piece.toSeq || (piece.text === undefined && piece.thinking === undefined)) throw new Error("stream-scope");
  const name = traceKey({ scope, run: piece.run, generation: piece.generation });
  for (const field of ["text", "thinking"] as const) {
    const text = piece[field];
    const at = field === "text" ? piece.textAt : piece.thinkingAt;
    if (text === undefined && at === undefined) continue;
    if (typeof text !== "string" || at === undefined) throw new Error("stream-offset");
    await writeField(tx, key(name, piece.agent, piece.call, piece.attempt, field), text, limits.chunk, at, false, signal);
  }
}

interface Head extends RunHead { pos: string; talk?: boolean; terminal?: number; start?: number }
export interface TraceInput {
  scope: TrustedRunScope;
  record: StockTraceRecord;
  limits: ReadLimits;
  jobTask?: (tx: Tx) => Promise<boolean>;
}

/** Verify a surviving talk or a successor interrupted before the Pi claim.
 * The latter may have published only the two opening events. */
export async function interruptedTrace(tx: Tx, scope: TrustedRunScope, run: string, agent: string, opening: boolean) {
  const name = traceKey({ scope, run, generation: scope.generation });
  const head = await current<Head>(tx, key(name, "head"));
  if (!head?.talk || head.terminal || head.run !== run || head.generation !== scope.generation ||
      (head.state !== "active" && head.state !== "parked") || !head.high || (opening && head.high !== 2)) return false;
  for (const seq of [1, 2]) {
    const marker = key(name, seq);
    const rev = await current<string>(tx, marker);
    const row = rev && await current<TraceSummary>(tx, key(marker, rev));
    if (!row || row.run !== run || row.seq !== seq || row.agent?.definition !== agent ||
        row.kind !== (seq === 1 ? "run_started" : "agent_started")) return false;
  }
  return true;
}

export async function jobHigh(tx: Tx, target: Target) {
  return (await current<Head>(tx, key(traceKey(target), "head")))?.high ?? 0;
}

export async function jobRecorded(tx: Tx, target: Target, marks: readonly { seq: number; rev: string }[]) {
  const name = traceKey(target);
  const head = await current<Head>(tx, key(name, "head"));
  const last = marks.at(-1);
  if (!last || head?.state !== "ended" || head.high !== last.seq || head.rev !== last.rev) return false;
  for (const { seq, rev } of marks) if (await current<string>(tx, key(name, seq)) !== rev) return false;
  return true;
}

function workOf(record: StockTraceRecord, previewBytes: number): TraceSummary["work"] {
  const { event } = record;
  switch (event.kind) {
    case "call_started": return { kind: event.kind, model: event.model };
    case "call_failed": return { kind: event.kind, failure: event.failure };
    case "call_ended":
      // The explicit provider summary and a helper's reply belong to the
      // detail reader. No inference from truncated text or private thinking.
      if (event.thinkingSummary || record.parent && !event.toolCalls.length && event.text) return;
      return { kind: event.kind, stop: event.stop, failed: event.error !== undefined,
        hasTools: !!event.toolCalls.length, cutShort: event.cutShort };
    case "tool_started": {
      let operation = event.tool;
      let args = event.args;
      while (operation === "tool_use" && args && typeof args === "object" && !Array.isArray(args) && typeof args.name === "string") {
        operation = args.name;
        args = args.args ?? null;
      }
      const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
      const addresses = (operation === "listen" ? [input.from, input.until].flat() :
        operation.startsWith("job_") || operation === "owner_job_read" ? [input.job] : [])
        .filter((v): v is string => typeof v === "string" && !!v);
      if (size([operation, addresses]) > previewBytes) return;
      return { kind: event.kind, tool: event.tool, operation, addresses };
    }
    case "tool_ended": return { kind: event.kind, tool: event.tool, failed: !!event.result.error };
    case "approval_asked": case "approval_answered": {
      const { callId, tool, lane, question } = event;
      const facts = { callId, tool, lane, question };
      return event.kind === "approval_asked" ? { ...facts, kind: event.kind } : { ...facts, kind: event.kind, go: event.answer.go };
    }
  }
}

export async function appendTraces(tx: Tx, records: readonly TraceInput[], signal?: AbortSignal): Promise<void> {
  const trees = new Map<string, Map<string, string>>();
  const insert = (name: string, pos: string, id: string) => {
    let rows = trees.get(name);
    if (!rows) trees.set(name, rows = new Map());
    rows.set(pos, id);
  };
  let used = 0;
  let max = Infinity;
  for (const { scope, record, limits, jobTask } of records) {
    max = Math.min(max, capacity(limits));
    if (records.length > limits.scan) throw new RangeError("trace-budget");
    if (jobTask && !await jobTask(tx)) throw new Error("trace-authority");
    const left = charge(record, max - used, signal);
    if (left < 0) throw new RangeError("trace-budget");
    used = max - left;
    const { run, seq, agent, at, event, attempt, generation } = record;
    if (!matches(scope, record) || seq < 1) throw new Error("trace-scope");
    const positionKey = position(seq);
    const name = traceKey({ scope, run, generation });
    const byRun = runKey(scope, run);
    const rev = digest(record);
    const marker = key(name, seq);
    const known = await current<string>(tx, marker);
    if (known) {
      if (known !== rev) throw new Error("trace-conflict");
      continue;
    }
    const id = key(marker, rev);
    const detail: Ref = { space: scope.path.space, kind: "trace", id, rev, digest: rev };
    if (scope.grant.kind === "local") await put(tx, key("trace-run", scope.grant, id), run);
    const truncated: { field: string; size: number; ref: Ref }[] = [];
    const data = "call" in event && typeof event.call === "number" ? { call: event.call } : {};
    const work = scope.grant.kind === "local" ? workOf(record, limits.preview) : undefined;
    const summary = {
      run, seq, at, agent, attempt, ...data, lifecycle: lifecycle(event), detail, truncated,
      ...(work && size(work) <= limits.preview && { work }),
      ...(record.parent && { parent: record.parent }),
      ...(event.kind === "call_ended" ? { usage: event.usage, gist: preview(event.text, limits.preview) } : {}),
    };
    let row: TraceSummary;
    switch (event.kind) {
      case "tool_started":
      case "tool_update":
        row = { ...summary, kind: event.kind, invocation: event.invocation, callId: event.callId };
        break;
      case "tool_ended":
        row = { ...summary, kind: event.kind, invocation: event.invocation, callId: event.callId, result: event.resultRef };
        break;
      default:
        row = { ...summary, kind: event.kind };
    }
    const fields: Record<string, string> = { event: JSON.stringify(event) };
    if (!jobTask && event.kind === "call_ended") {
      fields.text = event.text;
      if (event.thinking !== undefined) fields.thinking = event.thinking;
      // A job summary does not establish a text or thinking stream.
      if (agent && attempt !== undefined) {
        for (const field of ["text", "thinking"] as const) {
          const text = event[field];
          if (text !== undefined) await writeField(tx, key(name, agent.id, event.call, attempt, field), text, limits.chunk, 0, true, signal);
        }
      }
    } else if (!jobTask && event.kind === "tool_started") fields.arguments = JSON.stringify(event.args);
    else if (!jobTask && event.kind === "tool_ended") fields.result = JSON.stringify(event.result);
    for (const [field, text] of Object.entries(fields)) {
      await writeField(tx, key(name, id, rev, field), text, limits.chunk, 0, true, signal);
      truncated.push({ field, size: text.length, ref: detail });
    }
    await put(tx, marker, rev);
    await put(tx, id, row);
    insert(name, positionKey, id);
    const headKey = key(name, "head");
    let head = await current<Head>(tx, headKey);
    if (!head) {
      const counter = key(byRun, "count");
      const ordinal = (await current<number>(tx, counter) ?? 0) + 1;
      await put(tx, counter, ordinal);
      head = { run, generation, pos: position(ordinal), state: "unknown", high: null, rev };
    }
    if (event.kind === "run_started" || (event.kind === "resumed" && "run" in event)) {
      head.talk = event.run === "talk";
      head.start = seq;
      if (jobTask) delete head.terminal;
      if (!head.terminal) head.state = "active";
    } else if (event.kind === "run_ended") {
      head.terminal = seq;
      head.state = "ended";
    }
    head.high = Math.max(head.high ?? 0, seq);
    head.rev = rev;
    await put(tx, headKey, head);
    const headId = key(headKey, rev);
    await put(tx, headId, { run, generation, state: head.state, high: head.high, rev });
    insert(byRun, head.pos, headId);
    if (head.talk) await noteRun(tx, scope, head);
  }
  for (const [name, edits] of trees) {
    signal?.throwIfAborted();
    await updateTree(tx, name, edits);
  }
  signal?.throwIfAborted();
}

/** Called on the same seat, after flushing its prefix and before leaving the run. */
export async function parkRun(tx: Tx, scope: TrustedRunScope, run: string): Promise<void> {
  const name = traceKey({ scope, run, generation: scope.generation });
  const headKey = key(name, "head");
  const head = await current<Head>(tx, headKey);
  if (!head || !head.talk || head.terminal || head.state !== "active") return;
  head.state = "parked";
  head.rev = digest([head.rev, head.state]);
  await put(tx, headKey, head);
  const id = key(headKey, head.rev);
  await put(tx, id, { run, generation: head.generation, rev: head.rev, high: head.high, state: head.state });
  await updateTree(tx, runKey(scope, run), new Map([[head.pos, id]]));
  await noteRun(tx, scope, head);
}

export function traceReads(host: ReadHost): Required<Pick<WatchesApi, "runHeads" | "tracePage" | "streamRange">> {
  return {
    runHeads: (scope, run, request) => new Read(host, scope, request).page<RunHead>(runKey(scope, run), request, {
      ...(!identifier(scope.session) || !identifier(run) ? { invalid: "forbidden" } : {}),
    }),
    tracePage: async (target, request) => {
      const { scope, run, generation } = target;
      const page = await new Read(host, scope, request, 0, { run, generation }).page<TraceSummary, number>(traceKey(target), request, {
        numeric: true, run, generation,
        ...(!identifier(scope.session) || !identifier(run) || !identifier(generation) ? { invalid: "forbidden" } : {}),
        select(row) {
          if ((request.agent !== undefined && row.agent?.id !== request.agent) || (request.seqs && !request.seqs.includes(row.seq))) return;
          const copy = plain(row);
          if (request.fields === "none") {
            delete copy.detail;
            delete copy.truncated;
            delete copy.gist;
            delete copy.work;
          }
          return copy;
        },
      });
      return { ...page, run, generation };
    },
    streamRange: async (target, agent, call, attempt, field, from, to, budget = {}) => {
      const { scope, run, generation } = target;
      const range = await new Read(host, scope, budget, size({ run, agent, call, attempt }) - 1, { run, generation }).range(key(traceKey(target), agent, call, attempt, field), field, undefined, from, to, {
        generation, ...(!identifier(run) || !identifier(generation) || !identifier(scope.session) || !identifier(agent) || !["text", "thinking"].includes(field) || ![call, attempt].every(n => Number.isSafeInteger(n) && n >= 0) ? { invalid: "forbidden" } : {}),
      });
      return { ...range, run, generation, agent, call, attempt, field };
    },
  };
}

export function traceDetail(host: ReadHost, target: Target, ref: Ref, field: string, request: import("../contract").RangeRequest) {
  return new Read(host, target.scope, request, 0, { run: target.run, generation: target.generation }).range(key(traceKey(target), ref.id, ref.rev, field), field, ref.rev, request.from, request.to, {
    generation: target.generation,
    ...(![target.scope.session, target.run, target.generation, ref.id, ref.rev].every(identifier) ||
      ref.kind !== "trace" || ref.part !== undefined || ref.digest !== ref.rev || ref.space !== target.scope.path?.space ||
      !["event", "text", "thinking", "arguments", "result"].includes(field) ? { invalid: "forbidden" } : {}),
  });
}
