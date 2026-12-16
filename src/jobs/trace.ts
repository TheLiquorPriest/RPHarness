// Only the enrolled first runner can publish a job execution. The spend
// record links the terminal revision to the final call and run head.
import type { Tx } from "@earendil-works/pi-durable";
import type { Environment, StockTraceRecord, TraceEvent, TraceRecord } from "../contract";
import { capacity, charge, digest as rowDigest, type ReadLimits } from "../durable/read-index";
import type { Projection, TraceRecorder } from "../durable/trace";
import { jobHigh, jobRecorded } from "../durable/trace-index";
import { digest, same, sameScope } from "../harness/authority";
import type { Actor } from "../harness/controls/actor";
import type { AgentOutcome, RunTrace } from "../loop";
import { custody, jobTask, type JobPin } from "./controls";

type Mark = { seq: number; rev: string };
export type FailedCall = Pick<StockTraceRecord, "path" | "generation" | "run"> & {
  execution: string; member: string; agent: string; call: number; attempt: number;
  ended: Mark; failed: Mark; terminal: Mark; error: Extract<TraceEvent, { kind: "call_failed" }>["failure"];
};

function summary(event: TraceEvent) {
  const { kind } = event;
  switch (kind) {
    case "run_started":
      if (event.run === "job") return { kind, run: event.run, lead: event.lead };
      break;
    case "call_started":
      return { kind, call: event.call, model: event.model, connection: event.connection, messages: event.messages, tools: event.tools };
    case "call_ended":
      return { kind, call: event.call, model: event.model, stop: event.stop, usage: event.usage, ms: event.ms, text: "", toolCalls: [] };
    case "call_failed":
      return { kind, call: event.call, failure: event.failure, words: "", at: event.at, tries: event.tries,
        retries: event.retries, retried: event.retried, ...(event.status !== undefined && { status: event.status }) };
    case "agent_ended":
      return { kind, status: event.status, usage: event.usage };
  }
}

export type JobTrace = NonNullable<Awaited<ReturnType<typeof jobTrace>>>;

export async function jobTrace(env: Environment, trace: RunTrace, actor: Actor, pin: JobPin,
  limits: ReadLimits, recorder: TraceRecorder, project: (record: TraceRecord, input: Projection) => void) {
  const { seat, lease, member, runner } = actor;
  const { scope, origin } = lease;
  const { run } = trace;
  const port = env.trace;
  const publish = port.record;
  if (!publish || seat !== pin.seat || pin.custody !== custody(lease) || pin.evidence !== digest(lease.use) ||
    scope.generation !== pin.generation || member.kind !== "job" || member.job !== run || member.run !== run ||
    member.agent.job !== run ||
    "root" in origin || origin.job !== run || origin.conversation !== String(pin.conversation)) return;
  const current = () => actor.current() && pin.current() && !seat.closing && !seat.readOnly &&
    runner.conversation === pin.conversation && env.trace === port && port.record === publish;
  const target = { scope, run, generation: scope.generation };
  const task = (tx: Tx) => jobTask(tx, pin, run);
  if (!current()) return;
  const high = await seat.harness.commit(async tx => current() && await task(tx) ? jobHigh(tx, target) : undefined, seat.own);
  if (!current() || high === undefined || !Number.isSafeInteger(high) || high < 0) return;
  trace.continueAfter(high);
  const execution = digest([pin.custody, pin.task, member.id, crypto.randomUUID()]);
  const writable: NonNullable<Projection["writable"]> = (selected, writer) =>
    current() && writer === seat && sameScope(scope, selected);
  let start: Mark | undefined;
  let terminal: Mark | undefined;
  let call: { number: number; attempt: number; started?: Mark; ended?: Mark } | undefined;
  let failure: Omit<FailedCall, "terminal"> | undefined;
  return {
    project(record: TraceRecord): TraceRecord | undefined {
      if (record.run !== run || !record.agent || record.agent.id !== member.agent.id || terminal) return;
      const event = summary(record.event);
      if (!event || !current() || !same(record.agent, member.agent) || !same(record.scope, trace.scope)) return;
      if (event.kind === "call_started") {
        failure = undefined;
        call = { number: event.call, attempt: call?.number === event.call ? call.attempt + 1 : 1 };
      }
      if ("call" in event && event.call !== call?.number) return;
      const { seq, at, agent } = record;
      const safe = { seq, at, agent, run, scope: record.scope, event };
      const row: StockTraceRecord = { ...safe, path: scope.path, generation: scope.generation, revision: execution,
        ...("call" in event && { attempt: call!.attempt }) };
      if (charge(row, capacity(limits)) < 0) return safe;
      const mark = { seq, rev: rowDigest(row) };
      if (event.kind === "run_started") start = mark;
      if (!start) return safe;
      if (event.kind === "call_started" && call) call.started = mark;
      if (event.kind === "call_ended" && call?.started) call.ended = mark;
      if (event.kind === "call_failed" && !event.retried && call?.ended) {
        failure = { run, path: scope.path, generation: scope.generation, execution, member: member.id,
          agent: agent.id, call: event.call, attempt: call.attempt, ended: call.ended, failed: mark, error: event.failure };
      }
      if (event.kind === "agent_ended" && event.status === "failed") terminal = mark;
      publish.call(port, structuredClone(row));
      project(safe, { scope, record: row, limits, writable, jobTask: task });
      return safe;
    },
    async finish(outcome: AgentOutcome) {
      await recorder.flush(trace.scope);
      if (outcome.status !== "failed" || outcome.failure !== "model" || !failure || outcome.broke?.failure !== failure.error ||
          !same(outcome.agent, member.agent) || !start || !call?.started || !terminal || !current()) return;
      // A callback alone proves nothing. The recorder can lose a write or a
      // grant between emission and commit. Check this execution's fixed keys.
      const marks = [start, call.started, failure.ended, failure.failed, terminal];
      const proof = { ...failure, terminal };
      if (marks.length > limits.scan) return;
      const confirmed = await seat.harness.commit(async tx => current() && await task(tx) &&
        await jobRecorded(tx, target, marks) && current(), seat.own);
      if (confirmed && current()) return proof;
    },
    accepts: (row: unknown) => current() && charge(row, capacity(limits)) >= 0,
    current,
  };
}
