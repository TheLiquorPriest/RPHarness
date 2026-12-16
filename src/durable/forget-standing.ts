// §5.1, carry 8. Identify one standing record by Pi's unique document incarnation.
// Pi owns conversation ancestry, withdrawal, the removal transaction and cache
// eviction. Only RPH knows which session documents and passive words belong to it.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  InboxDoc, ROOT_CONVERSATION_ID, type ConversationId, type SessionDocumentAddress, type Cursor, type DocumentRecord,
  type Storage, type SubmissionId, type Tx,
} from "@earendil-works/pi-durable";
import { family } from "../harness/controls/identity";
import type { ForgetStandingResult, WaitRecord } from "../contract";
import { reporterInput } from "./recovery";
import { isParkedListenCheckpoint, isParkedSayCheckpoint, LEFT_SAID, saidDataOf, SAID } from "./said";
import { KEYS, type Seat, TOOLS } from "./seat";
import { INDEX, type IndexDoc, ITEM, STRETCH, TEXT, WINDOW } from "./standing";

const WAIT = family("rph.live-wait");

export type Refusal = Extract<ForgetStandingResult, { forgot: false }>["why"];
export class StandingRefusal extends Error {
  constructor(readonly why: Refusal) {
    super(why);
  }
}

function requireProof(ok: unknown, why: Refusal = "unresolved"): asserts ok {
  if (!ok) throw new StandingRefusal(why);
}

/** A newly branched chat can inherit the same numeric document id. */
export function standingIncarnation(user: string, chat: string | undefined, record: DocumentRecord) {
  return createHash("sha256").update(JSON.stringify([user, chat, record.key, record.id, record.createdAt])).digest("hex");
}

/** Bind to the existing seat's Pi Storage. No new connection and no write surface. */
export function standingReader(storage: Pick<Storage, "findDocument" | "scanDocuments" | "scanSubmissions">) {
  const scope = { kind: "session" } as const;
  return {
    async incarnation(seat: Seat, user: string, key: string) {
      const record = await storage.findDocument({ scope, kind: INDEX.definition.kind, key }, "current", seat.own);
      if (!record || record.key !== key) return undefined;
      return standingIncarnation(user, seat.chat, record);
    },
    summary(context: Seat["own"], key: string) {
      return storage.findDocument({ scope, kind: INDEX.definition.kind, key }, "current", context);
    },
    summaries(context: Seat["own"], limit: number, cursor?: Cursor) {
      return storage.scanDocuments({ scope, kind: INDEX.definition.kind, at: "current" }, limit, cursor, context);
    },
    async cut(seat: Seat, key: string) {
      return !!await storage.findDocument({ scope, kind: "rph.standing-cutoff", key }, "current", seat.own);
    },
    async keys(seat: Seat, kind: string, limit: number) {
      return storage.scanDocuments({ scope, kind, at: "current" }, limit, undefined, seat.own);
    },
    async submissions(seat: Seat, conversationId: ConversationId, status: "queued" | "placed", limit: number) {
      return storage.scanSubmissions({ conversationId, status }, limit, undefined, seat.own);
    },
  };
}
export type StandingReader = ReturnType<typeof standingReader>;

export interface StandingRemoval {
  head?: ConversationId;
  conversations: ConversationId[];
  documents: SessionDocumentAddress[];
  passive: { conversation: ConversationId; id: SubmissionId }[];
  letGo: { words: number; payloads: number };
}

/** Refuse incomplete proofs. In particular a single passive queue makes
 * Harness.forget(plan) report busy even when a second task also holds the
 * target. Prove absence of every other blocker before withdrawing anything. */
