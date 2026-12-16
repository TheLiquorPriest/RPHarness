// Only the enrolled first runner can publish a job execution. The spend
// record links the terminal revision to the final call and run head.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Tx } from "@earendil-works/pi-durable";
import type { AgentRef, Environment, StockTraceRecord, TraceEvent, TraceRecord } from "../contract";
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

function summary(event: TraceEvent, agent: AgentRef) {
  const { kind } = event;
  switch (kind) {
    case "run_started":
      if (event.run === "job") return { kind, run: event.run, lead: event.lead };
      break;
    case "resumed":
      if ("run" in event) {
        if (event.run === "job" && event.agents.length === 1 && event.agents[0] === agent.id)
          return { kind, run: event.run, agents: [agent.id], after: event.after };
        break;
      }
      return { kind, call: event.call, ms: event.ms };
    case "agent_started":
      return { kind, definition: event.definition, connection: event.connection, model: event.model, session: event.session,
        given: [], operation: event.operation, resumed: event.resumed };
    case "rule_fired":
      if (same(event.firing.agent, agent)) return { kind, firing: null };
      break;
    case "prompt_notices": return { kind, notices: [] };
    case "tool_unheld": return { kind, definition: event.definition, tool: event.tool, reason: event.reason };
    case "connection_wait": return { kind, connection: event.connection, for: event.for, ms: event.ms };
    case "effort_lowered": return { kind, connection: event.connection, model: event.model, asked: event.asked, sent: event.sent };
    case "connection_stand_in": return { kind, named: event.named, used: event.used };
    case "window": return { kind, action: event.action, items: [], sparedTokens: event.sparedTokens, costTokens: event.costTokens };
    case "workflow": return { kind, by: event.by, workflow: event.workflow, phase: event.phase };
    case "call_fallback": return { kind, call: event.call, failure: event.failure, from: event.from, to: event.to };
    case "limit": {
      const { limit, per, max, value } = event.hit;
      return { kind, hit: { limit, per, max, value } };
    }
    case "paused": return { kind, call: event.call };
    case "waiting": return { kind, for: event.for, tool: event.tool, callId: event.callId, ms: event.ms };
    case "tool_started": return { kind, tool: event.tool, callId: event.callId, args: null, invocation: null };
    case "tool_update": return { kind, tool: event.tool, callId: event.callId, partial: { content: [] }, invocation: null };
    case "tool_ended":
      return { kind, tool: event.tool, callId: event.callId, clean: event.clean, endedRun: event.endedRun, ms: event.ms,
        result: { content: [], error: event.result.error }, invocation: null, resultRef: null };
    case "approval_asked":
      return { kind, callId: event.callId, tool: event.tool, lane: event.lane, question: event.question };
    case "approval_answered":
      return { kind, callId: event.callId, tool: event.tool, lane: event.lane, question: event.question, answer: { go: event.answer.go } };
    case "spoke":
      if (event.to !== "@player") break;
      return { kind, to: event.to, text: "", callId: event.callId, wake: event.wake, wait: event.wait, urgent: event.urgent };
    case "todo": return { kind, items: [] };
    case "hook": return { kind, hook: event.hook, on: event.on, outcome: event.outcome, ms: event.ms, callId: event.callId };
    case "call_started":
      return { kind, call: event.call, model: event.model, connection: event.connection, messages: event.messages, tools: event.tools };
    case "call_ended":
      return { kind, call: event.call, model: event.model, stop: event.stop, usage: event.usage, ms: event.ms, text: "", toolCalls: [] };
    case "call_failed":
      return { kind, call: event.call, failure: event.failure, words: "", at: event.at, tries: event.tries,
        retries: event.retries, retried: event.retried, ...(event.status !== undefined && { status: event.status }) };
    case "run_ended":
      return { kind, outcome: { status: event.outcome.status, released: event.outcome.released, usage: event.outcome.usage } };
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
  // A parked tool can continue from a command or Pi callback. Publish only
  // inside the enrolled job's own context, with its live checks still in force.
  const send = AsyncLocalStorage.bind((row: StockTraceRecord) => {
    if (current()) publish.call(port, structuredClone(row));
  });
  const execution = digest([pin.custody, pin.task, member.id, crypto.randomUUID()]);
  const writable: NonNullable<Projection["writable"]> = (selected, writer) =>
    current() && writer === seat && sameScope(scope, selected);
  let start: Mark | undefined;
  let ended: Mark | undefined;
  let terminal: Mark | undefined;
  let call: { number: number; attempt: number; started?: Mark; ended?: Mark } | undefined;
  let failure: Omit<FailedCall, "terminal"> | undefined;
  trace.continueAfter(high, record => {
    if (!start || terminal || !current() || record.run !== run || !same(record.agent, member.agent) || !same(record.scope, trace.scope)) return;
    const control = record.event;
    const { kind } = control;
    const event = kind === "player_answered" ? { kind, call: control.call, text: "" }
      : kind === "tried_again" ? { kind, call: control.call, how: control.how }
      : { kind, call: control.call, connection: control.connection, model: control.model, effort: control.effort };
    const row = { ...record, event, path: scope.path, generation: scope.generation };
    if (charge(row, capacity(limits)) < 0) return;
    send(row);
    recorder.control({ scope, record: row, limits, writable, jobTask: task });
  });
  return {
    project(record: TraceRecord): TraceRecord | undefined {
      if (record.run !== run || !record.agent || record.agent.id !== member.agent.id || terminal) return;
      const event = summary(record.event, member.agent);
      if (!event || !current() || !same(record.agent, member.agent) || !same(record.scope, trace.scope)) return;
      if (event.kind === "call_started") {
        failure = undefined;
        call = { number: event.call, attempt: call?.number === event.call ? call.attempt + 1 : 1 };
      }
      const model = event.kind === "call_started" || event.kind === "call_ended" || event.kind === "call_failed";
      if (model && event.call !== call?.number) return;
      const { seq, at, agent } = record;
      const base = { seq, at, agent, run, scope: record.scope };
      const safe = event.kind === "rule_fired" ? record : { ...base, event };
      const row: StockTraceRecord = { ...base, event, path: scope.path, generation: scope.generation, revision: execution,
        ...(model && { attempt: call!.attempt }) };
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
      if (event.kind === "agent_ended" && event.status === "failed") ended = mark;
      if (event.kind === "run_ended") terminal = mark;
      send(row);
      // The legacy event and the allowlisted Stock projection share a position.
      const legacy = model || event.kind === "agent_ended" || event.kind === "run_started" ? safe : record;
      project(legacy, { scope, record: row, limits, writable, jobTask: task });
      return legacy;
    },
    async finish(outcome: AgentOutcome) {
      await recorder.flush(trace.scope);
      if (current()) await port.flush();
      if (outcome.status !== "failed" || outcome.failure !== "model" || !failure || outcome.broke?.failure !== failure.error ||
          !same(outcome.agent, member.agent) || !start || !call?.started || !ended || !terminal || !current()) return;
      // A callback alone proves nothing. The recorder can lose a write or a
      // grant between emission and commit. Check this execution's fixed keys.
      const marks = [start, call.started, failure.ended, failure.failed, ended, terminal];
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
