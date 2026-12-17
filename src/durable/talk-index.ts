// §5.resiliency. The Pi Durable commit observer queues a bounded catch-up of
// fork-visible entries. Keep the indexed tail and the projection in one Pi commit.
// A task's model input proves which assistant entry issued a provider call.
import { InboxDoc, type ConversationId, type EntryId, type EntryRecord, type Tx } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import type { LiveCommand, RunHead, RunScope, TalkCloseTarget, TalkEntry, TalkEntrySummary, TalkHead, TalksApi, TalkView, TrustedRunScope, TrustedScope } from "../contract";
import type { PiSessionStore } from "./session-record";
import { aliasField, capacity, charge, type Cut, identifier, trusted, current, digest, get, key, plain, position, preview, put, Read, type ReadHost, type ReadLimits, source, updateTree, writeField } from "./read-index";
import type { Seat } from "./seat";
import { stampOf } from "./spent";
import { CUT_RESULTS, PASSED, QUEUED, VIEW, resultOf } from "./view";

function thread(scope: TrustedRunScope) {
  return key("talk", source(scope), scope.session);
}
function catalog(scope: TrustedScope) {
  return key("heads", source(scope));
}

interface Member {
  agent: string;
  conversation?: ConversationId;
  refreshInbox?: true;
  state: "ready" | "indexing" | "unknown" | "overloaded";
  answered?: number;
}

interface ThreadState {
  order?: "entry";
  historyOwner?: string;
  head: TalkHead;
  writer?: string;
  closing?: string;
  seq: number;
  latest?: { run: string; generation: string };
  beforePrevious?: string;
  activeAgent?: string;
  ended?: string;
  members: Member[];
}

// Pi allocates entry IDs across the store. A shared fork prefix can
// appear in several members, whose recorded order breaks that tie.
export function talkPosition(entry: number, member: number, part: number) {
  return "0" + position(entry) + position(member) + position(part);
}

function entries(name: string) {
  return key(name, "entry-order");
}

export async function threadHead(seat: Seat, scope: TrustedRunScope) {
  return (await get<ThreadState>(seat, thread(scope)))?.head;
}

/** Local takeover must match the current writer's complete open member,
 * including the trace named by ABOUT or its still-unclaimed successor. */
export async function interruptedHead(tx: Tx, scope: TrustedRunScope, conversation: ConversationId, agent: string, run: string, claiming?: string) {
  const state = await current<ThreadState>(tx, thread(scope));
  if (!state || state.closing || state.writer || state.order !== "entry" || state.activeAgent !== agent ||
      !state.members.some(m => m.agent === agent && m.conversation === conversation && m.state === "ready")) return;
  const { head, latest } = state;
  if (!latest || latest.generation !== scope.generation || head.generation !== latest.generation ||
      head.latestRun !== latest.run || state.ended === latest.run || state.ended === run ||
      head.view.state !== "open" || head.view.session !== scope.session || head.view.chat !== scope.chat ||
      head.indexState !== "ready" || (claiming ? latest.run !== claiming :
        head.stoppable?.run !== latest.run || head.stoppable.generation !== latest.generation) ||
      (latest.run !== run && head.previousRun !== run)) return;
  return head;
}

/** The abandoned opening never owned the placement. Keep Stop aimed at
 * the actual run even if the trace never reached a first resumed event. */
export async function pauseTakeover(tx: Tx, scope: TrustedRunScope, run: string, failures: number) {
  const state = (await current<ThreadState>(tx, thread(scope)))!;
  const { head } = state;
  if (head.latestRun !== run) {
    head.previousRun = state.beforePrevious;
    head.latestRun = run;
    state.latest = { run, generation: scope.generation };
  }
  head.stoppable = state.latest;
  delete head.view.run;
  head.restartFailures = failures;
  await save(tx, scope, state);
}

