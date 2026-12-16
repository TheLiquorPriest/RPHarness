// An unsigned TalkRecord and the Pi transcript can corroborate past display.
// Neither identifies the original physical file or authorizes its use today.
import { lstatSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { InboxDoc, LiveDoc, type ConversationRecord, type EntryRecord, type GenerationResult, type SubmissionRecord, type TaskRecord } from "@earendil-works/pi-durable";
import type { AuthorityLimits, Environment, RunScope, Usage } from "../contract";
import { Budget, check, key } from "../evidence/storage";
import { isMapping } from "../files/header";
import { firstLine, recordKey, recordOf, talkEntries, talkKey } from "../harness/talk";
import { chatSegment, keySegment, NO_CHAT } from "../keys";
import { usageOf } from "../loop/budget";
import { identifier } from "./read-index";
import { KEYS } from "./seat";
import { placeOf, reserveClosed } from "./seats";
import { ENTRY_TURN, isStoredSessionDoc, SESSION_DOC } from "./session-record";
import { rootKey } from "./sessions";
import { stampOf, STAMP, type CallStamp } from "./spent";
import { TRACE_CHUNK, TRACE_RUN, traceChunkKey, type StoredRunTrace, type StoredTraceChunk } from "./trace";
import { INPUT, ownInput } from "./view";
import { comparisonRows } from "./work-observation";

// The caller owns the exclusive account cut, including both host keys and
// the physical placement. This selection cannot stand in for a writer hold.
interface Selection {
  user: string;
  chat: string | undefined;
  session: string;
  file: { dev: bigint; ino: bigint };
  limits: Pick<AuthorityLimits, "scan" | "bytes">;
}

/** Host comparison facts only. Never send these to the page. */
export interface EarlierTalkCall {
  run: string;
  agent: string;
  definition: string;
  call: number;
  connection: string;
  model: string;
  stop: "stop";
  usage: Usage;
}

/** Only for an independently selected, earlier ordinary installation. The
 * host holds the verified owner, placement, thread and committed store cut
 * exclusively, and bounds each StorePort read before decoding it. */
export interface EarlierTalkHold {
  current(): Selection | undefined;
  /** Synchronously compare the complete call against independent owner rows. */
  accepts(call: EarlierTalkCall): boolean;
}

// OPEN and CLOSING belong to this isolate. Use the same exclusion in the
// serving isolate and in the read worker, with independent placement checks.
async function acquire(env: Pick<Environment, "durable">, hold: Pick<EarlierTalkHold, "current">, signal: AbortSignal) {
  signal.throwIfAborted();
  const { durable } = env;
  const sample = hold.current;
  const selected = structuredClone(hold.current());
  check(durable && selected && Object.hasOwn(selected, "chat"));
  const { user, chat, session, file, limits } = selected;
  check(identifier(user) && identifier(session) && (chat === undefined || identifier(chat)) &&
    typeof file.dev === "bigint" && typeof file.ino === "bigint");
  const scope = { user, session, ...(chat === undefined ? {} : { chat }) };
  const budget = new Budget(limits);
  const locate = durable.file;
  const resolve = () => placeOf(durable, scope);
  function held() {
    check(same(hold.current(), selected) && hold.current === sample &&
      !("authority" in env && env.authority !== undefined) && env.durable === durable &&
      durable?.file === locate && !signal.aborted);
  }
  held();
  const path = await resolve();
  held();
  check(realpathSync.native(path) === path);
  const unlock = reserveClosed(path);
  try {
    const before = lstatSync(path, { bigint: true });
    let valid = true, released = false;
    function current() {
      if (!valid) return false;
      try {
        held();
        const now = lstatSync(path, { bigint: true });
        check(realpathSync.native(path) === path && now.isFile() && now.nlink === 1n && now.size > 0n &&
          now.dev === file.dev && now.ino === file.ino && now.ctimeNs === before.ctimeNs &&
          now.size === before.size && now.birthtimeNs === before.birthtimeNs &&
          ["-wal", "-journal", "-shm"].every(ext => !lstatSync(path + ext, { throwIfNoEntry: false })));
      } catch { valid = false; }
      return valid;
    }
    async function recheck() {
      if (!current()) return false;
      try {
        if (await resolve() !== path) valid = false;
      } catch { valid = false; }
      return current();
    }
    function release() {
      if (released) return;
      released = true;
      valid = false;
      unlock();
    }
    check(await recheck() && current());
    return { path, before, scope, budget, current, recheck, release };
  } catch (error) {
    unlock();
    throw error;
  }
}

/** Keep the serving Harness excluded through worker exit and delivery.
 * Loss of current or cancellation invalidates the observation but only the
 * owner's explicit release in finally lets a writer enter. */
export async function reserveEarlierTalk(
  env: Pick<Environment, "durable">,
  hold: Pick<EarlierTalkHold, "current">,
  signal: AbortSignal,
): Promise<{ current(): boolean; recheck(): Promise<boolean>; release(): void } | undefined> {
  try {
    const { current, recheck, release } = await acquire(env, hold, signal);
    if (current()) return { current, recheck, release };
    release();
  } catch { return; }
}

/** A single local observation. Revalidate the same hold and call rows at
 * delivery. Never use this after a protected refusal or as a writer grant. */
export async function inspectEarlierTalk(
  env: Pick<Environment, "store" | "durable">,
  hold: EarlierTalkHold,
  signal: AbortSignal,
): Promise<"unavailable" | { kind: "unverified"; observation: string; exchanges: { question: string; answer: string }[] }> {
  try {
    signal.throwIfAborted();
    const { store } = env;
    const get = store.get, accepts = hold.accepts;
    check(typeof accepts === "function");
    const { path, scope, budget, before, current, recheck, release } = await acquire(env, hold, signal);
    try {
      const { user, chat, session } = scope;
      function verify() {
        check(current() && hold.accepts === accepts && env.store === store && store.get === get);
      }
      async function read(key: string) {
        verify();
        budget.visit();
        const value = await store.get({ user }, key);
        verify();
        if (value !== undefined) budget.consume(value);
        return value;
      }
      check(await read(rootKey(chat, session)) === session);
      const database = chatSegment(chat) + "/" + (chat === undefined ? keySegment(session) : NO_CHAT);
      check(await read("durable/runs/" + database) === undefined && await read("durable/stops/" + database) === undefined);
      const raw = await read(recordKey(scope));
      check(isMapping(raw) && !Object.hasOwn(raw, "parked"));
      const record = recordOf(raw, true);
      check(record && record.agents.length === 1);
      const turns = record.rules?.["turns"];
      check(typeof turns === "number" && Number.isSafeInteger(turns) && turns > 0);
      verify();
      const pairs = compareClosed(path, scope, record.agent, turns, record.first, budget);
      verify();
      for (const { fact } of pairs) {
        const { run, agent, definition, call, connection, model } = fact;
        const usage = await read("usage/runs/" + keySegment(run));
        check(isMapping(usage) && usage.run === run && same(usage.total, fact.usage) &&
          same(usage.agents, [{ agent: { id: agent, definition }, usage: fact.usage }]) &&
          same(usage.connections, [{ connection, model, usage: fact.usage }]) && same(usage.through, { [agent]: call }));
      }
      check(await recheck());
      verify();
      // No await between independent comparison and handoff. A change
      // during even the last comparison invalidates the whole observation.
      for (const { fact } of pairs) {
        budget.visit();
        check(hold.accepts(structuredClone(fact)) === true);
        verify();
      }
      const observation = key(scope, [before.dev, before.ino, before.birthtimeNs, before.ctimeNs, before.size].map(String),
        record.opened, record.last, record.state, pairs);
      const result = { kind: "unverified" as const, observation, exchanges: pairs.map(pair => pair.exchange) };
      budget.consume(result);
      verify();
      return result;
    } finally { release(); }
  } catch {
    return "unavailable";
  }
}

// The older writer kept the last idle base in version 3. Never run a
// migration or accept a delta over that idle state as evidence of rest.
function idle(db: DatabaseSync, id: number, budget: Budget) {
  budget.visit(2);
  const current = db.prepare(`SELECT id, retired_at FROM documents WHERE kind = ? AND scope_kind = 'conversation'
    AND owner_id = ? AND family = 0 AND key_value = '' ORDER BY created_at DESC LIMIT 1`).get(LiveDoc.definition.kind, id);
  check(current?.retired_at === null && typeof current.id === "number");
  const latest = db.prepare(`SELECT kind, version, CASE WHEN length(CAST(content AS BLOB)) <= ? THEN content END AS value
    FROM document_revisions WHERE document_id = ? ORDER BY seq DESC LIMIT 1`).get(budget.maximum, current.id);
  check(latest?.kind === "base" && (latest.version === 3 || latest.version === 4) &&
    same(budget.decode(String(latest.value)), {}));
}

// The .21 trace ends at agent_ended for a completed Talk. Its call text
// and accounting must agree with the independently projected entry.
function completed(scope: RunScope, stamp: CallStamp, reply: AssistantMessage, text: string,
  trace: StoredRunTrace, chunk: StoredTraceChunk): EarlierTalkCall {
  const { run, agent, call, model, connection } = stamp;
  const records = chunk.records;
  check(chunk.v === 1 && chunk.chunk === 0 && chunk.run === run && Array.isArray(records) &&
    (records.length === 5 || records.length === 6) && same(trace.records, []) &&
    same(trace.chunks, [{ minSeq: 1, maxSeq: records.length, count: records.length }]) &&
    (trace.high === undefined || trace.high === records.length) &&
    records.every((r, i) => r.seq === i + 1 && r.run === run && same(r.scope, scope) && same(r.agent, agent) && !r.parent));
  const [start, lead, sent, end, finished, terminal] = records.map(r => r.event);
  check(start?.kind === "run_started" && start.run === "talk" && start.lead === agent.definition && !start.resumes &&
    lead?.kind === "agent_started" && lead.session === scope.session && lead.definition === agent.definition && !lead.resumed &&
    sent?.kind === "call_started" && sent.call === call && !sent.deferred && sent.connection === connection && sent.model === model &&
    identifier(connection) && identifier(model) && reply.model === model &&
    end?.kind === "call_ended" && end.call === call && end.model === model && end.stop === "stop" && end.text === text &&
    end.thinking === undefined && end.thinkingSummary === undefined && same(end.toolCalls, []) &&
    end.error === undefined && !end.cutToFit && !end.cutShort && !end.deferred &&
    finished?.kind === "agent_ended" && finished.status === "done" && !finished.limit);
  if (records.length === 6) check(terminal?.kind === "run_ended" && terminal.outcome.status === "released" &&
    terminal.outcome.released && !terminal.outcome.error && !terminal.outcome.limit && same(terminal.outcome.usage, end.usage));
  check(trace.terminal === (terminal ? records.length : undefined));
  const tokens = reply.usage;
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  check([tokens.input, tokens.cacheRead, tokens.cacheWrite, tokens.output, tokens.reasoning ?? 0, tokens.imageOutput ?? 0].every(count));
  const usage = { ...usageOf(tokens, stamp.priced === true && tokens.cost.unpriced !== 1), calls: 1 };
  check(count(usage.input) && !usage.imageOutput);
  if (usage.cost) check([usage.cost.input, usage.cost.output, usage.cost.cacheRead, usage.cost.cacheWrite, usage.cost.total]
    .every(n => Number.isFinite(n) && n >= 0));
  const estimated = end.usage.estimated;
  if (estimated) {
    check(!usage.input && !usage.output && estimated.calls === 1 && count(estimated.input) && count(estimated.output));
    usage.estimated = { calls: 1, input: estimated.input, output: estimated.output };
  }
  check(same(usage, end.usage) && same(usage, finished.usage));
  return { run, agent: agent.id, definition: agent.definition, call, model, connection, stop: "stop", usage };
}

// Only an unbranched conversation with one answered input per turn. A turn
// marker can land after even the answer. Pi records the actual pair on submission.
function compareClosed(path: string, scope: RunScope, agent: string, turns: number, first: string, budget: Budget) {
  const db = new DatabaseSync(pathToFileURL(path).href + "?mode=ro&immutable=1", { readOnly: true, timeout: 0 });
  try {
    db.exec("PRAGMA query_only = ON");
    const { row, doc } = comparisonRows(db, budget);
    const session = doc(SESSION_DOC.definition.kind, 0, scope.session);
    check(isStoredSessionDoc(session));
    const { header, turnOrder } = session;
    check(header.type === "session" && header.version === 1 && header.id === scope.session && header.user === scope.user &&
      header.chat === scope.chat && header.kind === "talk" && header.agent === agent && identifier(header.handle) &&
      same(header.ranIn, { session: scope.session }) && same(header.parent, { owner: true }) && !header.from &&
      Array.isArray(turnOrder) && turnOrder.length === turns && new Set(turnOrder).size === turns &&
      Object.keys(session.turns).length === turns && session.leafTurn === turnOrder.at(-1) &&
      !session.legacy && !session.pendingBeginAt && !Object.keys(session.left).length && !Object.keys(session.replaced).length);
    const { id } = doc<{ id: number }>(KEYS.definition.kind, 0, talkKey(scope, agent));
    check(Number.isSafeInteger(id) && id > 0 && session.activeConversation === id && same(session.conversations, [id]));
    check(same(row<ConversationRecord>("conversations", id), { id }));
    idle(db, id, budget);
    check(same(doc(InboxDoc.definition.kind, id), { items: [] }));

    // Walk only the selected conversation's indexed ranges, including the
    // empty tails. Don't materialize system context or unrelated tasks.
    function* ids(table: "submissions" | "entries" | "tasks") {
      const state = table === "tasks" ? "status = 'terminal' AND kind = 'pi.generation' AND abort_requested = 0" :
        table === "submissions" ? "status = 'done'" : "head IS NULL";
      const next = db.prepare(`SELECT id, ${state} AS ok FROM ${table} WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT 1`);
      let after = 0;
      for (;;) {
        budget.visit();
        const item = next.get(id, after);
        if (!item) return;
        check(item.ok === 1 && typeof item.id === "number" && item.id > after);
        after = item.id;
        yield after;
      }
    }
    const inputs: Extract<SubmissionRecord, { type: "input"; status: "done" }>[] = [];
    const continued = new Set<number>();
    for (const key of ids("submissions")) {
      const sub = row<SubmissionRecord>("submissions", key);
      check(sub.conversationId === id && sub.status === "done");
      if (sub.type === "input") inputs.push(sub);
      else {
        check(sub.type === "continue" && !continued.has(sub.answer));
        continued.add(sub.answer);
      }
    }
    check(inputs.length === turns);
    const accounted = new Set<number>(), generations = new Set<number>();
    const { handle } = header;
    const calls = turnOrder.map((run, i) => {
      const turn = session.turns[run];
      check(identifier(run) && turn && turn.turn === run && identifier(turn.id) && turn.kind === "new" &&
        turn.lead === agent && turn.parentTurn === (turnOrder[i - 1] ?? null) && turn.conversationId === id &&
        turn.firstEntryId === turn.lastEntryId);
      const trace = doc<StoredRunTrace>(TRACE_RUN.definition.kind, 0, run);
      check(trace.v === 1 && trace.run === run && same(trace.scope, scope) && trace.turn === undefined && trace.lead === handle &&
        same(trace.agents, { [handle]: id }) && trace.aliases?.[agent] === id && trace.aliases.lead === id &&
        Object.values(trace.aliases).every(conversation => conversation === id));
      const marker = row<EntryRecord>("entries", turn.firstEntryId);
      check(marker.conversationId === id && marker.kind === ENTRY_TURN && !marker.edits && !marker.head && isMapping(marker.data) &&
        marker.data.id === turn.id && marker.data.turn === run && marker.data.kind === turn.kind && marker.data.lead === agent);
      const sub = inputs[i]!;
      const input = row<EntryRecord>("entries", sub.entry);
      const answer = row<EntryRecord>("entries", sub.answer);
      const question = input.model?.[0], reply = answer.model?.[0];
      check(input.conversationId === id && input.kind === INPUT && ownInput(input) && Array.isArray(input.model) && input.model.length === 1 &&
        same(input.data, { as: "message" }) && question?.role === "user" && typeof question.content === "string" &&
        question.content.trim() && (i > 0 || firstLine(question.content) === first) &&
        input.id > (inputs[i - 1]?.answer ?? 0) && input.id < answer.id &&
        answer.conversationId === id && answer.kind === "pi.assistant" && Array.isArray(answer.model) && answer.model.length === 1 && reply?.role === "assistant");
      const stamp = stampOf(reply);
      check(stamp && reply.diagnostics?.length === 1 && reply.diagnostics[0]?.type === STAMP &&
        stamp.run === run && same(stamp.agent, { id: trace.lead, definition: agent }) && stamp.call === 1 &&
        answer.byTaskId && !answer.edits && !input.edits && !input.byTaskId && !input.head && !answer.head &&
        reply.stopReason === "stop" && reply.errorMessage === undefined && reply.endTurn !== false && !reply.deferred &&
        Array.isArray(reply.content) && reply.content.every(part => part.type === "text" && typeof part.text === "string" &&
          Object.keys(part).every(k => k === "text" || k === "type" || k === "textSignature")));
      const visible = talkEntries([input, answer], agent, false, false);
      const [asked, said] = visible;
      check(visible.length === 2 && asked?.kind === "user" && asked.text === question.content && !asked.unanswered &&
        said?.kind === "agent" && !said.error && !said.thinking && said.text.trim());
      const task = row<TaskRecord<unknown, unknown, GenerationResult>>("tasks", answer.byTaskId);
      check(task.kind === "pi.generation" && task.conversationId === id && !task.abortRequested &&
        task.state.status === "terminal" && task.state.outcome.status === "completed" &&
        task.state.outcome.result.entryId === answer.id && identifier(sub.trace?.["rph.trace"]) &&
        task.trace?.["rph.trace"] === sub.trace["rph.trace"]);
      continued.delete(answer.id);
      accounted.add(marker.id).add(input.id).add(answer.id);
      generations.add(task.id);
      const chunk = doc<StoredTraceChunk>(TRACE_CHUNK.definition.kind, 0, traceChunkKey(run, 0));
      const fact = completed(scope, stamp, reply, said.text, trace, chunk);
      return { fact, exchange: { question: asked.text, answer: said.text } };
    });
    check(!continued.size && accounted.size === 3 * turns && generations.size === turns);
    for (const key of ids("tasks")) check(generations.delete(key));
    check(!generations.size);
    // Seat.#begin appended a talk's optional fixed brief immediately after
    // its first baseline in the same commit. Check the shape in SQLite so
    // neither the baseline nor the private brief enters the projection.
    const context = db.prepare(`SELECT commit_seq, CASE WHEN length(CAST(record AS BLOB)) <= ? THEN
      json_extract(record, '$.id') = id AND json_extract(record, '$.conversationId') = conversation_id AND
      json_type(record, '$.edits') IS NULL AND (json_extract(record, '$.kind') = 'pi.system' OR (
        commit_seq = ? AND commit_seq > 0 AND json_extract(record, '$.kind') = ? AND
        json_type(record, '$.id') = 'integer' AND json_type(record, '$.conversationId') = 'integer' AND
        (SELECT count(*) FROM json_each(record)) = 5 AND
        json_type(record, '$.data.fixed') = 'true' AND (SELECT count(*) FROM json_each(record, '$.data')) = 1 AND
        json_array_length(record, '$.model') = 1 AND (SELECT count(*) FROM json_each(record, '$.model[0]')) = 3 AND
        json_extract(record, '$.model[0].role') = 'user' AND json_type(record, '$.model[0].content') = 'text' AND
        length(json_extract(record, '$.model[0].content')) > 0 AND json_type(record, '$.model[0].timestamp') = 'integer'
      )) END AS ok FROM entries WHERE id = ?`);
    let baseline: { id: number; commit: number } | undefined;
    for (const key of ids("entries")) {
      if (accounted.delete(key)) continue;
      budget.visit();
      const opening = baseline && key === baseline.id + 1 && key < inputs[0]!.entry ? baseline.commit : null;
      const entry = context.get(budget.maximum, opening, INPUT, key);
      check(entry?.ok === 1 && typeof entry.commit_seq === "number");
      baseline ??= { id: key, commit: entry.commit_seq };
    }
    check(!accounted.size);
    return calls;
  } finally { db.close(); }
}
