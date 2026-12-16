// An unsigned TalkRecord and the Pi transcript can corroborate past display.
// Neither identifies the original physical file or authorizes its use today.
import { lstatSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import type { ConversationRecord, EntryRecord, GenerationResult, SubmissionRecord, TaskRecord } from "@earendil-works/pi-durable";
import type { AuthorityLimits, Environment, RunScope } from "../contract";
import { Budget, check } from "../evidence/storage";
import { isMapping } from "../files/header";
import { firstLine, recordKey, recordOf, talkKey } from "../harness/talk";
import { keySegment } from "../keys";
import { identifier } from "./read-index";
import { KEYS } from "./seat";
import { placeOf, reserveClosed } from "./seats";
import { ENTRY_TURN, isStoredSessionDoc, SESSION_DOC } from "./session-record";
import { rootKey } from "./sessions";
import { stampOf, STAMP } from "./spent";
import { TRACE_RUN, type StoredRunTrace } from "./trace";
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

export async function compareEarlierTalk(
  env: Pick<Environment, "store" | "durable">,
  hold: { current(): Selection | undefined },
  signal: AbortSignal,
): Promise<"consistent" | "unavailable"> {
  try {
    signal.throwIfAborted();
    const { durable, store } = env;
    const { current } = hold;
    const selected = structuredClone(hold.current());
    check(durable && selected && Object.hasOwn(selected, "chat"));
    const { user, chat, session, file, limits } = selected;
    check(identifier(user) && identifier(session) && (chat === undefined || identifier(chat)));
    const scope = { user, session, ...(chat === undefined ? {} : { chat }) };
    const budget = new Budget(limits);
    const locate = durable.file, get = store.get;
    function held() {
      check(hold.current === current && same(hold.current(), selected) && env.durable === durable &&
        durable?.file === locate && env.store === store && store.get === get && !signal.aborted);
    }
    held();
    const path = await placeOf(durable, scope);
    held();
    const release = reserveClosed(path);
    try {
      const before = lstatSync(path, { bigint: true });
      function verify() {
        held();
        const now = lstatSync(path, { bigint: true });
        check(realpathSync.native(path) === path && now.isFile() && now.nlink === 1n && now.size > 0n &&
          now.dev === file.dev && now.ino === file.ino && now.ctimeNs === before.ctimeNs &&
          now.size === before.size && now.birthtimeNs === before.birthtimeNs &&
          ["-wal", "-journal", "-shm"].every(ext => !lstatSync(path + ext, { throwIfNoEntry: false })));
      }
      async function read(key: string) {
        verify();
        budget.visit();
        const value = await store.get({ user }, key);
        verify();
        check(value !== undefined);
        budget.consume(value);
        return value;
      }
      check(await read(rootKey(chat, session)) === session);
      const record = recordOf(await read(recordKey(scope)), true);
      check(record && record.agents.length === 1 && !record.parked);
      const turns = record.rules?.["turns"];
      check(typeof turns === "number" && Number.isSafeInteger(turns) && turns > 0);
      verify();
      const calls = compareClosed(path, scope, record.agent, turns, record.first, budget);
      verify();
      for (const { run, agent, call } of calls) {
        const usage = await read("usage/runs/" + keySegment(run));
        check(isMapping(usage) && usage.run === run && Array.isArray(usage.agents) &&
          usage.agents.length === 1 && isMapping(usage.agents[0]) && same(usage.agents[0].agent, agent) &&
          same(usage.through, { [agent.id]: call }));
      }
      check(await placeOf(durable, scope) === path);
      verify();
      return "consistent";
    } finally { release(); }
  } catch {
    return "unavailable";
  }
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

    // Walk only the selected conversation's indexed ranges, including the
    // empty tails. Don't materialize system context or unrelated tasks.
    function* ids(table: "submissions" | "entries") {
      const next = db.prepare(`SELECT id FROM ${table} WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT 1`);
      let after = 0;
      for (;;) {
        budget.visit();
        const item = next.get(id, after);
        if (!item) return;
        check(typeof item.id === "number" && item.id > after);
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
    const accounted = new Set<number>();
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
      check(marker.conversationId === id && marker.kind === ENTRY_TURN && isMapping(marker.data) &&
        marker.data.id === turn.id && marker.data.turn === run && marker.data.kind === turn.kind && marker.data.lead === agent);
      const sub = inputs[i]!;
      const input = row<EntryRecord>("entries", sub.entry);
      const answer = row<EntryRecord>("entries", sub.answer);
      const question = input.model?.[0], reply = answer.model?.[0];
      check(input.conversationId === id && input.kind === INPUT && ownInput(input) && input.model?.length === 1 &&
        isMapping(input.data) && input.data.as === "message" &&
        question?.role === "user" && typeof question.content === "string" && (i > 0 || firstLine(question.content) === first) &&
        input.id > (inputs[i - 1]?.answer ?? 0) && input.id < answer.id &&
        answer.conversationId === id && answer.kind === "pi.assistant" && answer.model?.length === 1 && reply?.role === "assistant");
      const stamp = stampOf(reply);
      check(stamp && reply.diagnostics?.filter(d => d.type === STAMP).length === 1 &&
        stamp.run === run && same(stamp.agent, { id: trace.lead, definition: agent }) && stamp.call === 1 &&
        answer.byTaskId && !answer.edits && !input.edits && !input.byTaskId);
      const task = row<TaskRecord<unknown, unknown, GenerationResult>>("tasks", answer.byTaskId);
      check(task.kind === "pi.generation" && task.conversationId === id && !task.abortRequested &&
        task.state.status === "terminal" && task.state.outcome.status === "completed" &&
        task.state.outcome.result.entryId === answer.id && identifier(sub.trace?.["rph.trace"]) &&
        task.trace?.["rph.trace"] === sub.trace["rph.trace"]);
      continued.delete(answer.id);
      accounted.add(marker.id).add(input.id).add(answer.id);
      return { run, agent: stamp.agent, call: stamp.call };
    });
    check(!continued.size && accounted.size === 3 * turns);
    for (const key of ids("entries")) {
      if (accounted.delete(key)) continue;
      budget.visit();
      check(db.prepare(`SELECT CASE WHEN length(CAST(record AS BLOB)) <= ? THEN
        json_extract(record, '$.kind') = 'pi.system' AND json_extract(record, '$.id') = id AND
        json_extract(record, '$.conversationId') = conversation_id END AS ok
        FROM entries WHERE id = ?`).get(budget.maximum, key)?.ok === 1);
    }
    check(!accounted.size);
    return calls;
  } finally { db.close(); }
}