// A chatless aggregate has its own independent grant and place. Never
// expose the local thread's one-item tree as the user's catalog.
export async function mirrorHead(tx: Tx, scope: TrustedRunScope, store: string, origin: string, head: TalkHead) {
  const proof = key(catalog(scope), "aggregate");
  const identity = key(scope.session, store);
  const selected = await current<string>(tx, proof);
  if (selected !== undefined && selected !== identity) throw new Error("talk-catalog");
  if (!selected) await put(tx, proof, identity);
  const address = key(proof, head.view.session);
  const prior = await current<{ origin: string; seq: string; rev: string }>(tx, address);
  if (prior) {
    if (prior.origin !== origin || (head.activitySeq === prior.seq && head.rev !== prior.rev)) throw new Error("talk-origin");
    if (BigInt(head.activitySeq) <= BigInt(prior.seq)) return;
  }
  await indexHead(tx, scope, head);
  await put(tx, address, { origin, seq: head.activitySeq, rev: head.rev });
}

export async function aggregate(seat: Seat, scope: TrustedRunScope, store: string) {
  return await get<string>(seat, key(catalog(scope), "aggregate")) === key(scope.session, store);
}

// A parked Stop may advance an existing projection, never seed a catalog
// or infer the selected session from another thread on the same shelf.
export async function matchesMirror(tx: Tx, scope: TrustedRunScope, store: string, origin: string, head: TalkHead) {
  const proof = key(catalog(scope), "aggregate");
  if (await current<string>(tx, proof) !== key(scope.session, store)) return false;
  const prior = await current<{ origin: string; seq: string; rev: string }>(tx, key(proof, head.view.session));
  if (prior?.origin !== origin || prior.seq !== head.activitySeq || prior.rev !== head.rev) return false;
  const row = await current<TalkHead>(tx, key(catalog(scope), head.view.session, head.rev));
  return !!row && digest(row) === digest(head);
}

export async function indexHead(tx: Tx, scope: TrustedScope, head: TalkHead): Promise<void> {
  const id = key(catalog(scope), head.view.session, head.rev);
  const old = await current<TalkHead>(tx, id);
  if (old) {
    if (digest(old) !== digest(head)) throw new Error("talk-revision");
    return;
  }
  await put(tx, id, head);
  const pos = position(head.view.opened) + ":" + head.view.session;
  await updateTree(tx, catalog(scope), new Map([[pos, id]]));
}

async function save(tx: Tx, scope: TrustedRunScope, state: ThreadState, edits = new Map<string, string | null>()) {
  const name = thread(scope);
  const old = await current<ThreadState>(tx, name);
  const { head, members } = state;
  head.indexState = members.some(m => m.state === "overloaded") ? "unavailable"
    : members.some(m => m.state === "unknown") ? "unknown"
    : members.some(m => m.state !== "ready") ? "indexing" : "ready";
  const cut = cutOf(state);
  if (edits.size || !old || digest(cutOf(old)) !== digest(cut)) {
    await updateTree(tx, entries(name), edits, cut);
    head.workRev = digest([head.workRev, cut, [...edits]]);
  }
  if (old && digest(old) === digest(state)) return;
  if (!old || digest(old.head) !== digest(head)) {
    head.activitySeq = `${BigInt(++state.seq)}`;
    head.rev = digest(head);
    await indexHead(tx, scope, head);
  }
  await put(tx, name, state);
}

