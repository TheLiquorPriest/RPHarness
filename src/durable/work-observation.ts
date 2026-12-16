// The installed Pi writer holds SQLite exclusively. Compare committed rows on
// that connection synchronously, never by joining its async transaction queue.
import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { apply } from "@earendil-works/chord/delta";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { SubmissionSettled } from "@earendil-works/pi-durable";
import type { EntryRecord, GenerationResult, SubmissionRecord, TaskRecord, ToolTaskInput } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import type { AssignmentChild, AssignmentLocator, HostUserScope, WriterWork } from "../contract";
import { Budget, check, key, partition } from "../evidence/storage";
import { decode, digest, reporterLocator, same, type Job } from "../work/records";

export type Comparison = WriterWork | { kind: "reporter"; locator: AssignmentLocator };
type Writer = { scope: HostUserScope; chat: string | undefined; session: string; store: string };
type Task = TaskRecord<unknown, unknown, GenerationResult>;
type Claim = { conversation: number; input: number; task: number; turns: number; placement: string; custody: string; subject: string };
type Run = { taskId: number; inputs: number[]; turns: number; afterRun?: unknown };
type Saved = { child: AssignmentChild & { custody: string; brief?: unknown }; ref: AssignmentChild["agent"];
  kept: boolean; over: boolean; operation: string; parent: { agent: string; run: string; call: string };
  session: string; conversation: number };
const positive = (n?: number): n is number => Number.isSafeInteger(n) && Number(n) > 0;

export class SeatDatabase extends NodeSqliteDatabase {
  compareWork(owner: Writer, query: Comparison, gate?: string) {
    return compare(this.database, owner, query, gate);
  }
}

// Only a clean, closed file. Never create sidecars, recover a log, or treat a
// surviving running checkpoint as evidence that an invocation is still held.
export function coldWork(path: string, owner: Writer, query: WriterWork) {
  const stamp = () => {
    for (const suffix of ["-wal", "-journal", "-shm"]) check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
    return lstatSync(path, { bigint: true }).ctimeNs;
  };
  const before = stamp();
  const db = new DatabaseSync(pathToFileURL(path).href + "?mode=ro&immutable=1", { readOnly: true, timeout: 0 });
  try {
    return compare(db, owner, query) === "completed" && stamp() === before ? "completed" : "unknown";
  } finally { db.close(); }
}

// Exact, budgeted Pi lookups shared by the two physical comparisons. Neither
// opens a Session or runs the storage adapter's schema initialization.
export function comparisonRows(db: DatabaseSync, budget: Budget) {
  function one(sql: string, ...values: (string | number)[]) {
    budget.visit();
    const row = db.prepare(sql).get(...values);
    check(row);
    return row;
  }
  check(db.isOpen && !db.isTransaction &&
    one("SELECT version FROM durable_schema WHERE singleton = 1").version === CURRENT_SQLITE_SCHEMA_VERSION);
  function row<T extends { id: number }>(table: "tasks" | "submissions" | "entries" | "conversations", id: number) {
    check(positive(id));
    const data = one(`SELECT CASE WHEN length(CAST(record AS BLOB)) <= ? THEN record END AS value FROM ${table} WHERE id = ?`,
      budget.maximum, id);
    const record = budget.decode(String(data.value)) as T;
    check(record.id === id);
    return record;
  }
  // Pi 1.10 stores current documents as the latest base plus ordered deltas.
  // Select the latest incarnation first and reject retirement or migration.
  function doc<T>(kind: string, conversation: number, address = ""): T {
    const { id, retired_at } = one(`SELECT id, retired_at FROM documents
      WHERE kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
      ORDER BY created_at DESC LIMIT 1`, kind, conversation ? "conversation" : "session", conversation, address ? 1 : 0, address);
    check(typeof id === "number" && retired_at === null);
    const columns = "seq, kind, version, CASE WHEN length(CAST(content AS BLOB)) <= ? THEN content END AS value";
    const base = one(`SELECT ${columns} FROM document_revisions WHERE document_id = ? AND kind = 'base' ORDER BY seq DESC LIMIT 1`,
      budget.maximum, id);
    const version = kind === "pi.live" ? 4 : 1;
    check(base.version === version && typeof base.seq === "number");
    let seq = base.seq, value = budget.decode(String(base.value));
    const next = db.prepare(`SELECT ${columns} FROM document_revisions WHERE document_id = ? AND seq > ? ORDER BY seq LIMIT 1`);
    for (;;) {
      budget.visit();
      const delta = next.get(budget.maximum, id, seq);
      if (!delta) return value as T;
      check(delta.kind === "delta" && delta.version === version && typeof delta.seq === "number" && delta.seq > seq);
      value = apply(value, budget.decode(String(delta.value)));
      budget.consume(value);
      seq = delta.seq;
    }
  }
  return { row, doc };
}