export async function planStanding(seat: Seat, read: StandingReader, key: string, limit: number, aliases = new Set([key])) {
  let left = limit;
  function visit(count: number) {
    left -= count;
    requireProof(Number.isSafeInteger(left) && left >= 0);
  }
  function page<T>(result: { items: readonly T[]; next?: unknown }) {
    visit(result.items.length);
    requireProof(result.next === undefined);
    return result.items;
  }
  async function keys(kind: string) {
    return page(await read.keys(seat, kind, left + 1)).map((record) => {
      requireProof(record.key);
      return record.key;
    });
  }
  visit(1);
  const { harness, own } = seat;
  const address = `standing:${key}`;
  const index = await harness.snapshot(INDEX, key, own);
  requireProof(index, "none");
  const head = await seat.find(address, own);
  const roots = new Set<ConversationId>();
  function checkIndex(doc: Readonly<IndexDoc>) {
    for (const ids of [doc.stretches, doc.open, doc.inbox]) {
      requireProof(Array.isArray(ids));
      visit(ids.length);
      requireProof(ids.every((id) => typeof id === "string" && id));
    }
    requireProof(doc.conversations === undefined || Array.isArray(doc.conversations));
    visit(doc.conversations?.length ?? 0);
  }
  checkIndex(index);
  if (head !== undefined) roots.add(head);
  for (const id of index.conversations ?? []) roots.add(id as ConversationId);
  requireProof(head !== undefined || (!roots.size && !index.stretches.length && !index.inbox.length && !index.open.length));
  const documents: SessionDocumentAddress[] = [{ kind: INDEX.definition.kind, key }];
  if (head !== undefined) documents.push({ kind: KEYS.definition.kind, key: address });
  const inboxIds = new Set(index.inbox);
  const items = new Set([...inboxIds, ...index.open]);
  const stretches = new Set(index.stretches);
  const unchanged: ((tx: Tx) => Promise<void>)[] = [];
  function compareDoc(value: unknown, expected: unknown) {
    requireProof(isDeepStrictEqual(JSON.parse(JSON.stringify(value)), expected), "stale");
  }
  const texts = new Set<string>();
  // A legacy text address can be shared. Only window things name TEXT
  // documents. A handed-item hash alone does not establish ownership.
  async function windowHashes(id: string, ours: boolean) {
    const snapshot = await harness.snapshot(WINDOW, id, own);
    if (ours && snapshot) unchanged.push(async tx => compareDoc(await tx.doc(WINDOW, id, null), snapshot));
    const kept = snapshot?.kept;
    if (kept === undefined) return;
    requireProof(kept && typeof kept === "object" && !Array.isArray(kept));
    if (kept.things === undefined) return;
    requireProof(Array.isArray(kept.things));
    visit(kept.things.length);
    for (const thing of kept.things) {
      requireProof(thing && typeof thing === "object" && !Array.isArray(thing));
      const hash = thing.textHash;
      if (hash === undefined) continue;
      requireProof(typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
      if (ours) texts.add(hash);
      else texts.delete(hash);
    }
  }
  for (const id of stretches) {
    const stretch = await harness.snapshot(STRETCH, id, own);
    requireProof(stretch?.id === id && typeof stretch.status === "string" && Array.isArray(stretch.took));
    requireProof(stretch.status !== "working", "at-work");
    requireProof(["done", "asked", "limit", "stopped", "failed", "cut"].includes(stretch.status));
    unchanged.push(async tx => compareDoc(await tx.doc(STRETCH, id, {}), stretch));
    await windowHashes(id, true);
    requireProof(stretch.conversation === undefined || roots.has(stretch.conversation as ConversationId));
    visit(stretch.took.length);
    for (const item of stretch.took) {
      requireProof(typeof item === "string" && item);
      items.add(item);
    }
    documents.push({ kind: STRETCH.definition.kind, key: id }, { kind: WINDOW.definition.kind, key: id });
  }

  if (texts.size) {
    for (const name of await keys(WINDOW.definition.kind)) {
      if (!stretches.has(name)) await windowHashes(name, false);
    }
    for (const name of texts) documents.push({ kind: TEXT.definition.kind, key: name });
  }

  const letGo = { words: 0, payloads: 0 };
  const counted = new Set<string>();
  function count(data: { id: string; to: string; wake: boolean; waits?: boolean } | undefined) {
    requireProof(data && data.to === key && !counted.has(data.id));
    requireProof(!data.waits, "dependent");
    counted.add(data.id);
    if (data.wake) letGo.words++;
    else letGo.payloads++;
  }
  const open = new Set(index.open);
  for (const id of items) {
    const item = await harness.snapshot(ITEM, id, own);
    // Current stretches keep ids of Pi inputs without separate rph.inbox rows.
    if (!item) {
      requireProof(!open.has(id) && !inboxIds.has(id));
      continue;
    }
    unchanged.push(async tx => compareDoc(await tx.doc(ITEM, id, {}), item));
    requireProof(item.id === id && item.to === key);
    if (item.taken !== undefined) {
      const taken = item.taken;
      requireProof(taken && typeof taken === "object" && !Array.isArray(taken));
      requireProof(typeof taken.stretch === "string" && stretches.has(taken.stretch));
    }
    if (open.has(id) && item.taken === undefined) count(saidDataOf({ kind: SAID, data: item }));
    documents.push({ kind: ITEM.definition.kind, key: id });
  }

  // Bound the graph Pi itself will visit. Ownership and fork ancestry are
  // separate. Only the former includes a descendant in the removal.
  function independent(name: string) {
    requireProof(typeof name === "string" && name.length);
    requireProof(!aliases.has(name) && !(name.startsWith("@") && aliases.has(name.slice(1))), "dependent");
  }
  async function owned(tx: Tx) {
    const all = page(await tx.scanConversations({}, left + 1));
    const byId = new Map(all.map((row) => [row.id, row]));
    for (const id of roots) requireProof(id !== ROOT_CONVERSATION_ID && byId.has(id) && !byId.get(id)?.owner);
    const going = new Set(roots);
    for (const row of all) if (row.owner && going.has(row.owner.conversationId)) going.add(row.id);
    for (const id of going) requireProof(!seat.isTaken(id), "at-work");
    for (const status of ["pending", "running", "waiting", "sleeping", "completing"] as const) {
      for (const task of page(await tx.scanTasks({ status }, left + 1))) {
        requireProof(!going.has(task.conversationId), "at-work");
        const helper = reporterInput(task);
        if (helper) independent(helper.callerKey);
        const state = task.state;
        if (task.kind === "pi.tool" && state.status === "sleeping") {
          const tool = state.checkpoint as { phase?: string; checkpoint?: unknown } | undefined;
          if (tool?.phase === "parked") {
            const cp = tool.checkpoint;
            if (isParkedSayCheckpoint(cp)) {
              visit(cp.waitingOn.length);
              independent(cp.callerKey);
              cp.waitingOn.forEach(independent);
            } else if (isParkedListenCheckpoint(cp)) {
              visit(cp.from.length + cp.until.length);
              independent(cp.callerKey);
              cp.from.forEach(independent);
              cp.until.forEach(independent);
            }
          }
        }
        const on = state.status === "waiting" ? state.on : "wake" in state && state.wake?.reason === "tasks" ? state.wake.ended : [];
        visit(on.length);
        for (const id of on) {
          const other = await tx.task(id);
          requireProof(other);
          requireProof(!going.has(other.conversationId), "dependent");
        }
      }
    }
    return [...going];
  }
  const conversations = await harness.commit(owned, own);
  const going = new Set(conversations);
  for (const id of conversations) documents.push({ kind: TOOLS.definition.kind, key: String(id) });
  for (const other of await keys(KEYS.definition.kind)) {
    if (other === address) continue;
    const id = await seat.find(other, own);
    requireProof(id !== undefined);
    requireProof(!going.has(id), "dependent");
  }
  for (const other of await keys(INDEX.definition.kind)) {
    if (other === key) continue;
    const sibling = await harness.snapshot(INDEX, other, own);
    requireProof(sibling);
    checkIndex(sibling);
    requireProof(!sibling.conversations?.some((id) => going.has(id as ConversationId))
      && !sibling.stretches.some((id) => stretches.has(id))
      && !sibling.inbox.some((id) => items.has(id)) && !sibling.open.some((id) => items.has(id)), "dependent");
  }
  // Withdrawn off-path words are still passive. Never let turnShown restore
  // them on a conversation Pi retained through a fork.
  const ids = new Set(conversations.map(String));
  const offPath = (name: string) => ids.has(name.slice(0, name.indexOf(":")));
  const withdrawn = (await keys(LEFT_SAID.definition.kind)).filter(offPath);
  for (const name of withdrawn) {
    const at = name.indexOf(":");
    if (at < 0 || !ids.has(name.slice(0, at))) continue;
    const doc = await harness.snapshot(LEFT_SAID, name, own);
    requireProof(Array.isArray(doc?.items));
    unchanged.push(async tx => compareDoc(await tx.doc(LEFT_SAID, name, null), doc));
    visit(doc.items.length);
    for (const item of doc.items) {
      requireProof(item && typeof item === "object" && !Array.isArray(item));
      count(saidDataOf({ kind: SAID, data: item.data }));
    }
    documents.push({ kind: LEFT_SAID.definition.kind, key: name });
  }
  const passive: StandingRemoval["passive"] = [];
  const queues = new Map<ConversationId, SubmissionId[]>();
  for (const id of conversations) {
    requireProof(!(await read.submissions(seat, id, "placed", 1)).items.length, "at-work");
    const queued = page(await read.submissions(seat, id, "queued", left + 1));
    const inbox = await harness.snapshot(InboxDoc, id, own);
    const pending = inbox?.items ?? [];
    requireProof(pending.length === queued.length);
    const byId = new Map(queued.map((row) => [row.id, row]));
    for (const item of pending) {
      const row = byId.get(item.id);
      requireProof(row && row.type === "input" && row.status === "queued");
      requireProof(item.mode !== "write" && item.startsRun === false, "at-work");
      requireProof(!row.notify && roots.has(id), "dependent");
      count(saidDataOf(item.entry));
      passive.push({ conversation: id, id: item.id });
    }
    queues.set(id, pending.map((item) => item.id));
  }

  const removal: StandingRemoval = { ...(head !== undefined ? { head } : {}), conversations, documents, passive, letGo };
  const planned = await harness.forget(conversations, { documents, plan: true }, own);
  if (planned.status === "planned") {
    requireProof(planned.conversations.length === going.size && planned.conversations.every((id) => going.has(id)), "stale");
  } else {
    requireProof(planned.status === "busy" && passive.length > 0
      && planned.conversations.every((id) => queues.get(id)?.length), "dependent");
  }

  return {
    removal,
    async compare(tx: Tx) {
      requireProof(isDeepStrictEqual(await owned(tx), conversations), "stale");
      for (const compare of unchanged) await compare(tx);
      // New sibling records or waits may have appeared while the host was
      // authenticating the effect. Enumerate bounded addresses again and
      // compare their actual values on this writer before accepting the cut.
      for (const name of await keys(KEYS.definition.kind)) {
        if (name !== address) requireProof(!going.has((await tx.doc(KEYS, name, 0)).id as ConversationId), "dependent");
        else requireProof(head !== undefined, "stale");
      }
      for (const name of await keys(INDEX.definition.kind)) {
        if (name === key) continue;
        const sibling = await tx.doc(INDEX, name, null);
        checkIndex(sibling);
        requireProof(!sibling.conversations?.some(id => going.has(id as ConversationId)) &&
          !sibling.stretches.some(id => stretches.has(id)) &&
          !sibling.inbox.some(id => items.has(id)) && !sibling.open.some(id => items.has(id)), "dependent");
      }
      if (texts.size) {
        for (const name of await keys(WINDOW.definition.kind)) {
          if (stretches.has(name)) continue;
          const kept = (await tx.doc(WINDOW, name, null)).kept;
          if (kept === undefined) continue;
          requireProof(kept && typeof kept === "object" && !Array.isArray(kept));
          if (kept.things === undefined) continue;
          requireProof(Array.isArray(kept.things));
          visit(kept.things.length);
          for (const thing of kept.things) {
            requireProof(thing && typeof thing === "object" && !Array.isArray(thing));
            requireProof(typeof thing.textHash !== "string" || !texts.has(thing.textHash), "dependent");
          }
        }
      }
      compareDoc((await keys(LEFT_SAID.definition.kind)).filter(offPath), withdrawn);
      for (const name of await keys(WAIT.definition.kind)) {
        const wait = (await tx.doc(WAIT, name, null)).state as unknown as { record?: WaitRecord } | undefined;
        if (!wait) continue;
        const w = wait.record;
        requireProof(w?.reason);
        if (w.ended !== undefined) continue;
        if (w.agent?.key) independent(w.agent.key);
        if (w.reason.on === "answer") {
          visit(w.reason.from.length);
          w.reason.from.forEach(independent);
        }
      }
      requireProof(isDeepStrictEqual(JSON.parse(JSON.stringify(await tx.doc(INDEX, key, null))), index), "stale");
      if (head !== undefined) requireProof((await tx.doc(KEYS, address, 0)).id === head, "stale");
      for (const [id, expected] of queues) {
        const rows = (await tx.doc(InboxDoc, id)).items;
        requireProof(rows.length === expected.length && rows.every((item, i) => item.id === expected[i]), "stale");
      }
      for (const { id, conversation } of passive) {
        const item = await tx.submission(id);
        requireProof(item?.conversationId === conversation && item.status === "queued" && !item.notify, "stale");
      }
    },
  };
}