// The record owns the order of conversations. An unvisited member prevents
// an incomplete catch-up from advertising a ready thread.
export async function beginTalk(tx: Tx, scope: TrustedRunScope, view: TalkView, limits: ReadLimits, run?: string,
  agents: readonly string[] = [view.agent], active = view.agent, arrival?: { writer: string; sessions: PiSessionStore; existing: boolean },
  historyOwner?: string, predecessor?: string) {
  if (!trusted(scope) || !identifier(scope.session) || scope.session !== view.session || scope.chat !== view.chat) throw new Error("talk-scope");
  const max = capacity(limits);
  if (charge([view, agents], max) < 0) throw new RangeError("talk-budget");
  const { first, run: _live, ...summary } = view;
  const name = thread(scope);
  const rev = digest(first);
  const detail = { space: scope.path.space, kind: "talk", id: "first", rev, digest: rev };
  const state: ThreadState = await current<ThreadState>(tx, name) ?? {
    seq: 0, members: [],
    head: { view: summary, first: { preview: preview(first, limits.preview), size: first.length, detail },
      generation: scope.generation, activitySeq: "0", rev, workRev: rev, indexState: "preparing" },
  };
  if (!state.seq) await writeField(tx, key(name, detail.id, rev, "text"), first, limits.chunk);
  const owner = historyOwner ?? arrival?.writer;
  if (owner && state.historyOwner && state.historyOwner !== owner) throw new Error("talk-writer");
  if (historyOwner) {
    if (state.writer && state.writer !== historyOwner) throw new Error("talk-writer");
    state.historyOwner = historyOwner;
  }
  if (!state.members || !agents.includes(active) || state.members.some((m, i) => agents[i] !== m.agent) ||
      !agents.every(identifier) || new Set(agents).size !== agents.length) throw new Error("talk-members");
  for (const agent of agents.slice(state.members.length)) state.members.push({ agent, state: "indexing" });
  // A live send can append to an older thread, but may not drain its
  // backlog. Leave the changed member for the next idle owner batch.
  const follow = !arrival?.existing || state.order === "entry" && state.head.indexState === "ready";
  if (!follow) {
    const member = state.members.find(m => m.agent === active)!;
    member.state = "indexing";
    member.refreshInbox = true;
  }
  if (!state.order) {
    // Rebuild a prior clock-ordered projection on a new tree. Its mutable
    // tail, inbox slots and cursor incarnation cannot advance this order.
    state.order = "entry";
    for (const member of state.members) {
      member.state = "indexing";
      delete member.answered;
    }
  }
  // Only admission of the next message can reopen. A finishing reply
  // refreshes metadata from the host record, which has no owner authority.
  let publish: (() => void) | undefined;
  if (arrival) {
    if (!run || (state.writer && state.writer !== arrival.writer)) throw new Error("talk-writer");
    if (state.closing) {
      if (!state.latest || state.latest.run === run) throw new Error("talk-reopen");
      publish = (await arrival.sessions.markTalk(tx, scope, state.latest.run, view.last, state.closing)).publish;
      delete state.closing;
    }
    state.writer = arrival.writer;
  }
  state.head.view = { ...summary, ...(state.head.view.run ? { run: state.head.view.run } : {}),
    ...(state.closing && { state: "closed" as const, last: Math.max(summary.last, state.head.view.last) }) };
  if (run && (state.latest?.run !== run || state.latest.generation !== scope.generation)) {
    if (state.head.latestRun !== run) {
      if (!predecessor) state.beforePrevious = state.head.previousRun;
      state.head.previousRun = predecessor ?? state.head.latestRun;
    }
    delete state.head.restartFailures;
    state.latest = { run, generation: scope.generation };
    state.activeAgent = active;
    state.head.latestRun = run;
    state.head.generation = scope.generation;
    delete state.head.view.run;
    delete state.head.stoppable;
  }
  await save(tx, scope, state);
  return { publish, follow };
}

export async function closeIndexedTalk(tx: Tx, scope: TrustedRunScope, writer: string, target: TalkCloseTarget,
  sessions: PiSessionStore, at: number, limits: ReadLimits) {
  const state = await current<ThreadState>(tx, thread(scope));
  if (!state || !trusted(scope) || state.writer !== writer || state.members.length > limits.scan ||
      charge(state, capacity(limits)) < 0 || state.closing || state.head.view.state !== "open" ||
      state.head.view.chat !== scope.chat || state.head.view.session !== target.id || target.id !== scope.session ||
      state.head.rev !== target.rev || state.head.generation !== target.generation || target.generation !== scope.generation ||
      !state.latest || state.latest.generation !== target.generation || state.latest.run !== state.head.latestRun) return;
  const closing = await sessions.markTalk(tx, scope, state.latest.run, at);
  state.closing = closing.id;
  state.head.view.state = "closed";
  state.head.view.last = at;
  await save(tx, scope, state);
  return { head: state.head, publish: closing.publish };
}

// A comparison for the private command writer while it holds its admission
// fence. Only the host can prove the owner intent and the live lease.
export async function matchesTalkStop(tx: Tx, scope: TrustedRunScope, target: Extract<LiveCommand, { kind: "stopTalk" }>, writer?: string): Promise<boolean> {
  if (!trusted(scope) || scope.session !== target.session || !target.run || !target.generation || !target.rev) return false;
  const state = await current<ThreadState>(tx, thread(scope));
  const head = state?.head;
  return (scope.chat !== undefined || (!!writer && state?.writer === writer)) &&
    head?.rev === target.rev && head.view.session === target.session && head.view.chat === scope.chat &&
    head.stoppable?.run === target.run && head.stoppable.generation === target.generation &&
    state?.latest?.run === target.run && state.latest.generation === target.generation;
}