function compare(db: DatabaseSync, owner: Writer, query: Comparison, gate?: string) {
  const { store, scope, chat, session } = owner;
  const budget = new Budget({ scan: 128, bytes: 512 * 1024 });
  // Limits include the supplied comparison and every base, delta and row.
  budget.consume(query);
  const { row, doc } = comparisonRows(db, budget);
  function work<T>(kind: string, ...args: unknown[]) {
    return decode<T>(doc<{ data: string }>("rph.work-" + kind, 0, digest(args)).data);
  }
  function evidence<T>(kind: string, address: string): T {
    return budget.decode(doc<{ value: string }>("rph.evidence-" + kind, 0, address).value);
  }
  function reporter(task: number) {
    const item = row<Task>("tasks", task);
    check(item.kind === "rph.work" && item.version === 1 && !item.abortRequested &&
      item.conversationId === work<number>("custody", store) && work<{ store: string }>("clock").store === store);
    return item;
  }
  function completed(item: Task) {
    if (item.state.status !== "terminal") return false;
    check(item.state.outcome.status === "completed");
    return true;
  }
  function generation(task: number, conversation: number) {
    const item = row<Task>("tasks", task);
    check(item.kind === "pi.generation" && !item.abortRequested && item.conversationId === conversation);
    if (item.state.status === "terminal") {
      check(item.state.outcome.status === "completed");
      const entry = row<EntryRecord>("entries", item.state.outcome.result.entryId);
      check(entry.kind === "pi.assistant" && entry.byTaskId === task && entry.conversationId === conversation);
      return { status: "completed" as const, entry };
    }
    const { run } = doc<{ run?: Run }>("pi.live", conversation);
    // A just-placed input is asleep on this opening's own take-up signal.
    // Only a complete placement comparison can witness that reservation.
    const checkpoint = item.state.checkpoint as { phase?: string; gated?: boolean };
    const pending = query.kind === "placement" && query.locator.generationTask === task && gate &&
      item.state.status === "sleeping" && item.state.until === undefined && checkpoint.phase === "prepare" &&
      checkpoint.gated && item.state.signals?.length === 1 && item.state.signals[0]?.signal === "rph.taken-up" && item.state.signals[0].key === gate;
    check(run && run.taskId === task && positive(run.inputs[0]) && !run.afterRun &&
      (item.state.status === "running" || pending));
    const input = row<SubmissionRecord>("submissions", run.inputs[0]);
    check(input.conversationId === conversation && input.status === "placed");
    return { status: "live" as const, run };
  }
  function placed(task: number, conversation: number, input?: number) {
    const fact = generation(task, conversation);
    const claim = fact.entry && evidence<Claim>("delivery", evidence<string>("index", key(store, "placed-request", task)));
    const first = fact.run?.inputs[0] ?? claim?.input;
    check(positive(first) && (input === undefined || input === first));
    const sub = row<SubmissionRecord>("submissions", first);
    check(sub.conversationId === conversation && sub.notify && sub.requestId &&
      (sub.status === "placed" || sub.status === "done" && claim));
    if (claim) check(claim.task === task && claim.conversation === conversation && claim.placement);
    const turns = fact.run?.turns ?? claim?.turns;
    check(typeof turns === "number" && Number.isSafeInteger(turns) && turns >= 0);
    return { ...fact, sub, turns, claim };
  }
  function saved(parent: number, actor: string) {
    check(positive(parent));
    const { members } = doc<{ members: Record<string, Saved> }>("rph.members", parent);
    const record = members[actor];
    check(Object.hasOwn(members, actor) && record.kept && !record.over && record.ref.id === actor &&
      record.parent.agent === record.ref.parent);
    return record;
  }
  if (query.kind === "reporter") {
    const { locator } = query;
    const item = reporter(locator.task);
    const { alarm, key, assignment } = item.input as { alarm: boolean; key: string; assignment: string };
    check(item.state.status === "running" && key === locator.checkpoint && assignment === locator.assignment);
    const packet = alarm ? undefined : work<Job>("packet", key);
    const reporting = !!(item.state.checkpoint as { reporting?: boolean }).reporting;
    check(same(locator, reporterLocator(store, { assignment, key, packet, reporting, task: item.id })));
    return { kind: "reporter" as const, task: Number(item.id), conversation: Number(item.conversationId) };
  }
  if (query.kind === "task") {
    const { kind, conversation, task } = query.key;
    if (kind === "generation") return generation(task, conversation).status;
    const item = reporter(task);
    check(kind === "reporter" && item.conversationId === conversation);
    if (completed(item)) return "completed";
    check(item.state.status === "running" || (item.state.status === "sleeping" &&
      (item.state.checkpoint as { reporting?: boolean }).reporting === true &&
      item.state.signals?.length === 1 && item.state.signals[0]?.signal === SubmissionSettled.name &&
      item.state.signals[0].key === (item.input as { key: string }).key));
    return "live";
  }
  if (query.kind === "launch") {
    const { child, task, input } = query;
    const member = saved(child.parent, child.agent.id);
    const { custody, brief: _brief, ...original } = member.child;
    check(custody && same(original, child) && child.scope.session === session && child.scope.user === scope.user &&
      Object.hasOwn(child.scope, "chat") && child.scope.chat === chat && child.kept && member.conversation === child.conversation &&
      member.operation === child.role && member.session === child.session && same(member.ref, child.agent) &&
      member.parent.call === child.call && member.parent.run === child.run);
    const parent = row<Task>("tasks", child.task);
    const call = parent.input as ToolTaskInput;
    check(parent.kind === "pi.tool" && parent.conversationId === child.parent && !parent.abortRequested &&
      (completed(parent) || parent.state.status === "running" || parent.state.status === "waiting") &&
      (call.kind === "model" ? call.callId : call.call.id) === child.call);
    const { sub, claim, status } = placed(task, child.conversation, input);
    const slot = /^helper:(0|[1-9]\d*)$/.exec(sub.notify!.key)?.[1];
    check(sub.type === "continue" && slot !== undefined && sub.notify!.taskId === child.task &&
      sub.requestId === [child.role === "task" ? "task" : "delegate", child.task, child.call, slot].join(":") &&
      (!claim || claim.custody === custody));
    return status;
  }
  if (query.kind === "placement") {
    const { locator, member, work: origin, previous } = query;
    const { task, checkpoint, submission, conversation, generationTask, input } = locator;
    const actor = member.agent?.id;
    check(actor && submission && positive(input) && positive(generationTask) && positive(conversation) &&
      member.conversation === conversation && !member.peer && member.scope.principal === actor &&
      member.scope.generation === scope.generation && member.scope.host === scope.host && member.scope.user === scope.user &&
      member.supervisor.session === session && member.scope.chat === chat && Object.hasOwn(member.scope, "chat") &&
      Object.hasOwn(member.supervisor, "chat") && member.expires > Date.now() &&
      locator.store === store && locator.action === "admit" && !locator.reporting && !locator.event &&
      locator.assignment === origin.assignment && origin.conversation === String(conversation));
    const held = saved(member.parent, actor);
    check(same(held.ref, member.agent) && held.conversation === conversation && held.session === member.scope.session &&
      held.parent.run === member.run);
    const { scope: executor, node, custody, peer, key, expires, owed } = member;
    const { role, ...pin } = work<{ role: string; registration: string }>("placement", submission);
    check(role && same(pin, { conversation, actor, scope: executor, node, custody, peer, key, expires, owed, registration: digest(member) }) &&
      same(work("executor", submission), { ...member.scope, executor: actor, submission, work: origin }));
    const link = work<{ task: number; key: string; id: number; conversation: number; request: string }>("admission", submission);
    check(link.task === task && link.id === input && link.request === submission && link.key === checkpoint &&
      link.conversation === conversation);
    const source = reporter(task);
    check(same(source.input, { assignment: origin.assignment, key: checkpoint, alarm: false }));
    const { status, sub, turns } = placed(generationTask, conversation, input);
    check(sub.type === "input" && sub.requestId === submission && sub.notify!.taskId === task && sub.notify!.key === checkpoint &&
      (completed(source) ? status === "completed" : source.state.status !== "completing"));
    if (previous) {
      check(positive(previous.generationTask) && same({ ...previous, generationTask }, locator));
      const prior = placed(previous.generationTask, conversation, input);
      const answer = prior.entry?.model?.[0];
      check(prior.turns + 1 === turns && prior.entry && prior.entry.id < generationTask &&
        answer?.role === "assistant" && answer.content.some(part => part.type === "toolCall"));
    } else check(turns === 0);
    return status;
  }
  check(query.kind === "delivery");
  const { scope: producer, packet } = query;
  const { event, delivery, task, input } = packet;
  check(producer.host === scope.host && producer.user === scope.user && Object.hasOwn(producer, "chat") &&
    producer.chat === chat && producer.session === session && producer.generation === scope.generation &&
    event.sourceStore === store && event.kind === "delivery" && event.generation === producer.generation &&
    same(event.scope, producer.path) && same(event.audience, [delivery.recipient]) &&
    delivery.status !== "unknown" && delivery.request && delivery.id === event.causeId &&
    event.rev === delivery.source.rev && same(event.payloadRef, delivery.source));
  const root = partition(producer, store);
  const group = key(root, producer.path, producer.generation, event.work, delivery.recipient);
  const address = key(store, "event", event.id);
  check(event.id === key(key(group, delivery.request, delivery.id), delivery.status) &&
    same(evidence("outbox", address), event) && same(evidence("delivery", event.id), delivery));
  const claim = evidence<Claim>("delivery", key(root, "request", producer.path, producer.generation, event.work,
    delivery.recipient, delivery.request));
  const identity = evidence<{ seal: string; root: string }>("outbox", key(address, "identity"));
  check(claim.custody && claim.subject === key(producer) && claim.task === task && claim.input === input &&
    String(claim.conversation) === delivery.conversation && identity.root === root &&
    identity.seal === (claim.placement === undefined ? key(packet, claim.custody) : key(packet, claim.custody, claim.placement)));
  const fact = generation(task, claim.conversation);
  if (fact.run) check(fact.run.inputs[0] === input);
  const sub = row<SubmissionRecord>("submissions", input);
  check(sub.conversationId === claim.conversation && (sub.status === "placed" || sub.status === "done" && fact.entry));
  return fact.status;
}