// A placed request can precede the recorder's first batch. It advances
// only this thread's active target, never the trace or a member's progress.
type TalkStart = {
  run: string; generation: string; state: "active";
  writer: string; agent: string; conversation: ConversationId;
};

export async function noteRun(tx: Tx, scope: TrustedRunScope, run: RunHead | TalkStart) {
  const state = await current<ThreadState>(tx, thread(scope));
  if (!state || state.latest?.run !== run.run || state.latest.generation !== run.generation) {
    if ("writer" in run) throw new Error("talk-head");
    return;
  }
  const { head } = state;
  if ("writer" in run) {
    const member = state.members.find(m => m.agent === run.agent);
    if (state.writer !== run.writer || state.activeAgent !== run.agent || !member ||
        (member.conversation !== undefined && member.conversation !== run.conversation) ||
        state.ended === run.run || head.latestRun !== run.run || head.generation !== run.generation ||
        head.view.session !== scope.session || head.view.chat !== scope.chat) throw new Error("talk-head");
  }
  if (run.state === "unknown" || run.state === "preparing") return;
  if (state.ended === run.run || (head.stoppable &&
      ((run.state === "active" && head.view.run === run.run) || (run.state === "parked" && !head.view.run)))) return;
  if (run.state === "active" || run.state === "parked") {
    head.stoppable = state.latest;
    if (run.state === "active") head.view.run = run.run;
    else delete head.view.run;
  } else if (run.state === "ended") {
    state.ended = run.run;
    delete head.stoppable;
    delete head.restartFailures;
    delete head.view.run;
  }
  await save(tx, scope, state);
}

function cutOf(state: ThreadState): Cut {
  const { indexState, stoppable } = state.head;
  return {
    answers: state.members.map(member => member.answered ?? null),
    ...(stoppable ? { active: state.members.findIndex(m => m.agent === state.activeAgent), run: stoppable.run } : {}),
    ...(indexState === "ready" ? {} : { incomplete: indexState === "unavailable" ? "overloaded"
      : indexState === "unknown" ? "unknown" : "indexing" }),
  };
}

export interface TalkWriter {
  scope(scope: RunScope, run?: string): TrustedRunScope;
  limits(scope: TrustedScope): ReadLimits;
  // Called only on the owning seat, including for a catch-up after a restart.
  writable(scope: TrustedRunScope, seat: Seat): boolean;
  invocation?(scope: TrustedRunScope, conversation: ConversationId, assistant: number, call: string): string | null;
}

type Project = (entries: readonly EntryRecord[], agent: string, named: boolean, going: boolean) => TalkEntry[];
interface Row { pos: string; summary: TalkEntrySummary }
interface Tail { after?: number; part?: number; legacy?: boolean; queued: number; offset: number }
interface Given { id: string; taken?: boolean; passed?: boolean }

// The owner selects a single existing thread. The host record supplies
// its members, never a live run, command writer or permission to send.
export async function backfillTalk(seat: Seat, scope: TrustedRunScope, owner: string, view: TalkView,
  agents: string[], writer: TalkWriter, project: Project, conversationKey: (agent: string) => string, signal?: AbortSignal) {
  const check = () => {
    signal?.throwIfAborted();
    if (!writer.writable(scope, seat)) throw new Error("talk-authority");
  };
  const state = await get<ThreadState>(seat, thread(scope));
  check();
  if (state && (state.head.generation !== scope.generation || state.head.view.opened !== view.opened ||
      state.head.first?.detail.rev !== digest(view.first) || state.writer && state.writer !== owner ||
      state.historyOwner && state.historyOwner !== owner)) throw new Error("talk-origin");
  const start = !state?.order;
  const member = start ? agents[0] : state.members.find(m => m.state !== "ready")?.agent;
  if (!start && digest(state.members.map(m => m.agent)) !== digest(agents)) throw new Error("talk-members");
  if (!member) return state?.head;
  const conversation = await seat.find(conversationKey(member), seat.own);
  check();
  if (conversation === undefined) return;
  if (start) await seat.harness.commit(async tx => {
    check();
    await beginTalk(tx, scope, view, writer.limits(scope), undefined, agents, view.agent, undefined, owner);
    check();
  }, seat.own);
  check();
  await new TalkIndex(seat, scope, conversation, member, writer, project).batch(signal, true);
  check();
  return threadHead(seat, scope);
}

export class TalkIndex {
  constructor(readonly seat: Seat, readonly scope: TrustedRunScope, readonly conversation: ConversationId,
    readonly agent: string, readonly writer: TalkWriter, readonly project: Project) {}

  #dirtyInbox = true;

  async batch(signal?: AbortSignal, resume = false): Promise<boolean> {
    const { seat, conversation, scope, writer, agent } = this;
    const name = thread(scope);
    const origin = key(name, conversation);
    const projection = key(entries(name), conversation);
    const limits = writer.limits(scope);
    const max = capacity(limits);
    let remaining = max;
    let visited = 0;
    const check = () => {
      signal?.throwIfAborted();
      if (!writer.writable(scope, seat) || seat.readOnly) throw new Error("talk-authority");
    };
    check();
    return seat.harness.commit(async tx => {
      check();
      const state = await current<ThreadState>(tx, name);
      if (state?.order !== "entry" || !trusted(scope)) throw new Error("talk-head");
      const ordinal = state.members.findIndex(member => member.agent === agent);
      const member = state.members[ordinal];
      if (!member || (member.conversation !== undefined && member.conversation !== conversation) ||
          state.members.some(m => m !== member && m.conversation === conversation)) throw new Error("talk-member");
      member.conversation = conversation;
      const tailId = key(projection, "tail");
      const tail: Tail = await current<Tail>(tx, tailId) ?? { queued: 0, offset: 0 };
      const prior = digest(tail);
      if (member.refreshInbox || !resume && this.#dirtyInbox) {
        delete member.refreshInbox;
        tail.offset = 0;
        this.#dirtyInbox = false;
      }
      let pending = false;
      let overloaded = false;
      const edits = new Map<string, string | null>();
      const store = async (row: Row, fields: Record<string, string>) => {
        check();
        const { summary, pos } = row;
        const rev = summary.revision;
        for (const [field, value] of Object.entries(fields)) {
          await writeField(tx, key(name, summary.id, rev, field), value, limits.chunk, 0, true, signal);
        }
        const id = key(name, summary.id, rev);
        await put(tx, id, summary);
        await put(tx, key(projection, summary.id), row);
        edits.set(pos, id);
      };
      const add = async (entry: TalkEntry, pos: string, assistant?: number, queued = false, run?: string, interrupted = false) => {
        check();
        const rev = digest([origin, entry, run, interrupted]);
        const detail = { space: scope.path.space, kind: "talk", id: entry.id, rev, digest: rev };
        const line = entry.kind === "tool" ? JSON.stringify(entry.arguments) : entry.text;
        const base = {
          id: entry.id, at: entry.at, run, revision: rev, detail, excerpt: preview(line, limits.preview),
          truncated: { [entry.kind === "tool" ? "arguments" : "text"]: line.length,
            ...(entry.kind === "agent" && entry.thinking !== undefined ? { thinking: entry.thinking.length } : {}) },
        };
        if (entry.kind === "tool" && assistant !== undefined) {
          const invocation = writer.invocation?.(scope, conversation, assistant, entry.call) ?? null;
          const summary: TalkEntrySummary = { ...base, role: "tool", agent: entry.agent, call: entry.call, tool: entry.tool,
            invocation, result: null, state: "pending", placement: "placed" };
          const link = key(projection, assistant, entry.call);
          const old = await current<string>(tx, link);
          await put(tx, link, old !== undefined && old !== entry.id ? "" : entry.id);
          await store({ pos, summary }, { arguments: line });
          member.answered = assistant;
        } else if (entry.kind === "agent") {
          const summary: TalkEntrySummary = { ...base, role: "agent", agent: entry.agent, state: interrupted ? "interrupted" : entry.error ? "failed" : "completed", placement: "placed" };
          await store({ pos, summary }, { text: entry.text, ...(entry.thinking !== undefined ? { thinking: entry.thinking } : {}) });
          member.answered = assistant;
        } else if (entry.kind === "user") {
          const summary: TalkEntrySummary = { ...base, role: "user", state: "pending",
            placement: queued ? "queued" : entry.steer ? "steer" : entry.followUp ? "followUp" : "placed" };
          await store({ pos, summary }, { text: entry.text });
        }
      };
      // Pi's scan API has a row cap only. Fetch a single fork-visible row
      // before charging it, so one outsized message cannot expand a whole page.
      do {
        check();
        const page = await tx.scanEntries({
          conversationId: conversation, order: "ascending",
          ...(tail.after !== undefined ? { minEntryId: (tail.after + 1) as EntryId } : {}),
        }, 1);
        const entry = page.items[0];
        if (!entry) break;
        pending = !!page.next;
        const left = charge(entry, remaining, signal);
        if (left < 0 && visited) { pending = true; break; }
        if (left < 0) {
          overloaded = true;
          break;
        }
        visited++;
        remaining = left;
        const previous = tail.after;
        tail.after = entry.id;
        const offset = tail.part ?? 0;
        delete tail.part;
        const exhausted = (i: number) => {
          if (i === offset) return false;
          if (visited < limits.scan) {
            visited++;
            return false;
          }
          tail.part = i;
          tail.after = previous;
          pending = true;
          return true;
        };
        if (entry.kind === "pi.tool-result") {
          const answer = resultOf(entry);
          const task = entry.byTaskId !== undefined ? await tx.task(entry.byTaskId) : undefined;
          const input = task?.input as { kind?: string; assistant?: number; callId?: string } | undefined;
          if (!answer || task?.kind !== "pi.tool" || task.conversationId !== entry.conversationId ||
              input?.kind !== "model" || input.assistant === undefined || input.callId !== answer.toolCallId) continue;
          check();
          const id = await current<string>(tx, key(projection, input.assistant, input.callId));
          const row = id ? await current<Row>(tx, key(projection, id)) : undefined;
          if (!row || row.summary.role !== "tool" || row.summary.tool !== answer.toolName || row.summary.result !== null) continue;
          row.summary.invocation ??= writer.invocation?.(scope, conversation, input.assistant, input.callId) ?? null;
          const summary = row.summary;
          const cut = CUT_RESULTS.has(answer);
          const text = cut ? "" : answer.content.flatMap(p => p.type === "text" ? [p.text] : []).join("");
          const rev = digest([summary.revision, entry.id, text, answer.isError, cut]);
          await aliasField(tx, key(name, summary.id, summary.revision, "arguments"), key(name, summary.id, rev, "arguments"));
          summary.result = { space: scope.path.space, kind: "talk-result", id: summary.id, rev, digest: digest(text) };
          summary.state = cut ? "interrupted" : answer.isError ? "failed" : "completed";
          summary.detail = { ...summary.detail, rev, digest: rev };
          summary.revision = rev;
          summary.truncated = { ...summary.truncated, answer: text.length };
          await store(row, { answer: text });
          continue;
        }
        if (entry.kind === QUEUED) {
          const data = entry.data;
          const id = data && typeof data === "object" && !Array.isArray(data) && data["id"];
          const [part] = this.project([entry], agent, true, true);
          if (!identifier(id) || part?.kind !== "user" || await current<Given>(tx, key(projection, "given", id))) {
            tail.legacy = true;
            continue;
          }
          await put(tx, key(projection, "given", id), { id: part.id });
          await add(part, talkPosition(entry.id, ordinal, 0));
          continue;
        }
        if (entry.kind === PASSED || entry.kind === VIEW) {
          const data = entry.data;
          const placed = entry.kind === VIEW;
          const ids = data && typeof data === "object" && !Array.isArray(data) ? data[placed ? "placed" : "ids"] : undefined;
          const given = Array.isArray(ids) ? ids : [];
          if (ids !== undefined && !Array.isArray(ids) || given.length && !placed &&
              (!data || typeof data !== "object" || Array.isArray(data) ||
                typeof data["size"] !== "number" || typeof data["room"] !== "number")) {
            tail.legacy = true;
            continue;
          }
          const editsOf = placed ? [] : entry.edits ?? [];
          for (let i = offset; i < given.length + editsOf.length; i++) {
            if (exhausted(i)) break;
            check();
            let row: Row | undefined;
            if (i < given.length) {
              if (!identifier(given[i])) { tail.legacy = true; continue; }
              const address = key(projection, "given", given[i]);
              const link = await current<Given>(tx, address);
              if (!link) { tail.legacy = true; continue; }
              if (link.taken || link.passed) continue;
              row = await current<Row>(tx, key(projection, link.id));
              if (row?.summary.role !== "user") { tail.legacy = true; continue; }
              // A cumulative view may name the input again. Move its
              // original ID once, where the first view took it.
              if (placed) {
                edits.set(row.pos, null);
                row.pos = talkPosition(entry.id, ordinal, i);
                link.taken = true;
              } else link.passed = true;
              await put(tx, address, link);
            } else {
              const edit = editsOf[i - given.length]!;
              row = await current<Row>(tx, key(projection, agent + ":" + edit.target + ".0"));
              if (row?.summary.role !== "user") continue;
            }
            if (!placed) {
              row.summary.state = "failed";
              row.summary.placement = "tooLarge";
            }
            const id = key(name, row.summary.id, row.summary.revision, placed ? "placed" : "passed");
            await put(tx, key(projection, row.summary.id), row);
            await put(tx, id, row.summary);
            edits.set(row.pos, id);
          }
          continue;
        }
        const parts = this.project([entry], agent, true, true);
        for (let i = offset; i < parts.length; i++) {
          if (exhausted(i)) break;
          const part = parts[i]!;
          const pos = talkPosition(entry.id, ordinal, Number(part.id.slice(part.id.lastIndexOf(".") + 1)));
          const message = entry.model?.[0];
          await add(part, pos, entry.id, false, message?.role === "assistant" ? stampOf(message)?.run : undefined,
            message?.role === "assistant" && message.stopReason === "aborted");
        }
      } while (pending && visited < limits.scan && remaining > 0);
      check();
      if (!pending && !overloaded) {
        const inbox = await tx.doc(InboxDoc, conversation);
        if (tail.offset >= tail.queued && tail.queued !== inbox.items.length) tail.offset = 0;
        const end = Math.max(tail.queued, inbox.items.length);
        let stop = tail.offset;
        while (stop < end && visited < limits.scan && remaining > 0) {
          check();
          const i = stop;
          const item = inbox.items[i];
          const left = charge(item, remaining, signal);
          if (left < 0 && visited) break;
          if (left < 0) {
            overloaded = true;
            break;
          }
          visited++;
          stop++;
          remaining = left;
          const slot = key(projection, "inbox", i);
          const old = await current<number | null>(tx, slot);
          const next = !item || item.mode === "write" || item.entry?.kind === "rph.said" ? null : item.id;
          if (next === old) continue;
          // Pi numbers submissions across conversations. Include the previous
          // inbox slot as a tie breaker so a shift retires only the old row.
          const queuedPosition = (id: number) => "1" + position(id) + position(i);
          if (old != null) edits.set(queuedPosition(old), null);
          await put(tx, slot, next);
          if (next === null || !item || item.mode === "write") continue;
          const message: Message = { role: "user", content: item.content, timestamp: 0 };
          const text = typeof message.content === "string" ? message.content : message.content.flatMap(p => p.type === "text" ? [p.text] : []).join("");
          await add({ kind: "user", id: agent + ":q." + item.id, at: state.head.view.last, text }, queuedPosition(next), undefined, true);
        }
        tail.queued = stop < end ? end : inbox.items.length;
        tail.offset = stop;
        pending = stop < end;
      }
      if (digest(tail) !== prior) await put(tx, tailId, tail);
      member.state = overloaded ? "overloaded" : tail.legacy ? "unknown" : pending ? "indexing" : "ready";
      await save(tx, scope, state, edits);
      check();
      return pending && !overloaded;
    }, seat.own).catch(error => {
      // Pi rolled back the durable tail, so retry the inbox from its first slot.
      this.#dirtyInbox = true;
      throw error;
    });
  }

  // No Session calls inside the observer. Fold bursts into one sweep and yield
  // between commits. The owner drains before releasing its existing hold.
  follow() {
    let dirty = true;
    let running: Promise<void> | undefined;
    let failed: unknown;
    const drain = async () => {
      while (dirty) {
        dirty = false;
        if (await this.batch()) dirty = true;
        if (dirty) await new Promise<void>(resolve => setImmediate(resolve));
      }
    };
    const kick = () => {
      dirty = true;
      running ??= Promise.resolve().then(drain).catch(error => { failed = error; }).finally(() => {
        running = undefined;
        if (dirty && !failed) kick();
      });
    };
    const watch = this.seat.harness.observeCommits({
      advance: ({ changes }) => {
        if (changes.some(c => c.type === "submission" && c.value.conversationId === this.conversation)) this.#dirtyInbox = true;
        if (changes.some(c => (c.type === "entry" || c.type === "submission") && c.value.conversationId === this.conversation)) kick();
      },
      end: () => {},
    });
    kick();
    return async () => {
      watch.detach();
      while (running) await running;
      if (failed) throw failed;
    };
  }
}

export function talkReads(host: ReadHost, live: (scope: TrustedRunScope, run: string, generation: string) => "active" | "parked" | "unknown", newest = false) {
  const present = (scope: TrustedRunScope, value: TalkHead) => {
    const head = plain(value);
    delete head.view.run;
    const target = head.stoppable;
    if (target) {
      const status = live(scope, target.run, target.generation);
      if (status === "active") head.view.run = target.run;
      else if (status === "unknown") delete head.stoppable;
    }
    return head;
  };
  return {
    head(scope, budget = {}) {
      return new Read(host, scope, budget).run<TalkHead | { unavailable: import("../contract").Unavailable }>("summary", unavailable => ({ unavailable }), async seat => {
        if (!identifier(scope.session)) return { unavailable: "forbidden" };
        const state = await get<ThreadState>(seat, thread(scope));
        if (!state) return { unavailable: "unknown" };
        const head = present(scope, state.head);
        const target = state.head.stoppable;
        if (scope.grant.kind === "local" && head.restartFailures) {
          const conversation = state.members.find(m => m.agent === state.activeAgent)?.conversation;
          if (conversation !== undefined && target?.run && target.run === head.latestRun &&
              target.generation === scope.generation && seat.parkedTalk(conversation, scope, target.run)) head.stoppable = target;
          else delete head.restartFailures;
        }
        if (!state.order) head.indexState = "indexing";
        return head;
      });
    },
    heads(user, where, request) {
      const { scope } = where;
      return new Read(host, scope, request).page<TalkHead>(catalog(scope), request, {
        reverse: true, ...(user !== scope.user || where.chat !== (scope.chat ?? null) ? { invalid: "forbidden" } : {}),
        select: head => present({ ...scope, session: head.view.session } as TrustedRunScope, head),
      });
    },
    async page(scope, request) {
      const page = await new Read(host, scope, request).page<TalkEntrySummary>(entries(thread(scope)), request, {
        reverse: newest,
        invalid: !identifier(scope.session) ? "forbidden" : undefined,
        empty: async seat => {
          const state = await get<ThreadState>(seat, thread(scope));
          return state && !state.order ? "indexing" : state ? cutOf(state).incomplete ?? "unknown" : "unknown";
        },
        select(row, pos, cut) {
          if (request.agent !== undefined && (row.role === "user" || row.agent.id !== request.agent)) return;
          const copy = plain(row);
          if (request.fields === "none") delete copy.excerpt;
          if (copy.role === "tool" && copy.state === "pending" && (!copy.run || copy.run !== cut?.run)) {
            // The run can be known to have ended without evidence of how
            // this invocation settled. Only a linked result proves its outcome.
            copy.state = "unknown";
          }
          if (copy.role === "user" && copy.placement !== "tooLarge" && copy.placement !== "queued") {
            const ordinal = Number(pos.slice(17, 33));
            const entry = Number(pos.slice(1, 17));
            const answered = cut?.answers?.[ordinal];
            if (answered === undefined) copy.state = copy.placement = "unknown";
            else if (answered !== null && entry < answered) copy.state = "completed";
            else if (cut?.active !== ordinal) {
              copy.placement = "unanswered";
              copy.state = "interrupted";
            }
          }
          return copy;
        },
      });
      if (newest) page.items.reverse();
      return page;
    },
    entryRange(scope, id, field, revision, from, to, budget = {}) {
      return new Read(host, scope, budget).range(key(thread(scope), id, revision, field), field, revision, from, to,
        ![scope.session, id, revision].every(identifier) || !["text", "thinking", "arguments", "answer"].includes(field)
          ? { invalid: "forbidden" } : {});
    },
  } satisfies Required<Pick<TalksApi, "head" | "heads" | "page" | "entryRange">>;
}
