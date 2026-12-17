// One record of every session, in Pi Durable (task 4.90):
//
// - Each scene session's lead runs on its turn-line conversation(s) on the chat's `Seat`; Pi's own
//   entries (`pi.assistant`, `pi.tool-result`, `pi.compaction`, `rph.input`) are the one record of
//   messages, calls, results, and run compactions.
// - Harness data entries on the conversation record turn boundaries and marks: `rph.turn`,
//   `rph.intent`, `rph.closed`, `rph.spent`, `rph.halted`, `rph.compacted`, `rph.stretch`,
//   `rph.relaid`.
// - Storage-scoped session document `rph.session` (`scope: "session"`, keyed by session id, shared &
//   non-rewindable across forks) holds session-wide state: header/run metadata, `opened`/`opensWith`,
//   newest lead `Opening`s & Apply-now history, host compaction asks, owner undo-summary / undo-close
//   marks, left/shown turn marks, and the turns index (each turn's conversation id, first/last entry
//   id, parent turn, kind, played scope, spend/halt summary, and reply release cursors).
// - Line-scoped conversation document `rph.cache` (`scope: "conversation"`, `history: "rewindable"`,
//   `fork: "asOf"`) holds the session's standing cache entries per conversation so Pi forks inherit
//   the exact cache state as of the fork entry without walking a tree.
// - Legacy Build 4 `.jsonl` files and Build 2/3 `session:<id>` / `carried:session:<id>` `rph.session`
//   line chunks are read cleanly and merged as a read-only prefix before Pi's own entries; neither
//   is ever modified or deleted.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import {
  CompactionEntry,
  defineDoc,
  defineDocFamily,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type JsonObject,
  type Tx,
} from "@earendil-works/pi-durable";
import type {
  CompactionView,
  DurablePort,
  Effort,
  FileRead,
  FilesPort,
  HaltCause,
  Log,
  RunScope,
  Scope,
  SeatUnkept,
  SessionView,
  StorePort,
  TurnKind,
  TurnReleasePoint,
  Usage,
} from "../contract";
import { isMapping } from "../files/header";
import { chatSegment, idOfSegment, keySegment } from "../keys";
import { carriedLinesKey } from "./carry";
import { KEYS, type Seat } from "./seat";
import type { SeatOwner, SeatSettings, Seats } from "./seats";
import { stampOf } from "./spent";
import { entriesOf } from "./view";
import { recordedFromDetails, wasCut } from "./work";
import {
  beginsSession,
  joinedOnto,
  parseSession,
  SessionLog,
  type CachedEntry,
  type CallEntry,
  type ClosedEntry,
  type CompactedEntry,
  type HaltedEntry,
  type IntentEntry,
  type MessageEntry,
  type ResultEntry,
  type SessionEntry,
  type SessionHeader,
  type SpentEntry,
  type TurnEntry,
} from "../sessions/file";
import type { CarriedDrift, CarriedFile, SessionPiece, Unreadable } from "../sessions/book";
import { pathTurns, summaryStands } from "../sessions/carry";

/** Storage-scoped session document (`rph.session`, `scope: "session"`, keyed by session id). */
export const SESSION_DOC = defineDocFamily<JsonObject, null>({
  kind: "rph.session",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 16,
});

/** Line-scoped session cache document (`rph.cache`, `scope: "conversation"`, `fork: "asOf"`). */
export const CACHE_DOC = defineDoc<JsonObject>({
  kind: "rph.cache",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ entries: {} }),
  checkpointWhen: () => true,
});

/** Harness data entry kinds written directly onto Pi conversations. */
export const ENTRY_TURN = "rph.turn";
export const ENTRY_INTENT = "rph.intent";
export const ENTRY_CLOSED = "rph.closed";
export const ENTRY_SPENT = "rph.spent";
export const ENTRY_HALTED = "rph.halted";
export const ENTRY_COMPACTED = "rph.compacted";
export const ENTRY_STRETCH = "rph.stretch";
export const ENTRY_RELAID = "rph.relaid";

/** Legacy Build 2/3 entry kind holding JSONL line chunks on `session:<id>` / `carried:session:<id>`. */
const LEGACY_LINES = "rph.session";

/** Store key prefix mapping each session id to its root session id. */
const ROOTS = "durable/roots";

function rootKey(chat: string | undefined, session: string): string {
  return `${ROOTS}/${chatSegment(chat)}/${keySegment(session)}`;
}

/** One turn in `StoredSessionDoc.turns` (the turns index). */
export interface StoredTurnRecord {
  id: string;
  turn: string;
  kind: TurnKind;
  lead: string;
  /** Parent turn id (`null` for root / `parent: null`). */
  parentTurn: string | null;
  /** Optional Pi `EntryId` inside `parentTurn` where this turn forked (`beginAt`, RPE 4.75). */
  parentAtEntryId?: number;
  follows?: string;
  /** Legacy `.jsonl` parent entry id when parented to an earlier build's turn. */
  legacyParent?: string | null;
  played?: { chat: string; session: string };
  conversationId: number;
  firstEntryId: number;
  lastEntryId: number;
  at: number;
  seq: number;
  spent?: {
    id: string;
    at: number;
    usage: Usage;
    rounds?: number;
    limits?: { usage: Usage; rounds: number };
    runs?: string[];
    ms: number;
  };
  halted?: {
    id: string;
    at: number;
    cause: HaltCause;
    error?: JsonObject;
    limit?: JsonObject;
    shown: string;
    lead: { definition: string; connection: string; model: string; effort?: Effort };
    from: string;
    whole: boolean;
  };
  /** Release cursors recorded when this turn's reply went out (for RPE 4.75 `play_carry`). */
  release?: TurnReleasePoint;
  /** For a non-contiguous `turnShown` turn copied into a branch: inline projected entries. */
  copiedEntries?: SessionEntry[];
  /** True when this turn's `TurnEntry` and earlier work already stand in `legacyEntries` and only new Pi entries after `firstEntryId` are projected. */
  legacyContinued?: true;
}

export interface StoredCompactionRecord {
  id: string;
  turn: string;
  summary: string;
  kept: string;
  of?: "run";
  turns?: string[];
  reason?: "would-not-fit" | "background" | "refused" | "asked" | "fold";
  before?: number;
  after?: number;
  at: number;
  seq: number;
  conversationId?: number;
  entryId?: number;
}

export interface StoredClosingRecord {
  id: string;
  at: number;
  seq: number;
  turn?: string;
  by?: "user";
}

export interface StoredLeftMark {
  id: string;
  type: "left" | "shown";
  turn: string;
  at: number;
  seq: number;
}

export interface StoredOpeningEvent {
  id: string;
  type: "opening" | "applied";
  lead?: string;
  opening?: JsonObject;
  at: number;
  seq: number;
}

export interface StoredSessionDoc {
  v: 1;
  header: SessionHeader;
  seq: number;
  opened?: { id: string; at: number; seq: number; summary?: string };
  opensWith?: { id: string; at: number; seq: number; summary: string };
  openings: Record<string, { id: string; at: number; seq: number; opening: JsonObject }>;
  appliedSeq?: number;
  applied?: { id: string; at: number; seq: number }[];
  compactAsked?: { id: string; at: number; seq: number } | null;
  closings: StoredClosingRecord[];
  reopened: Record<string, { id: string; at: number; seq: number }>;
  turns: Record<string, StoredTurnRecord>;
  turnOrder: string[];
  leafTurn: string | null;
  left: Record<string, StoredLeftMark>;
  leftHistory?: StoredLeftMark[];
  replaced: Record<string, string>;
  compactions: StoredCompactionRecord[];
  uncompacted: Record<string, { id: string; at: number; seq: number }>;
  conversations: number[];
  activeConversation?: number;
  newestRun?: string;
  cachedFiles?: Record<string, string[]>;
  pendingBeginAt?: { forTurn: string; conversationId: number; entryId: number; fromTurn: string; at: number };
  /** Read-only snapshot of a pre-existing Build 4 `.jsonl` file when continued on Pi. */
  legacy?: {
    path: string;
    bytes: number;
    hash: string;
    text: string;
  };
}

export function isStoredSessionDoc(value: unknown): value is StoredSessionDoc {
  return isMapping(value) && value["v"] === 1 && isMapping(value["header"]) && typeof value["seq"] === "number" && isMapping(value["turns"]);
}

function plain<T>(value: T): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function cloneDoc(value: StoredSessionDoc): StoredSessionDoc {
  return JSON.parse(JSON.stringify(value)) as StoredSessionDoc;
}

function chatOf(scope: RunScope): { chat?: string } {
  return scope.chat === undefined ? {} : { chat: scope.chat };
}

export function emptySessionDoc(scope: RunScope, at: number, extra?: Partial<SessionHeader>): StoredSessionDoc {
  return {
    v: 1,
    header: { type: "session", version: 1, id: scope.session, user: scope.user, ...chatOf(scope), at, ...extra },
    seq: 0,
    openings: {},
    closings: [],
    reopened: {},
    turns: {},
    turnOrder: [],
    leafTurn: null,
    left: {},
    replaced: {},
    compactions: [],
    uncompacted: {},
    conversations: [],
  };
}

/** Reads a `CACHE_DOC` snapshot into a `Map<key, CachedEntry>`. */
export function cacheMapOf(raw: Readonly<JsonObject> | undefined, leftTurns?: ReadonlySet<string>): Map<string, CachedEntry> {
  const out = new Map<string, CachedEntry>();
  if (!isMapping(raw) || !isMapping(raw["entries"])) return out;
  for (const [key, value] of Object.entries(raw["entries"])) {
    if (!isMapping(value) || typeof value["id"] !== "string" || typeof value["turn"] !== "string" || typeof value["file"] !== "string" || typeof value["at"] !== "number") continue;
    if (leftTurns?.has(value["turn"]) === true) continue;
    out.set(key, {
      type: "cached",
      id: value["id"],
      parent: null,
      at: value["at"],
      turn: value["turn"],
      key,
      file: value["file"],
      ...(isMapping(value["meta"]) ? { meta: value["meta"] as JsonObject } : {}),
    });
  }
  return out;
}

/** Reads the session's `CACHE_DOC` from a Pi conversation. */
export async function readConversationCache(seat: Seat, conversationId: ConversationId, leftTurns?: ReadonlySet<string>): Promise<Map<string, CachedEntry>> {
  const raw = await seat.harness.snapshot(CACHE_DOC, conversationId, seat.own);
  return cacheMapOf(raw, leftTurns);
}

/** Writes one cache entry into `CACHE_DOC` on `conversationId` and records its filename in `SESSION_DOC.cachedFiles`. */
export async function writeConversationCache(seat: Seat, conversationId: ConversationId, sessionId: string, entry: CachedEntry): Promise<void> {
  await seat.harness.commit(async (tx) => {
    const cache = await tx.doc(CACHE_DOC, conversationId);
    const entries = isMapping(cache["entries"]) ? { ...(cache["entries"] as JsonObject) } : {};
    entries[entry.key] = plain({ id: entry.id, turn: entry.turn, key: entry.key, file: entry.file, ...(entry.meta !== undefined ? { meta: entry.meta } : {}), at: entry.at });
    cache["entries"] = entries;
    const raw = await tx.doc(SESSION_DOC, sessionId, null);
    if (isStoredSessionDoc(raw)) {
      const files = isMapping(raw["cachedFiles"]) ? { ...(raw["cachedFiles"] as Record<string, string[]>) } : {};
      const list = Array.isArray(files[entry.key]) ? [...files[entry.key]!] : [];
      if (!list.includes(entry.file)) {
        list.push(entry.file);
        files[entry.key] = list;
        raw["cachedFiles"] = files;
      }
    }
  }, seat.own);
}

/** Seeds `CACHE_DOC` on a fresh conversation from a legacy `.jsonl` cache map. */
export async function seedConversationCache(seat: Seat, conversationId: ConversationId, entries: ReadonlyMap<string, CachedEntry>): Promise<void> {
  if (entries.size === 0) return;
  await seat.harness.commit(async (tx) => {
    const cache = await tx.doc(CACHE_DOC, conversationId);
    const existing = isMapping(cache["entries"]) ? { ...(cache["entries"] as JsonObject) } : {};
    for (const [key, entry] of entries) {
      if (existing[key] === undefined) {
        existing[key] = plain({ id: entry.id, turn: entry.turn, key: entry.key, file: entry.file, ...(entry.meta !== undefined ? { meta: entry.meta } : {}), at: entry.at });
      }
    }
    cache["entries"] = existing;
  }, seat.own);
}

/** Projects Pi conversation entries for a single turn range into `SessionEntry[]` (never thinking). */
export function projectTurnEntries(
  turn: StoredTurnRecord,
  parentEntryId: string | null,
  convEntries: readonly EntryRecord[],
  effectiveStartAfterId: number,
  effectiveEndId: number,
  knownCompactions: Set<string>,
): { entries: SessionEntry[]; lastWorkId: string; tipAt: (piEntryId: number) => string } {
  if (turn.copiedEntries !== undefined && turn.copiedEntries.length > 0) {
    const first = turn.copiedEntries[0]!;
    const rebased = turn.copiedEntries.map((entry, idx) => (idx === 0 && entry.type === "turn" ? { ...entry, parent: parentEntryId } : entry));
    const lastWork = rebased.findLast((e) => e.type !== "spent" && e.type !== "halted" && e.type !== "opening" && e.type !== "applied" && e.type !== "left" && e.type !== "shown") ?? first;
    return { entries: rebased, lastWorkId: lastWork.id, tipAt: () => lastWork.id };
  }
  const out: SessionEntry[] = [];
  const turnEntry: TurnEntry = {
    type: "turn",
    id: turn.id,
    parent: parentEntryId,
    at: turn.at,
    turn: turn.turn,
    kind: turn.kind,
    lead: turn.lead,
    ...(turn.follows !== undefined ? { follows: turn.follows } : {}),
    ...(turn.played !== undefined ? { played: { ...turn.played } } : {}),
  };
  if (turn.legacyContinued !== true) out.push(turnEntry);
  let tip = turn.legacyContinued === true ? (parentEntryId ?? turnEntry.id) : turnEntry.id;
  const tipByPiEntry: { piId: number; id: string }[] = [{ piId: turn.firstEntryId, id: tip }];

  const slice = convEntries.filter((entry) => (entry.id as number) > effectiveStartAfterId && (entry.id as number) <= effectiveEndId);
  // Pre-scan tool results so `tool_use` carrier calls can be projected with their real tool name/args.
  const resultsByCallId = new Map<string, { tool?: string; args?: unknown; via?: "tool_use" }>();
  for (const entry of slice) {
    if (entry.kind !== "pi.tool-result") continue;
    const msg = entry.model?.[0];
    if (msg?.role !== "toolResult") continue;
    const rec = recordedFromDetails(msg.details);
    if (rec?.tool !== undefined) resultsByCallId.set(msg.toolCallId, { tool: rec.tool, args: rec.args, via: rec.via });
  }
  // Group `rph.intent` entries that carry `(run, call)` so each is emitted cleanly before its matching `pi.assistant`.
  const intentsByKey = new Map<string, EntryRecord[]>();
  const placedIntentIds = new Set<number>();
  for (const entry of slice) {
    if (entry.kind !== ENTRY_INTENT || !isMapping(entry.data)) continue;
    const run = entry.data["run"];
    const call = entry.data["call"];
    if (typeof run === "string" && typeof call === "number") {
      const key = `${run}:${call}`;
      const list = intentsByKey.get(key) ?? [];
      list.push(entry);
      intentsByKey.set(key, list);
      placedIntentIds.add(entry.id as number);
    }
  }

  let callNum = 0;
  let sawSpentId: string | undefined;
  let sawHaltedId: string | undefined;

  const pushIntent = (entry: EntryRecord): void => {
    if (!isMapping(entry.data) || typeof entry.data["text"] !== "string") return;
    const id = typeof entry.data["id"] === "string" ? entry.data["id"] : `pi:${entry.id}`;
    const at = typeof entry.data["at"] === "number" ? entry.data["at"] : turn.at;
    const intent: IntentEntry = { type: "intent", id, parent: tip, at, turn: turn.turn, text: entry.data["text"] };
    out.push(intent);
    tip = intent.id;
  };

  for (const entry of slice) {
    const recordTip = (): void => {
      tipByPiEntry.push({ piId: entry.id as number, id: tip });
    };
    if (entry.kind === ENTRY_INTENT) {
      if (!placedIntentIds.has(entry.id as number)) pushIntent(entry);
      recordTip();
      continue;
    }
    if (entry.kind === "pi.assistant") {
      const msg = entry.model?.[0];
      if (msg?.role !== "assistant") continue;
      callNum += 1;
      const stamped = stampOf(msg);
      if (stamped !== undefined) {
        const key = `${stamped.run}:${stamped.call}`;
        for (const queuedIntent of intentsByKey.get(key) ?? []) pushIntent(queuedIntent);
        intentsByKey.delete(key);
      }
      const text = msg.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      const stop = wasCut(msg) ? "cut" : msg.stopReason;
      const messageEntry: MessageEntry = {
        type: "message",
        id: `pi:${entry.id}`,
        parent: tip,
        at: msg.timestamp,
        turn: turn.turn,
        call: callNum,
        text,
        stop,
        ...(msg.errorMessage !== undefined ? { error: msg.errorMessage } : {}),
      };
      out.push(messageEntry);
      tip = messageEntry.id;
      for (const part of msg.content) {
        if (part.type !== "toolCall") continue;
        const via = resultsByCallId.get(part.id);
        const callEntry: CallEntry = {
          type: "call",
          id: `pi:${entry.id}:call:${part.id}`,
          parent: tip,
          at: msg.timestamp,
          turn: turn.turn,
          callId: part.id,
          tool: via?.tool ?? part.name,
          args: (via?.args !== undefined ? via.args : part.arguments) as CallEntry["args"],
          ...(via?.via !== undefined ? { via: via.via } : {}),
        };
        out.push(callEntry);
        tip = callEntry.id;
      }
      recordTip();
      continue;
    }
    if (entry.kind === "pi.tool-result") {
      const msg = entry.model?.[0];
      if (msg?.role !== "toolResult") continue;
      const rec = recordedFromDetails(msg.details);
      const text = rec?.text ?? msg.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      const resultEntry: ResultEntry = {
        type: "result",
        id: `pi:${entry.id}`,
        parent: tip,
        at: msg.timestamp,
        turn: turn.turn,
        callId: msg.toolCallId,
        tool: rec?.tool ?? msg.toolName,
        text,
        ...(rec?.reports !== undefined && rec.reports.length > 0 ? { reports: [...rec.reports] } : {}),
        ...(msg.isError === true ? { error: true as const } : {}),
        ...(rec?.file !== undefined ? { file: rec.file } : {}),
        ...(rec?.notKept === true ? { notKept: true as const } : {}),
      };
      out.push(resultEntry);
      tip = resultEntry.id;
      recordTip();
      continue;
    }
    if (entry.kind === ENTRY_COMPACTED && isMapping(entry.data) && typeof entry.data["summary"] === "string") {
      const id = typeof entry.data["id"] === "string" ? entry.data["id"] : `pi:${entry.id}`;
      knownCompactions.add(id);
      const compacted: CompactedEntry = {
        type: "compacted",
        id,
        parent: tip,
        at: typeof entry.data["at"] === "number" ? entry.data["at"] : turn.at,
        turn: turn.turn,
        summary: entry.data["summary"],
        kept: typeof entry.data["kept"] === "string" ? entry.data["kept"] : turn.id,
        ...(entry.data["of"] === "run" ? { of: "run" as const } : {}),
        ...(Array.isArray(entry.data["turns"]) ? { turns: entry.data["turns"].filter((t): t is string => typeof t === "string") } : {}),
        ...(typeof entry.data["reason"] === "string" ? { reason: entry.data["reason"] as CompactedEntry["reason"] } : {}),
        ...(typeof entry.data["before"] === "number" ? { before: entry.data["before"] } : {}),
        ...(typeof entry.data["after"] === "number" ? { after: entry.data["after"] } : {}),
      };
      out.push(compacted);
      tip = compacted.id;
      continue;
    }
    if (entry.kind === CompactionEntry.kind && isMapping(entry.data) && typeof entry.data["summary"] === "string") {
      const id = typeof entry.data["id"] === "string" ? entry.data["id"] : `pi:${entry.id}`;
      knownCompactions.add(id);
      const reason = typeof entry.data["rphReason"] === "string" ? entry.data["rphReason"] : typeof entry.data["reason"] === "string" ? entry.data["reason"] : undefined;
      const compacted: CompactedEntry = {
        type: "compacted",
        id,
        parent: tip,
        at: typeof entry.data["at"] === "number" ? entry.data["at"] : turn.at,
        turn: turn.turn,
        summary: entry.data["summary"],
        kept: turn.id,
        of: "run",
        ...(reason === "would-not-fit" || reason === "background" || reason === "refused" || reason === "asked" || reason === "fold" ? { reason } : {}),
        ...(typeof entry.data["before"] === "number" ? { before: entry.data["before"] } : {}),
        ...(typeof entry.data["after"] === "number" ? { after: entry.data["after"] } : {}),
      };
      out.push(compacted);
      tip = compacted.id;
      continue;
    }
    if (entry.kind === ENTRY_SPENT && isMapping(entry.data) && isMapping(entry.data["usage"])) {
      const id = typeof entry.data["id"] === "string" ? entry.data["id"] : `pi:${entry.id}`;
      sawSpentId = id;
      const spent: SpentEntry = {
        type: "spent",
        id,
        parent: turnEntry.id,
        at: typeof entry.data["at"] === "number" ? entry.data["at"] : turn.at,
        turn: turn.turn,
        usage: entry.data["usage"] as unknown as Usage,
        ...(typeof entry.data["rounds"] === "number" ? { rounds: entry.data["rounds"] } : {}),
        ...(isMapping(entry.data["limits"]) ? { limits: entry.data["limits"] as unknown as SpentEntry["limits"] } : {}),
        ...(Array.isArray(entry.data["runs"]) ? { runs: entry.data["runs"].filter((r): r is string => typeof r === "string") } : {}),
        ms: typeof entry.data["ms"] === "number" ? entry.data["ms"] : 0,
      };
      out.push(spent);
      continue;
    }
    if (entry.kind === ENTRY_HALTED && isMapping(entry.data) && typeof entry.data["cause"] === "string") {
      const id = typeof entry.data["id"] === "string" ? entry.data["id"] : `pi:${entry.id}`;
      sawHaltedId = id;
      const halted: HaltedEntry = {
        type: "halted",
        id,
        parent: turnEntry.id,
        at: typeof entry.data["at"] === "number" ? entry.data["at"] : turn.at,
        turn: turn.turn,
        cause: entry.data["cause"] as HaltCause,
        ...(isMapping(entry.data["error"]) ? { error: entry.data["error"] as JsonObject } : {}),
        ...(isMapping(entry.data["limit"]) ? { limit: entry.data["limit"] as JsonObject } : {}),
        shown: typeof entry.data["shown"] === "string" ? entry.data["shown"] : "",
        lead: entry.data["lead"] as unknown as HaltedEntry["lead"],
        from: typeof entry.data["from"] === "string" ? entry.data["from"] : turnEntry.id,
        whole: entry.data["whole"] === true,
      };
      out.push(halted);
      continue;
    }
  }

  // Emit any remaining intents whose assistant call didn't finish (e.g. crash mid-stream).
  for (const remaining of intentsByKey.values()) {
    for (const entry of remaining) pushIntent(entry);
  }

  // Fallback to `turn.spent` / `turn.halted` if recorded on the doc without a matching entry in the slice.
  if (turn.spent !== undefined && sawSpentId !== turn.spent.id) {
    out.push({
      type: "spent",
      id: turn.spent.id,
      parent: turnEntry.id,
      at: turn.spent.at,
      turn: turn.turn,
      usage: turn.spent.usage,
      ...(turn.spent.rounds !== undefined ? { rounds: turn.spent.rounds } : {}),
      ...(turn.spent.limits !== undefined ? { limits: turn.spent.limits } : {}),
      ...(turn.spent.runs !== undefined ? { runs: turn.spent.runs } : {}),
      ms: turn.spent.ms,
    });
  }
  if (turn.halted !== undefined && sawHaltedId !== turn.halted.id) {
    out.push({
      type: "halted",
      id: turn.halted.id,
      parent: turnEntry.id,
      at: turn.halted.at,
      turn: turn.turn,
      cause: turn.halted.cause,
      ...(turn.halted.error !== undefined ? { error: turn.halted.error } : {}),
      ...(turn.halted.limit !== undefined ? { limit: turn.halted.limit } : {}),
      shown: turn.halted.shown,
      lead: turn.halted.lead,
      from: turn.halted.from,
      whole: turn.halted.whole,
    });
  }

  const tipAt = (piEntryId: number): string => {
    let found = turnEntry.id;
    for (const point of tipByPiEntry) {
      if (point.piId <= piEntryId) found = point.id;
    }
    return found;
  };
  return { entries: out, lastWorkId: tip, tipAt };
}

/**
 * Projects a `StoredSessionDoc` + its Pi conversation entries + any read-only legacy prefix into a
 * unified `SessionLog`. Ordering follows each event's monotonic `seq` so `leftAfter`, `asked`,
 * `openings`, `replaced`, `leaf`, `spent`, and `newestRun` match exact session semantics.
 */
export async function buildSessionLog(
  seat: Seat | undefined,
  doc: StoredSessionDoc | undefined,
  legacyEntries: readonly SessionEntry[],
): Promise<SessionLog> {
  const log = new SessionLog(legacyEntries);
  if (doc === undefined) return log;

  // Load entries once per unique conversation id referenced by turns.
  const entriesByConv = new Map<number, EntryRecord[]>();
  const turnsByConv = new Map<number, StoredTurnRecord[]>();
  for (const turnId of doc.turnOrder) {
    const turn = doc.turns[turnId];
    if (turn === undefined) continue;
    const list = turnsByConv.get(turn.conversationId) ?? [];
    list.push(turn);
    turnsByConv.set(turn.conversationId, list);
  }
  if (seat !== undefined) {
    const uniqueConvs = new Set<number>();
    for (const turnId of doc.turnOrder) {
      const turn = doc.turns[turnId];
      if (turn !== undefined && (turn.copiedEntries === undefined || turn.copiedEntries.length === 0)) uniqueConvs.add(turn.conversationId);
    }
    for (const convId of uniqueConvs) {
      const handle = await seat.harness.conversation(convId as ConversationId, seat.own);
      if (handle !== undefined) entriesByConv.set(convId, await entriesOf(handle, seat.own));
    }
  }

  type Sequenced = { seq: number; kind: string; run: () => void };
  const events: Sequenced[] = [];
  const emittedCompactions = new Set<string>();
  const turnTipAt = new Map<string, (piEntryId: number) => string>();

  if (doc.opened !== undefined && log.opened === undefined) {
    const opened = doc.opened;
    events.push({
      seq: opened.seq,
      kind: "opened",
      run: () => {
        log.add({ type: "opened", id: opened.id, parent: log.leaf, at: opened.at, ...(opened.summary !== undefined ? { summary: opened.summary } : {}) });
      },
    });
  }
  if (doc.opensWith !== undefined) {
    const ow = doc.opensWith;
    events.push({
      seq: ow.seq,
      kind: "opensWith",
      run: () => {
        log.add({ type: "opensWith", id: ow.id, parent: log.leaf, at: ow.at, summary: ow.summary });
      },
    });
  }
  for (const press of doc.applied ?? []) {
    events.push({
      seq: press.seq,
      kind: "applied",
      run: () => {
        log.add({ type: "applied", id: press.id, parent: log.leaf, at: press.at });
      },
    });
  }
  for (const [lead, opening] of Object.entries(doc.openings)) {
    events.push({
      seq: opening.seq,
      kind: "opening",
      run: () => {
        log.add({ type: "opening", id: opening.id, parent: log.leaf, at: opening.at, lead, opening: opening.opening });
      },
    });
  }
  if (doc.compactAsked !== undefined && doc.compactAsked !== null) {
    const asked = doc.compactAsked;
    events.push({
      seq: asked.seq,
      kind: "compact",
      run: () => {
        log.add({ type: "compact", id: asked.id, parent: log.leaf, at: asked.at });
      },
    });
  }
  for (const turnId of doc.turnOrder) {
    const turn = doc.turns[turnId];
    if (turn === undefined) continue;
    events.push({
      seq: turn.seq,
      kind: "turn",
      run: () => {
        const resolvedParentTurn = turn.parentTurn ?? turn.follows ?? null;
        const parentEntryId =
          turn.legacyParent !== undefined && turn.legacyParent !== null
            ? turn.legacyParent
            : resolvedParentTurn === null
              ? (log.opened?.id ?? null)
              : turn.parentAtEntryId !== undefined
                ? (turnTipAt.get(resolvedParentTurn)?.(turn.parentAtEntryId) ?? log.tip(resolvedParentTurn) ?? log.opened?.id ?? null)
                : (log.tip(resolvedParentTurn) ?? log.opened?.id ?? null);
        const convEntries = entriesByConv.get(turn.conversationId) ?? [];
        const convTurns = turnsByConv.get(turn.conversationId) ?? [];
        const convIdx = convTurns.indexOf(turn);
        const nextOnConv = convIdx >= 0 ? convTurns[convIdx + 1] : undefined;
        const maxConvEntry = convEntries.at(-1)?.id as number | undefined;
        const isNonSceneFirst = convIdx === 0 && doc.header.kind !== undefined;
        const effectiveStartAfter = isNonSceneFirst ? 0 : turn.firstEntryId;
        const effectiveEnd =
          nextOnConv !== undefined
            ? Math.max(turn.lastEntryId, nextOnConv.firstEntryId - 1)
            : maxConvEntry !== undefined && maxConvEntry > turn.lastEntryId
              ? maxConvEntry
              : turn.lastEntryId;
        const projected = projectTurnEntries(turn, parentEntryId, convEntries, effectiveStartAfter, effectiveEnd, emittedCompactions);
        turnTipAt.set(turn.turn, projected.tipAt);
        for (const entry of projected.entries) log.add(entry);
      },
    });
  }
  for (const compaction of doc.compactions) {
    events.push({
      seq: compaction.seq,
      kind: "compacted",
      run: () => {
        if (emittedCompactions.has(compaction.id) || log.get(compaction.id) !== undefined) return;
        const tip = log.tip(compaction.turn) ?? log.leaf;
        log.add({
          type: "compacted",
          id: compaction.id,
          parent: tip,
          at: compaction.at,
          turn: compaction.turn,
          summary: compaction.summary,
          kept: compaction.kept,
          ...(compaction.of !== undefined ? { of: compaction.of } : {}),
          ...(compaction.turns !== undefined ? { turns: [...compaction.turns] } : {}),
          ...(compaction.reason !== undefined ? { reason: compaction.reason } : {}),
          ...(compaction.before !== undefined ? { before: compaction.before } : {}),
          ...(compaction.after !== undefined ? { after: compaction.after } : {}),
        });
      },
    });
  }
  for (const [compactedId, undo] of Object.entries(doc.uncompacted)) {
    events.push({
      seq: undo.seq,
      kind: "uncompacted",
      run: () => {
        log.add({ type: "uncompacted", id: undo.id, parent: log.leaf, at: undo.at, compacted: compactedId });
      },
    });
  }
  for (const closing of doc.closings) {
    events.push({
      seq: closing.seq,
      kind: "closed",
      run: () => {
        const parent = closing.turn !== undefined ? (log.tip(closing.turn) ?? log.leaf) : log.leaf;
        log.add({
          type: "closed",
          id: closing.id,
          parent,
          at: closing.at,
          ...(closing.turn !== undefined ? { turn: closing.turn } : {}),
          ...(closing.by !== undefined ? { by: closing.by } : {}),
        });
      },
    });
  }
  for (const [closingId, undo] of Object.entries(doc.reopened)) {
    events.push({
      seq: undo.seq,
      kind: "reopened",
      run: () => {
        log.add({ type: "reopened", id: undo.id, parent: closingId, at: undo.at, closing: closingId });
      },
    });
  }
  const leftMarks = doc.leftHistory ?? Object.values(doc.left);
  for (const mark of leftMarks) {
    events.push({
      seq: mark.seq,
      kind: mark.type,
      run: () => {
        const tip = log.tip(mark.turn) ?? log.leaf;
        if (mark.type === "left") log.add({ type: "left", id: mark.id, parent: tip, at: mark.at, turn: mark.turn });
        else log.add({ type: "shown", id: mark.id, parent: tip, at: mark.at, turn: mark.turn });
      },
    });
  }

  events.sort((a, b) => a.seq - b.seq);
  for (const event of events) event.run();
  return log;
}

/** Extracts `CarriedFile` metadata from a legacy Build 2/3 `rph.session` entry's data. */
function carriedOf(data: Record<string, unknown>): CarriedFile | undefined {
  const carried = data["carried"];
  if (!isMapping(carried)) return undefined;
  const { path, bytes, hash } = carried;
  return typeof path === "string" && typeof bytes === "number" && typeof hash === "string" ? { path, bytes, hash } : undefined;
}

/** Reads legacy Build 2/3 `rph.session` pieces from `session:<id>` and `carried:session:<id>` on `seat`. */
async function readLegacySeatPieces(seat: Seat, sessionId: string): Promise<SessionPiece[]> {
  const readConv = async (key: string): Promise<SessionPiece[]> => {
    const id = await seat.find(key, seat.own);
    if (id === undefined) return [];
    const handle = await seat.harness.conversation(id, seat.own);
    if (handle === undefined) return [];
    const entries = await entriesOf(handle, seat.own);
    return entries.flatMap((entry): SessionPiece[] => {
      if (entry.kind !== LEGACY_LINES || !isMapping(entry.data) || typeof entry.data["lines"] !== "string") return [];
      const carried = carriedOf(entry.data);
      return [{ lines: entry.data["lines"], ...(carried !== undefined ? { carried } : {}) }];
    });
  };
  const [earlier, own] = await Promise.all([readConv(carriedLinesKey(sessionId)), readConv(`session:${sessionId}`)]);
  if (earlier.length === 0 || own.length === 0 || !beginsSession(own[0]!.lines)) return [...earlier, ...own];
  const join = joinedOnto(earlier.map((p) => p.lines).join(""));
  return [...earlier, ...own.map((p) => ({ ...p, lines: join(p.lines) }))];
}

/** A read-only view of one session combining its Pi record (`SESSION_DOC` + Pi entries) and any legacy `.jsonl` / `rph.session` prefix. */
export interface LoadedSession {
  scope: RunScope;
  path: string;
  header: SessionHeader | undefined;
  doc: StoredSessionDoc | undefined;
  log: SessionLog;
  unreadable?: Unreadable;
  drift?: CarriedDrift;
  /** Whether any Pi `SESSION_DOC` or legacy data exists for this session. */
  exists: boolean;
  /** Standing cache entries from Pi's active conversation `CACHE_DOC` (merged with legacy if any). */
  cache: Map<string, CachedEntry>;
  /** Set of all RPH-owned cache filenames (for dedup and `hostCached`). */
  ownedCacheFiles: Set<string>;
}

export interface SessionStoreDeps {
  seats: Seats;
  port?: DurablePort;
  files: FilesPort;
  store: StorePort;
  log: Log;
  ids(): string;
  now(): number;
  settings: () => SeatSettings;
  changed?: (scope: Scope, view: SessionView, left: string[]) => void;
}

interface HeldSession {
  header?: SessionHeader;
  opened?: StoredSessionDoc["opened"];
  opensWith?: StoredSessionDoc["opensWith"];
  openings: StoredSessionDoc["openings"];
  turns: StoredTurnRecord[];
  compactions: StoredSessionDoc["compactions"];
  closings: StoredSessionDoc["closings"];
  cache: Map<string, CachedEntry>;
}

const HELD_LOG = "The session file could not be written; its lines are held, and go out with the next write that lands.";
const LANDED_LOG = "The session file is written again; the lines it held went out late.";

function applyHeldToDoc(doc: StoredSessionDoc, held: HeldSession, nextSeq: () => number, convId: number): void {
  if (held.opened !== undefined && doc.opened === undefined) {
    doc.opened = { ...held.opened, seq: nextSeq() };
  }
  if (held.opensWith !== undefined) {
    doc.opensWith = { ...held.opensWith, seq: nextSeq() };
  }
  for (const [lead, opening] of Object.entries(held.openings)) {
    doc.openings[lead] = { ...opening, seq: nextSeq() };
  }
  for (const turn of held.turns) {
    if (doc.turns[turn.turn] !== undefined) continue;
    doc.turns[turn.turn] = {
      ...turn,
      conversationId: convId,
      firstEntryId: 0,
      lastEntryId: 0,
      seq: nextSeq(),
    };
    if (!doc.turnOrder.includes(turn.turn)) doc.turnOrder.push(turn.turn);
    doc.leafTurn = turn.turn;
    doc.newestRun = turn.turn;
  }
  for (const comp of held.compactions) {
    if (!doc.compactions.some((c) => c.id === comp.id)) doc.compactions.push({ ...comp, seq: nextSeq() });
  }
  for (const closing of held.closings) {
    if (!doc.closings.some((c) => c.id === closing.id)) doc.closings.push({ ...closing, seq: nextSeq() });
  }
}

/**
 * Single Pi-backed session store (task 4.90): reads and writes every session in its chat's `Seat`
 * (or root session's `Seat` of no chat; or in-memory `Seat` when `durable` is omitted), never
 * writing `.jsonl` files or legacy `rph.session` line chunks, while reading Build 4 `.jsonl` files
 * and Build 2/3 `session:<id>` lines seamlessly without ever modifying or deleting them.
 */
export class PiSessionStore {
  readonly #d: SessionStoreDeps;
  readonly #knownRoots = new Set<string>();
  readonly #gone = new Set<string>();
  /** Session turns played on an in-memory fallback seat while the chat's database could not be opened, held in order until the next write lands. */
  readonly #held = new Map<string, HeldSession>();

  constructor(deps: SessionStoreDeps) {
    this.#d = deps;
  }

  #sessionKey(scope: RunScope): string {
    return JSON.stringify([scope.user, scope.chat ?? null, scope.session]);
  }

  /** Marks sessions taken by a forget in this process so reads answer nothing immediately. */
  forgotten(user: string, chat: string, sessions: ReadonlySet<string>): void {
    for (const session of sessions) {
      const key = JSON.stringify([user, chat, session]);
      this.#gone.add(key);
      this.#held.delete(key);
    }
  }

  gone(scope: RunScope): boolean {
    return this.#gone.has(this.#sessionKey(scope));
  }

  #unforget(scope: RunScope): void {
    if (this.#gone.size > 0) this.#gone.delete(this.#sessionKey(scope));
  }

  /** Captures turns played on an in-memory fallback seat while the database could not be opened, holding them in order for the next write that lands. */
  async holdFromMemory(scope: RunScope, memSeat: Seat, unkept: SeatUnkept): Promise<void> {
    const key = this.#sessionKey(scope);
    const loaded = await this.read(scope, { seat: memSeat });
    const memDoc = loaded.doc;
    if (memDoc === undefined) return;
    const wasHeld = this.#held.has(key);
    const held: HeldSession = this.#held.get(key) ?? {
      ...(loaded.header !== undefined ? { header: loaded.header } : {}),
      openings: {},
      turns: [],
      compactions: [],
      closings: [],
      cache: new Map(),
    };
    if (memDoc.opened !== undefined && held.opened === undefined) held.opened = { ...memDoc.opened };
    if (memDoc.opensWith !== undefined) held.opensWith = { ...memDoc.opensWith };
    for (const [lead, opening] of Object.entries(memDoc.openings)) held.openings[lead] = { ...opening };
    for (const turnId of memDoc.turnOrder) {
      const rec = memDoc.turns[turnId];
      if (rec === undefined || held.turns.some((t) => t.turn === turnId)) continue;
      const entries = loaded.log.entries.filter(
        (e) =>
          e.type !== "opened" &&
          e.type !== "opensWith" &&
          e.type !== "opening" &&
          e.type !== "applied" &&
          e.type !== "left" &&
          e.type !== "shown" &&
          e.type !== "compact" &&
          e.type !== "uncompacted" &&
          e.type !== "reopened" &&
          "turn" in e &&
          e.turn === turnId,
      );
      held.turns.push({
        ...rec,
        conversationId: 0,
        firstEntryId: 0,
        lastEntryId: 0,
        ...(entries.length > 0 ? { copiedEntries: entries } : {}),
      });
    }
    for (const comp of memDoc.compactions) {
      if (!held.compactions.some((c) => c.id === comp.id)) held.compactions.push({ ...comp });
    }
    for (const closing of memDoc.closings) {
      if (!held.closings.some((c) => c.id === closing.id)) held.closings.push({ ...closing });
    }
    for (const [k, v] of loaded.cache) held.cache.set(k, v);
    this.#held.set(key, held);
    if (!wasHeld) {
      this.#d.log.warn(HELD_LOG, { session: scope.session, ...(unkept.path !== undefined ? { path: unkept.path } : {}), error: unkept.cause ?? unkept.code });
    }
  }

  #owner(scope: RunScope, root?: string): SeatOwner {
    return { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: root ?? scope.session };
  }

  /** A new turn may establish a root. It cannot take over a child session. */
  async leadRoot(scope: Scope): Promise<boolean> {
    const root = await this.#d.store.get(scope, rootKey(scope.chat, scope.session));
    return root === undefined || root === scope.session;
  }

  async #resolveRoot(scope: RunScope): Promise<string> {
    const stored = await this.#d.store.get(scope, rootKey(scope.chat, scope.session));
    return typeof stored === "string" ? stored : scope.session;
  }

  async #rememberRoot(scope: RunScope, root: string): Promise<void> {
    const key = rootKey(scope.chat, scope.session);
    if (this.#knownRoots.has(key)) return;
    await this.#d.store.set(scope, key, root);
    this.#knownRoots.add(key);
  }

  /** Whether anything works on the session's seat right now. */
  async live(scope: RunScope): Promise<boolean> {
    const root = await this.#resolveRoot(scope);
    return this.#d.seats.live(this.#owner(scope, root));
  }

  /** Why an earlier build's database of the session's root is not carried yet; none where it is, or without a durable port. */
  async unkept(scope: RunScope): Promise<SeatUnkept | undefined> {
    const port = this.#d.port;
    if (port === undefined || scope.chat === undefined) return undefined;
    const root = await this.#resolveRoot(scope);
    if (statSync(await port.earlier({ user: scope.user, chat: scope.chat, session: root }), { throwIfNoEntry: false })?.isFile() !== true) return undefined;
    const pending = await this.#d.seats.pendingCarry(this.#owner(scope, root), this.#d.settings());
    if (pending !== undefined) return pending;
    try {
      const record = (await this.#d.seats.carried(scope.user, scope.chat, this.#d.settings())).get(root);
      return record?.uncarried ?? record?.inPart ?? this.#d.seats.uncarriedNow(scope.user, scope.chat, root);
    } catch (error) {
      const held = this.#d.seats.heldElsewhere(error);
      if (held !== undefined) return held;
      throw error;
    }
  }

  /** Appends a made-up dead-run `rph.spent` mark for `turn` (task 4.87). */
  async recordDeadSpent(
    scope: RunScope,
    turn: string,
    spent: { usage: Usage; rounds: number; limits: { usage: Usage; rounds: number }; runs: string[]; ms: number },
    seat?: Seat,
  ): Promise<void> {
    const id = this.#d.ids();
    const at = this.#d.now();
    await this.mutate(
      scope,
      async ({ tx, doc }) => {
        const rec = doc.turns[turn];
        if (rec === undefined) return;
        const conv = rec.conversationId as ConversationId;
        const appended = await tx.appendEntry(conv, { kind: ENTRY_SPENT, data: plain({ id, turn, ...spent, at }) });
        rec.lastEntryId = Math.max(rec.lastEntryId, appended.id as number);
        rec.spent = { id, at, ...spent };
      },
      { ...(seat !== undefined ? { seat } : {}) },
    );
  }

  /** Candidates for a lost listing. The slice reader verifies existence,
   * and no physical writer stays held while waiting for the next page. */
  async *candidatePages(user: string, chat: string, limit: number) {
    const prefix = `${ROOTS}/${chatSegment(chat)}/`;
    let after: string | undefined;
    for (;;) {
      const keys = await this.#d.store.list({ user }, prefix, { after, limit });
      if (keys.length) yield keys.map(key => idOfSegment(key.slice(prefix.length)));
      if (keys.length < limit || keys.at(-1) === after) break;
      after = keys.at(-1);
    }
    const owner = { user, chat, session: "" };
    if (!await this.#d.seats.stored(owner)) return;
    try {
      let cursor: import("@earendil-works/pi-durable").Cursor | undefined;
      do {
        const held = await this.#d.seats.hold(owner, this.#d.settings());
        const page = await held.seat.docPage(SESSION_DOC.definition.kind, limit, cursor).finally(() => held.release());
        if (page.items.length) yield page.items.flatMap(item => item.key ? [item.key] : []);
        cursor = page.next;
      } while (cursor);
      for (const record of (await this.#d.seats.carried(user, chat, this.#d.settings())).values()) {
        const sessions = record.carried?.sessions;
        let chunk: string[] = [];
        for (const key in sessions) {
          chunk.push(key);
          if (chunk.length >= limit) { yield chunk; chunk = []; }
        }
        if (chunk.length) yield chunk;
      }
    } catch (error) {
      if (!this.#d.seats.heldElsewhere(error)) throw error;
      throw new Error("The session index cannot be rebuilt while its database is held.", { cause: error });
    }
  }

  /** Lists all session ids present in the chat's seat (both Pi `SESSION_DOC` and legacy `durable/roots` / carried DBs). */
  async seatedIds(user: string, chat: string | undefined): Promise<string[]> {
    const out = new Set<string>();
    const prefix = `${ROOTS}/${chatSegment(chat)}/`;
    for (const key of await this.#d.store.list({ user }, prefix)) {
      const root = await this.#d.store.get({ user }, key);
      if (typeof root === "string" && (await this.#d.seats.stored({ user, ...(chat !== undefined ? { chat } : {}), session: root }))) {
        out.add(idOfSegment(key.slice(prefix.length)));
      }
    }
    const owner: SeatOwner = { user, ...(chat !== undefined ? { chat } : {}), session: "" };
    if (chat !== undefined && (await this.#d.seats.stored(owner))) {
      try {
        const held = await this.#d.seats.hold(owner, this.#d.settings());
        try {
          for (const key of await held.seat.keysOf(SESSION_DOC.definition.kind)) {
            const snap = await held.seat.harness.snapshot(SESSION_DOC, key, held.seat.own);
            if (isStoredSessionDoc(snap)) out.add(key);
          }
        } finally {
          held.release();
        }
      } catch (error) {
        if (this.#d.seats.heldElsewhere(error) === undefined) throw error;
      }
      try {
        for (const record of (await this.#d.seats.carried(user, chat, this.#d.settings())).values()) {
          for (const session of Object.keys(record.carried?.sessions ?? {})) out.add(session);
        }
      } catch (error) {
        if (this.#d.seats.heldElsewhere(error) === undefined) throw error;
      }
    }
    return [...out];
  }

  /**
   * Reads a session without creating a database if none exists. Merges:
   * 1) Legacy Build 4 `.jsonl` file on disk (with drift detection against `doc.legacy` / legacy carried pieces),
   * 2) Legacy Build 2/3 `session:<id>` / `carried:session:<id>` `rph.session` chunks,
   * 3) Current Pi `SESSION_DOC` + Pi conversation entries + `CACHE_DOC`.
   */
  async read(scope: RunScope, options?: { seat?: Seat; root?: string; conversationId?: ConversationId }): Promise<LoadedSession> {
    const places = await this.#d.files.places(scope);
    const path = `${places.session}${scope.session}.jsonl`;
    if (this.gone(scope)) {
      return { scope, path, header: undefined, doc: undefined, log: new SessionLog(), exists: false, cache: new Map(), ownedCacheFiles: new Set() };
    }
    const root = options?.root ?? (await this.#resolveRoot(scope));
    const owner = this.#owner(scope, root);

    const readOnSeat = async (seat: Seat | undefined): Promise<LoadedSession> => {
      let doc: StoredSessionDoc | undefined;
      let legacyPieces: SessionPiece[] = [];
      if (seat !== undefined) {
        const snap = await seat.harness.snapshot(SESSION_DOC, scope.session, seat.own);
        if (isStoredSessionDoc(snap)) doc = cloneDoc(snap);
        legacyPieces = await readLegacySeatPieces(seat, scope.session);
      }

      let legacyText = "";
      let unreadable: Unreadable | undefined;
      let drift: CarriedDrift | undefined;

      if (legacyPieces.length > 0) {
        // Legacy Build 2/3 pieces in `session:<id>` / `carried:session:<id>`: check `.jsonl` for tail or drift (never writing `.jsonl`).
        const carried = legacyPieces.findLast((p) => p.carried !== undefined)?.carried;
        let tail = "";
        if (carried !== undefined) {
          const checked = await this.#checkLegacyFile(scope, carried);
          tail = checked.tail ?? "";
          drift = checked.drift;
        }
        legacyText = [...legacyPieces.map((p) => p.lines), tail].join("");
      } else if (doc?.legacy !== undefined) {
        // Build 4 `.jsonl` file continued on Pi: verify against stored snapshot; take in appended whole lines once, or log drift.
        const checked = await this.#checkLegacyFile(scope, doc.legacy);
        drift = checked.drift;
        if (checked.tail !== undefined && checked.tail !== "" && seat !== undefined) {
          const nextText = doc.legacy.text + checked.tail;
          const nextBytes = Buffer.byteLength(nextText, "utf8");
          const nextHash = createHash("sha256").update(nextText, "utf8").digest("hex");
          const nextLegacy = { path: doc.legacy.path, bytes: nextBytes, hash: nextHash, text: nextText };
          doc.legacy = nextLegacy;
          await seat.harness.commit(async (tx) => {
            const draft = await tx.doc(SESSION_DOC, scope.session, null);
            if (isStoredSessionDoc(draft) && draft.legacy?.bytes === checked.carriedBytes) {
              draft.legacy = plain(nextLegacy) as unknown as StoredSessionDoc["legacy"];
            }
          }, seat.own);
          legacyText = nextText;
        } else {
          legacyText = doc.legacy.text + (checked.tail ?? "");
        }
      } else {
        // Check if a Build 4 `.jsonl` file exists on disk (read-only, never modified).
        const read = await this.#readLegacyFileSafe(scope, path);
        if (read.unreadable !== undefined) unreadable = read.unreadable;
        else if (read.text !== undefined) legacyText = read.text;
      }

      const parsed = legacyText !== "" ? parseSession(legacyText) : { header: undefined, entries: [], unread: [] };
      if (parsed.unread.length > 0) {
        this.#d.log.warn("Lines of the session file could not be read and are passed over.", { session: scope.session, path, lines: parsed.unread });
        unreadable ??= { lines: parsed.unread };
      }

      const held = this.#held.get(this.#sessionKey(scope));
      if (held !== undefined) {
        doc = doc !== undefined ? cloneDoc(doc) : emptySessionDoc(scope, held.header?.at ?? this.#d.now(), held.header);
        const nextSeq = (): number => {
          doc!.seq += 1;
          return doc!.seq;
        };
        applyHeldToDoc(doc, held, nextSeq, doc.activeConversation ?? 0);
      }

      const log = await buildSessionLog(seat, doc, parsed.entries);
      const header = doc?.header ?? held?.header ?? parsed.header;
      const exists = doc !== undefined || held !== undefined || parsed.header !== undefined || parsed.entries.length > 0;

      // Read standing cache: from Pi's `CACHE_DOC` on the target/active conversation, falling back to legacy `cached` entries.
      const leftSet = new Set(log.leftTurns());
      let cache = new Map<string, CachedEntry>();
      const convId = options?.conversationId ?? (doc?.activeConversation as ConversationId | undefined);
      if (seat !== undefined && convId !== undefined) {
        cache = await readConversationCache(seat, convId, leftSet);
      }
      if (cache.size === 0 && parsed.entries.length > 0) {
        for (const entry of log.path(log.leaf)) {
          if (entry.type === "cached" && !log.left(entry.turn)) cache.set(entry.key, entry);
        }
      }
      const ownedCacheFiles = new Set<string>();
      for (const files of Object.values(doc?.cachedFiles ?? {})) for (const f of files) ownedCacheFiles.add(f);
      for (const entry of parsed.entries) if (entry.type === "cached") ownedCacheFiles.add(entry.file);

      return {
        scope,
        path,
        header,
        doc,
        log,
        ...(unreadable !== undefined ? { unreadable } : {}),
        ...(drift !== undefined ? { drift } : {}),
        exists,
        cache,
        ownedCacheFiles,
      };
    };

    if (options?.seat !== undefined) return readOnSeat(options.seat);
    if (!(await this.#d.seats.stored(owner))) return readOnSeat(undefined);
    const held = await this.#d.seats.hold(owner, this.#d.settings());
    try {
      return await readOnSeat(held.seat);
    } finally {
      held.release();
    }
  }

  /**
   * Mutates a session's `SESSION_DOC` atomically on its `Seat` (creating the seat/doc if needed,
   * snapshotting any pre-existing Build 4 `.jsonl` file as read-only `doc.legacy` on first write),
   * remembers its root in `StorePort`, and notifies `changed` for `SessionListing`.
   */
  async mutate<T>(
    scope: RunScope,
    work: (ctx: { seat: Seat; tx: Tx; doc: StoredSessionDoc; nextSeq: () => number; freshId: () => string; legacy: { header?: SessionHeader; entries: SessionEntry[] } }) => Promise<T> | T,
    options?: { seat?: Seat; root?: string; headerExtra?: Partial<SessionHeader>; notify?: boolean },
  ): Promise<T> {
    this.#unforget(scope);
    const root = options?.root ?? (await this.#resolveRoot(scope));
    await this.#rememberRoot(scope, root);
    const owner = this.#owner(scope, root);

    const runOnSeat = async (seat: Seat): Promise<T> => {
      const sessionKey = this.#sessionKey(scope);
      const pendingHeld = seat.kept ? this.#held.get(sessionKey) : undefined;
      if (pendingHeld !== undefined) {
        let flushedHeldConv: ConversationId | undefined;
        await seat.harness.commit(async (tx) => {
          const draft = await tx.doc(SESSION_DOC, scope.session, null);
          const doc = isStoredSessionDoc(draft)
            ? cloneDoc(draft)
            : emptySessionDoc(scope, pendingHeld.header?.at ?? this.#d.now(), pendingHeld.header);
          const nextSeq = (): number => {
            doc.seq += 1;
            return doc.seq;
          };
          let heldConv = doc.activeConversation as ConversationId | undefined;
          if (heldConv === undefined) {
            heldConv = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
            doc.conversations = [heldConv as number];
            doc.activeConversation = heldConv as number;
            const keyDoc = await tx.doc(KEYS, scope.session, heldConv as number);
            keyDoc.id = heldConv as number;
          }
          flushedHeldConv = heldConv;
          applyHeldToDoc(doc, pendingHeld, nextSeq, heldConv as number);
          Object.assign(draft, plain(doc));
        }, seat.own);
        this.#held.delete(sessionKey);
        if (flushedHeldConv !== undefined && pendingHeld.cache.size > 0) {
          await seedConversationCache(seat, flushedHeldConv, pendingHeld.cache);
        }
        this.#d.log.info(LANDED_LOG, { session: scope.session });
      }

      // Check if legacy Build 2/3 `session:<id>` pieces or a pre-existing Build 4 `.jsonl` file exist.
      const existingSnap = await seat.harness.snapshot(SESSION_DOC, scope.session, seat.own);
      let legacyInit: StoredSessionDoc["legacy"] | undefined;
      let legacyParsed: { header?: SessionHeader; entries: SessionEntry[] } = { entries: [] };
      const existingDoc = isStoredSessionDoc(existingSnap) ? existingSnap : undefined;
      if (existingDoc?.legacy !== undefined) {
        const checked = await this.#checkLegacyFile(scope, existingDoc.legacy);
        if (checked.tail !== undefined && checked.tail !== "") {
          const nextText = existingDoc.legacy.text + checked.tail;
          legacyInit = {
            path: existingDoc.legacy.path,
            bytes: Buffer.byteLength(nextText, "utf8"),
            hash: createHash("sha256").update(nextText, "utf8").digest("hex"),
            text: nextText,
          };
          const parsed = parseSession(nextText);
          legacyParsed = { ...(parsed.header !== undefined ? { header: parsed.header } : {}), entries: parsed.entries };
        } else {
          const parsed = parseSession(existingDoc.legacy.text);
          legacyParsed = { ...(parsed.header !== undefined ? { header: parsed.header } : {}), entries: parsed.entries };
        }
      } else {
        const legacyPieces = await readLegacySeatPieces(seat, scope.session);
        if (legacyPieces.length > 0) {
          const parsed = parseSession(legacyPieces.map((p) => p.lines).join(""));
          legacyParsed = { ...(parsed.header !== undefined ? { header: parsed.header } : {}), entries: parsed.entries };
        } else if (existingDoc === undefined) {
          const places = await this.#d.files.places(scope);
          const path = `${places.session}${scope.session}.jsonl`;
          const read = await this.#readLegacyFileSafe(scope, path);
          if (read.text !== undefined && read.text !== "") {
            const bytes = Buffer.byteLength(read.text, "utf8");
            const hash = createHash("sha256").update(read.text, "utf8").digest("hex");
            legacyInit = { path, bytes, hash, text: read.text };
            const parsed = parseSession(read.text);
            legacyParsed = { ...(parsed.header !== undefined ? { header: parsed.header } : {}), entries: parsed.entries };
          }
        }
      }

      let afterDoc: StoredSessionDoc | undefined;
      const result = await seat.harness.commit(async (tx) => {
        const draft = await tx.doc(SESSION_DOC, scope.session, null);
        let doc: StoredSessionDoc;
        if (isStoredSessionDoc(draft)) {
          doc = cloneDoc(draft);
          if (legacyInit !== undefined && doc.legacy !== undefined && legacyInit.bytes > doc.legacy.bytes) {
            doc.legacy = legacyInit;
          }
        } else {
          doc = emptySessionDoc(scope, legacyParsed.header?.at ?? this.#d.now(), {
            ...(legacyParsed.header ?? {}),
            ...(options?.headerExtra ?? {}),
          });
          if (legacyInit !== undefined) doc.legacy = legacyInit;
        }
        const nextSeq = (): number => {
          doc.seq += 1;
          return doc.seq;
        };
        const usedIds = new Set<string>(legacyParsed.entries.map((e) => e.id));
        for (const t of Object.values(doc.turns)) usedIds.add(t.id);
        if (doc.opened !== undefined) usedIds.add(doc.opened.id);
        if (doc.opensWith !== undefined) usedIds.add(doc.opensWith.id);
        for (const o of Object.values(doc.openings)) usedIds.add(o.id);
        for (const c of doc.compactions) usedIds.add(c.id);
        for (const c of doc.closings) usedIds.add(c.id);
        const freshId = (): string => {
          let id = this.#d.ids();
          let guard = 0;
          while (usedIds.has(id) && guard < 10_000) {
            id = this.#d.ids();
            guard += 1;
          }
          usedIds.add(id);
          return id;
        };
        const out = await work({ seat, tx, doc, nextSeq, freshId, legacy: legacyParsed });
        Object.assign(draft, plain(doc));
        afterDoc = doc;
        return out;
      }, seat.own);

      if (options?.notify !== false && scope.chat !== undefined && afterDoc !== undefined && this.#d.changed !== undefined) {
        const log = await buildSessionLog(seat, afterDoc, legacyParsed.entries);
        const view = sessionViewOf(log, afterDoc.header, { user: scope.user, chat: scope.chat, session: scope.session }, this.#d.now());
        this.#d.changed({ user: scope.user, chat: scope.chat, session: scope.session }, view, log.leftTurns());
      }
      return result;
    };

    if (options?.seat !== undefined) return runOnSeat(options.seat);
    const held = await this.#d.seats.hold(owner, this.#d.settings());
    try {
      return await runOnSeat(held.seat);
    } finally {
      held.release();
    }
  }

  /** Runs `work` with a live `PiCacheTarget` on `scope.turn`'s Pi conversation (used by post-release `keepTurnScratch`). */
  async withCacheTarget(
    scope: Scope & { turn: string },
    work: (target: { seat: Seat; conversationId: ConversationId; session: string; ownedFiles: Set<string>; ids(): string; now(): number }) => Promise<void>,
  ): Promise<void> {
    if (this.gone(scope)) return;
    const root = await this.#resolveRoot(scope);
    const owner = this.#owner(scope, root);
    const held = await this.#d.seats.hold(owner, this.#d.settings());
    try {
      const snap = await held.seat.harness.snapshot(SESSION_DOC, scope.session, held.seat.own);
      if (!isStoredSessionDoc(snap)) return;
      const rec = snap.turns[scope.turn];
      if (rec === undefined) return;
      const ownedFiles = new Set<string>(Object.values(snap.cachedFiles ?? {}).flat());
      await work({
        seat: held.seat,
        conversationId: rec.conversationId as ConversationId,
        session: scope.session,
        ownedFiles,
        ids: () => this.#d.ids(),
        now: () => this.#d.now(),
      });
    } finally {
      held.release();
    }
  }

  /**
   * Earlier sessions of the chat for `archive_search` (`SessionsStore`), projected from Pi entries
   * (never thinking, never writing `.jsonl`).
   */
  async searchableSessions(scope: Scope): Promise<{ session: string; path: string; text: string }[]> {
    const out: { session: string; path: string; text: string }[] = [];
    for (const session of await this.seatedIds(scope.user, scope.chat)) {
      if (session === scope.session) continue;
      const loaded = await this.read({ user: scope.user, chat: scope.chat, session });
      if (!loaded.exists) continue;
      // Serialize projected entries (intent, message text without thinking, tool result text, compaction summaries) in memory for `SessionsStore` search/read.
      const lines = loaded.log.entries
        .filter((entry) => entry.type === "intent" || entry.type === "message" || entry.type === "result" || entry.type === "compacted")
        .map((entry) => JSON.stringify(entry))
        .join("\n");
      if (lines !== "") out.push({ session, path: loaded.path, text: `${lines}\n` });
    }
    return out;
  }

  /**
   * Resolves a lead conversation for a turn on `seat`:
   * - If `pendingBeginAt` matches `scope.turn`: uses the sub-turn forked conversation.
   * - If `continue` / `resume` of existing turn `T`: continues `T.conversationId` (forking at `T.lastEntryId` if another turn wrote past it).
   * - If `parentTurn` is a Pi turn `P`: continues `P.conversationId` when `P.lastEntryId` is tip; else calls `tx.forkConversation(P.conversationId, P.lastEntryId)`!
   * - If `parentTurn` is `null` or only in legacy `.jsonl`: creates a fresh Pi conversation (seeding `CACHE_DOC` from legacy cache when parented to a legacy turn!).
   * Appends `rph.turn` for new turns and records the turn in `SESSION_DOC.turns`.
   */
  async beginTurn(
    seat: Seat,
    scope: Scope & { turn: string },
    input: {
      kind: TurnKind;
      lead: string;
      parent: string | null | undefined;
      continued: boolean;
      resuming: boolean;
      legacyCache?: ReadonlyMap<string, CachedEntry>;
      legacyLog?: SessionLog;
      current?: () => boolean;
    },
  ): Promise<{
    conversationId: ConversationId;
    turnId: string;
    firstEntryId: number;
    parentEntryId: string | null;
    forked: boolean;
    doc: StoredSessionDoc;
  }> {
    let seededLegacyCache = false;
    const existingKeyConv = await seat.find(scope.session, seat.own);
    const res = await this.mutate(
      scope,
      async ({ tx, doc, nextSeq, freshId, legacy }) => {
        if (input.current && !input.current()) throw new Error("forbidden");
        const legacyLog = input.legacyLog ?? new SessionLog(legacy.entries);
        // Check pending sub-turn `beginAt` fork for this turn (RPE 4.75).
        const pending = doc.pendingBeginAt?.forTurn === scope.turn ? doc.pendingBeginAt : undefined;
        if (pending !== undefined) delete doc.pendingBeginAt;

        const existing = input.continued || input.resuming ? doc.turns[scope.turn] : undefined;
        if (existing !== undefined) {
          const convId = existing.conversationId as ConversationId;
          const latest = await tx.latestEntryId(convId);
          let targetConv = convId;
          let forked = false;
          // Refresh `lastEntryId` if this turn is still the latest on its conversation (e.g. after a crash).
          const isLastOnConv = doc.turnOrder.findLast((id) => doc.turns[id]?.conversationId === existing.conversationId) === existing.turn;
          if (isLastOnConv && latest !== undefined && (latest as number) > existing.lastEntryId) {
            existing.lastEntryId = latest as number;
          }
          if (latest !== undefined && (latest as number) !== existing.lastEntryId) {
            const created = await tx.forkConversation(convId, existing.lastEntryId as EntryId, { ownership: { kind: "ownerless" } });
            targetConv = created.id;
            existing.conversationId = targetConv as number;
            if (!doc.conversations.includes(targetConv as number)) doc.conversations.push(targetConv as number);
            forked = true;
          }
          doc.activeConversation = targetConv as number;
          doc.newestRun = scope.turn;
          if (existingKeyConv !== targetConv) {
            const keyDoc = await tx.doc(KEYS, scope.session, targetConv as number);
            keyDoc.id = targetConv as number;
          }
          if (input.current && !input.current()) throw new Error("forbidden");
          return {
            conversationId: targetConv,
            turnId: existing.id,
            firstEntryId: existing.firstEntryId,
            parentEntryId: existing.parentTurn !== null ? (doc.turns[existing.parentTurn]?.id ?? legacyLog.tip(existing.parentTurn) ?? null) : (doc.opened?.id ?? legacyLog.opened?.id ?? null),
            forked,
            doc: cloneDoc(doc),
          };
        }

        const legacyTurn = input.continued || input.resuming ? legacyLog.turn(scope.turn) : undefined;
        if (legacyTurn !== undefined) {
          let targetConv: ConversationId;
          let firstEntryId = 0;
          if (existingKeyConv !== undefined) {
            targetConv = existingKeyConv;
            const latest = await tx.latestEntryId(existingKeyConv);
            firstEntryId = (latest as number | undefined) ?? 0;
          } else {
            const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
            targetConv = created.id;
          }
          const legacyTip = legacyLog.tip(scope.turn) ?? legacyTurn.id;
          const parentTurn = legacyTurn.parent !== null ? ((legacyLog.path(legacyTurn.parent).findLast((e) => e.type === "turn") as TurnEntry | undefined)?.turn ?? null) : null;
          const record: StoredTurnRecord = {
            id: legacyTurn.id,
            turn: scope.turn,
            kind: legacyTurn.kind,
            lead: legacyTurn.lead,
            parentTurn,
            ...(legacyTurn.follows !== undefined ? { follows: legacyTurn.follows } : {}),
            ...(legacyTurn.played !== undefined ? { played: { ...legacyTurn.played } } : {}),
            legacyParent: legacyTip,
            legacyContinued: true,
            conversationId: targetConv as number,
            firstEntryId,
            lastEntryId: firstEntryId,
            at: legacyTurn.at,
            seq: nextSeq(),
          };
          doc.turns[scope.turn] = record;
          if (!doc.turnOrder.includes(scope.turn)) doc.turnOrder.push(scope.turn);
          doc.leafTurn = scope.turn;
          doc.newestRun = scope.turn;
          doc.activeConversation = targetConv as number;
          if (!doc.conversations.includes(targetConv as number)) doc.conversations.push(targetConv as number);
          if (existingKeyConv !== targetConv) {
            const keyDoc = await tx.doc(KEYS, scope.session, targetConv as number);
            keyDoc.id = targetConv as number;
          }
          seededLegacyCache = true;
          if (input.current && !input.current()) throw new Error("forbidden");
          return {
            conversationId: targetConv,
            turnId: legacyTurn.id,
            firstEntryId,
            parentEntryId: legacyTurn.parent,
            forked: false,
            doc: cloneDoc(doc),
          };
        }

        // Resolve parent turn for a new / swipe / regenerate / impersonate turn.
        const legacyLeafTurn = legacyLog.leaf !== null ? ((legacyLog.path(legacyLog.leaf).findLast((e) => e.type === "turn") as TurnEntry | undefined)?.turn ?? null) : null;
        let parentTurn: string | null;
        if (input.parent === undefined) {
          parentTurn = doc.leafTurn ?? legacyLeafTurn;
        } else if (input.parent === null) {
          parentTurn = null;
        } else {
          parentTurn = doc.turns[input.parent] !== undefined || legacyLog.turn(input.parent) !== undefined ? input.parent : null;
        }

        let conversationId: ConversationId;
        let forked = false;
        let legacyParent: string | null | undefined;
        let parentEntryId: string | null = null;

        if (pending !== undefined) {
          conversationId = pending.conversationId as ConversationId;
          forked = true;
          parentTurn = pending.fromTurn;
          parentEntryId = doc.turns[pending.fromTurn]?.id ?? null;
        } else if (parentTurn === null) {
          const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
          conversationId = created.id;
          parentEntryId = doc.opened?.id ?? legacyLog.opened?.id ?? null;
        } else if (doc.turns[parentTurn] !== undefined) {
          const pt = doc.turns[parentTurn]!;
          const ptConv = pt.conversationId as ConversationId;
          const latest = await tx.latestEntryId(ptConv);
          const isLastOnConv = doc.turnOrder.findLast((id) => doc.turns[id]?.conversationId === pt.conversationId) === pt.turn;
          if (isLastOnConv && latest !== undefined && (latest as number) > pt.lastEntryId) {
            pt.lastEntryId = latest as number;
          }
          if (latest === undefined || (latest as number) === pt.lastEntryId) {
            // Parent's last entry IS conversation tip: continue directly with zero fork!
            conversationId = ptConv;
          } else if (pt.lastEntryId > 0) {
            // Swipe / regenerate / branch: native Pi fork at parent's last entry!
            const created = await tx.forkConversation(ptConv, pt.lastEntryId as EntryId, { ownership: { kind: "ownerless" } });
            conversationId = created.id;
            forked = true;
          } else {
            // Parent turn came from carried/copied entries (no Pi entries on `ptConv`): start a fresh conversation.
            const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
            conversationId = created.id;
          }
          parentEntryId = pt.id;
        } else {
          // Parent turn is in legacy Build 4 `.jsonl` / Build 2 `rph.session` prefix.
          // When continuing forward from the earlier build's latest turn on an existing Pi conversation (`rph.key[session]`), reuse that conversation so its transcript and usage ledger continue in place.
          if (existingKeyConv !== undefined && doc.turnOrder.length === 0 && parentTurn === legacyLeafTurn) {
            conversationId = existingKeyConv;
          } else {
            const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
            conversationId = created.id;
          }
          legacyParent = legacyLog.tip(parentTurn) ?? legacyLog.opened?.id ?? null;
          parentEntryId = legacyParent;
          seededLegacyCache = true;
        }

        const turnEntryId = freshId();
        const at = this.#d.now();
        const seq = nextSeq();
        const appended = await tx.appendEntry(conversationId, {
          kind: ENTRY_TURN,
          data: plain({
            id: turnEntryId,
            turn: scope.turn,
            kind: input.kind,
            lead: input.lead,
            ...(typeof input.parent === "string" ? { follows: input.parent } : {}),
            ...(parentTurn !== null ? { parentTurn } : {}),
            at,
          }),
        });

        const record: StoredTurnRecord = {
          id: turnEntryId,
          turn: scope.turn,
          kind: input.kind,
          lead: input.lead,
          parentTurn,
          ...(pending !== undefined ? { parentAtEntryId: pending.entryId } : {}),
          ...(typeof input.parent === "string" ? { follows: input.parent } : {}),
          ...(legacyParent !== undefined ? { legacyParent } : {}),
          conversationId: conversationId as number,
          firstEntryId: appended.id as number,
          lastEntryId: appended.id as number,
          at,
          seq,
        };
        doc.turns[scope.turn] = record;
        if (!doc.turnOrder.includes(scope.turn)) doc.turnOrder.push(scope.turn);
        // Following a previously left turn brings it back on path (matches `SessionLog.add`).
        if (typeof input.parent === "string") {
          delete doc.left[input.parent];
          delete doc.replaced[input.parent];
        }
        doc.leafTurn = scope.turn;
        doc.newestRun = scope.turn;
        doc.activeConversation = conversationId as number;
        if (!doc.conversations.includes(conversationId as number)) doc.conversations.push(conversationId as number);
        if (existingKeyConv !== conversationId) {
          const keyDoc = await tx.doc(KEYS, scope.session, conversationId as number);
          keyDoc.id = conversationId as number;
        }

        if (input.current && !input.current()) throw new Error("forbidden");
        return {
          conversationId,
          turnId: turnEntryId,
          firstEntryId: appended.id as number,
          parentEntryId,
          forked,
          doc: cloneDoc(doc),
        };
      },
      { seat },
    );

    if (seededLegacyCache && input.legacyCache !== undefined && input.legacyCache.size > 0) {
      await seedConversationCache(seat, res.conversationId, input.legacyCache);
    }
    return res;
  }

  /** Appends an `rph.intent` entry directly onto `conversationId`. */
  async recordIntent(seat: Seat, conversationId: ConversationId, turn: string, text: string, run?: string, call?: number): Promise<string> {
    const id = this.#d.ids();
    const at = this.#d.now();
    await seat.harness.commit(async (tx) => {
      await tx.appendEntry(conversationId, {
        kind: ENTRY_INTENT,
        data: plain({ id, turn, text, at, ...(run !== undefined ? { run } : {}), ...(call !== undefined ? { call } : {}) }),
      });
    }, seat.own);
    return id;
  }

  /** Records a lead's opening block in `SESSION_DOC.openings`. */
  async recordOpening(seat: Seat, scope: RunScope, lead: string, opening: JsonObject): Promise<void> {
    await this.mutate(
      scope,
      ({ doc, nextSeq }) => {
        doc.openings[lead] = { id: this.#d.ids(), at: this.#d.now(), seq: nextSeq(), opening };
      },
      { seat, notify: false },
    );
  }

  /** Records "Apply now" (`applied` + new lead openings) in `SESSION_DOC`. */
  async recordApplied(scope: Scope, openings: ReadonlyMap<string, JsonObject>): Promise<void> {
    await this.mutate(scope, ({ doc, nextSeq }) => {
      const seq = nextSeq();
      const press = { id: this.#d.ids(), at: this.#d.now(), seq };
      doc.applied = [...(doc.applied ?? []), press];
      doc.appliedSeq = seq;
      doc.openings = {};
      for (const [lead, opening] of openings) {
        doc.openings[lead] = { id: this.#d.ids(), at: this.#d.now(), seq: nextSeq(), opening };
      }
    });
  }

  /** Records a turns compaction (`rph.compacted` entry on conversation + `SESSION_DOC.compactions`, clearing `compactAsked`). */
  async recordTurnsCompaction(
    seat: Seat,
    scope: Scope & { turn: string },
    conversationId: ConversationId,
    input: {
      summary: string;
      kept: string;
      turns: string[];
      reason?: "would-not-fit" | "background" | "refused" | "asked" | "fold";
      before?: number;
      after?: number;
    },
  ): Promise<CompactedEntry> {
    const id = this.#d.ids();
    const at = this.#d.now();
    await this.mutate(
      scope,
      async ({ tx, doc, nextSeq }) => {
        const entry = await tx.appendEntry(conversationId, {
          kind: ENTRY_COMPACTED,
          data: plain({
            id,
            turn: scope.turn,
            summary: input.summary,
            kept: input.kept,
            turns: input.turns,
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
            ...(input.before !== undefined ? { before: input.before } : {}),
            ...(input.after !== undefined ? { after: input.after } : {}),
            at,
          }),
        });
        const seq = nextSeq();
        doc.compactions.push({
          id,
          turn: scope.turn,
          summary: input.summary,
          kept: input.kept,
          turns: [...input.turns],
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(input.before !== undefined ? { before: input.before } : {}),
          ...(input.after !== undefined ? { after: input.after } : {}),
          at,
          seq,
          conversationId: conversationId as number,
          entryId: entry.id as number,
        });
        doc.compactAsked = null;
        const turn = doc.turns[scope.turn];
        if (turn !== undefined) turn.lastEntryId = Math.max(turn.lastEntryId, entry.id as number);
      },
      { seat },
    );
    return {
      type: "compacted",
      id,
      parent: null,
      at,
      turn: scope.turn,
      summary: input.summary,
      kept: input.kept,
      turns: [...input.turns],
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      ...(input.before !== undefined ? { before: input.before } : {}),
      ...(input.after !== undefined ? { after: input.after } : {}),
    };
  }

  /** Records a Pi run compaction (`pi.compaction` entry's facts, completing 4.86 Commit 8) into `SESSION_DOC.compactions`. */
  async recordRunCompaction(
    seat: Seat,
    scope: RunScope,
    turn: string,
    input: {
      id?: string;
      summary: string;
      kept?: string;
      reason?: "would-not-fit" | "background" | "refused" | "asked" | "fold";
      before?: number;
      after?: number;
      conversationId?: number;
      entryId?: number;
    },
    root?: string,
  ): Promise<void> {
    await this.mutate(
      scope,
      ({ doc, nextSeq }) => {
        const id = input.id ?? (input.entryId !== undefined ? `pi:${input.entryId}` : this.#d.ids());
        if (doc.compactions.some((c) => c.id === id)) return;
        const turnRec = doc.turns[turn];
        doc.compactions.push({
          id,
          turn,
          summary: input.summary,
          kept: input.kept ?? turnRec?.id ?? turn,
          of: "run",
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(input.before !== undefined ? { before: input.before } : {}),
          ...(input.after !== undefined ? { after: input.after } : {}),
          at: this.#d.now(),
          seq: nextSeq(),
          ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
          ...(input.entryId !== undefined ? { entryId: input.entryId } : {}),
        });
      },
      { seat, ...(root !== undefined ? { root } : {}), notify: false },
    );
  }

  /** Records `rph.spent` (and optional `rph.halted`) at turn end, advancing `turns[turn].lastEntryId`. */
  async finishTurn(
    seat: Seat | undefined,
    scope: Scope & { turn: string },
    conversationId: ConversationId | undefined,
    spent: {
      usage: Usage;
      rounds?: number;
      limits?: { usage: Usage; rounds: number };
      runs?: string[];
      ms: number;
    },
    halted?: {
      cause: HaltCause;
      error?: JsonObject;
      limit?: JsonObject;
      shown: string;
      lead: { definition: string; connection: string; model: string; effort?: Effort };
      from: string;
      whole: boolean;
    },
  ): Promise<void> {
    const spentId = this.#d.ids();
    const haltedId = halted !== undefined ? this.#d.ids() : undefined;
    const at = this.#d.now();
    await this.mutate(
      scope,
      async ({ tx, doc }) => {
        const turn = doc.turns[scope.turn];
        const conv = conversationId ?? (turn?.conversationId as ConversationId | undefined);
        let latestId = turn?.lastEntryId ?? 0;
        if (conv !== undefined) {
          const tip = await tx.latestEntryId(conv);
          if (tip !== undefined) latestId = Math.max(latestId, tip as number);
          const sEntry = await tx.appendEntry(conv, {
            kind: ENTRY_SPENT,
            data: plain({ id: spentId, turn: scope.turn, ...spent, at }),
          });
          latestId = Math.max(latestId, sEntry.id as number);
          if (halted !== undefined && haltedId !== undefined) {
            const hEntry = await tx.appendEntry(conv, {
              kind: ENTRY_HALTED,
              data: plain({ id: haltedId, turn: scope.turn, ...halted, at }),
            });
            latestId = Math.max(latestId, hEntry.id as number);
          }
        }
        if (turn !== undefined) {
          turn.lastEntryId = latestId;
          turn.spent = { id: spentId, at, ...spent };
          if (halted !== undefined && haltedId !== undefined) turn.halted = { id: haltedId, at, ...halted };
          else delete turn.halted;
        }
        doc.newestRun = scope.turn;
      },
      { ...(seat !== undefined ? { seat } : {}) },
    );
  }

  /** Updates a turn's `halted` cause (e.g. when a parked turn is stopped during close). */
  async recordHalted(scope: Scope & { turn: string }, halted: NonNullable<StoredTurnRecord["halted"]>): Promise<void> {
    await this.mutate(scope, async ({ tx, doc }) => {
      const turn = doc.turns[scope.turn];
      if (turn === undefined) return;
      const conv = turn.conversationId as ConversationId;
      const hEntry = await tx.appendEntry(conv, { kind: ENTRY_HALTED, data: plain({ ...halted, turn: scope.turn }) });
      turn.lastEntryId = Math.max(turn.lastEntryId, hEntry.id as number);
      turn.halted = halted;
    });
  }

  /** Records the reply release cursors on `turns[scope.turn].release` (for RPE 4.75 `play_carry`). */
  async recordRelease(seat: Seat, scope: Scope & { turn: string }, release: TurnReleasePoint): Promise<void> {
    await this.mutate(
      scope,
      ({ doc }) => {
        const turn = doc.turns[scope.turn];
        if (turn !== undefined) turn.release = release;
      },
      { seat, notify: false },
    );
  }

  /** Reads the recorded release point for `scope.turn`, if any. */
  async releasePoint(scope: Scope & { turn: string }): Promise<TurnReleasePoint | undefined> {
    const loaded = await this.read(scope);
    return loaded.doc?.turns[scope.turn]?.release;
  }

  /** Records a non-lead agent run's metadata (`agent`, `job`, `talk`, `standing`) in `SESSION_DOC`. */
  async beginAgentSession(
    scope: RunScope,
    root: string,
    header: Required<Pick<SessionHeader, "kind" | "parent" | "agent">> & Pick<SessionHeader, "key" | "laidAt" | "handle" | "ranIn">,
    turn: string,
    conversationId?: ConversationId,
    seat?: Seat,
  ): Promise<void> {
    const write = this.mutate(
      scope,
      async ({ tx, doc, nextSeq }) => {
        doc.header = { ...doc.header, ...header };
        if (conversationId !== undefined) {
          if (!doc.conversations.includes(conversationId as number)) doc.conversations.push(conversationId as number);
          doc.activeConversation = conversationId as number;
        }
        if (header.kind !== "standing" && doc.turns[turn] === undefined) {
          const turnId = this.#d.ids();
          const at = this.#d.now();
          let firstEntryId = 0;
          if (conversationId !== undefined) {
            const appended = await tx.appendEntry(conversationId, {
              kind: ENTRY_TURN,
              data: plain({ id: turnId, turn, kind: "new", lead: header.agent, at }),
            });
            firstEntryId = appended.id as number;
          }
          doc.turns[turn] = {
            id: turnId,
            turn,
            kind: "new",
            lead: header.agent,
            parentTurn: doc.leafTurn,
            conversationId: (conversationId ?? 0) as number,
            firstEntryId,
            lastEntryId: firstEntryId,
            at,
            seq: nextSeq(),
          };
          doc.turnOrder.push(turn);
          doc.leafTurn = turn;
        }
      },
      { ...(seat !== undefined ? { seat } : {}), root, headerExtra: header },
    );
    if (conversationId !== undefined && header.kind === "talk") {
      this.#d.seats.startingTalk(scope, turn, conversationId, write);
    }
    return write;
  }

  /** Closes a non-lead agent session at run end (`rph.closed` + `SESSION_DOC.closings`). */
  async closeAgentSession(scope: RunScope, root: string, turn: string, conversationId?: ConversationId, seat?: Seat): Promise<void> {
    const isClosed = (s: Seat | undefined): boolean => s?.closing === true || s?.own.abortSignal?.aborted === true;
    if (isClosed(seat)) return;
    try {
      await this.mutate(
        scope,
        async ({ tx, doc, nextSeq }) => {
          if (doc.closings.length > 0) return;
          const id = this.#d.ids();
          const at = this.#d.now();
          const conv = conversationId ?? (doc.activeConversation as ConversationId | undefined);
          if (conv !== undefined) {
            const latest = await tx.latestEntryId(conv);
            const closed = await tx.appendEntry(conv, { kind: ENTRY_CLOSED, data: plain({ id, turn, at }) });
            const turnRec = doc.turns[turn];
            if (turnRec !== undefined) turnRec.lastEntryId = Math.max(turnRec.lastEntryId, (latest as number | undefined) ?? 0, closed.id as number);
          }
          doc.closings.push({ id, at, seq: nextSeq(), turn });
        },
        { ...(seat !== undefined ? { seat } : {}), root },
      );
    } catch (error) {
      if (isClosed(seat)) return;
      throw error;
    }
  }

  /** Opens a session (`SessionsApi.open`), recording `opened` once. */
  async openSession(scope: Scope, opening?: { summary?: string }): Promise<{ view: SessionView; openedNow: boolean }> {
    let openedNow = false;
    await this.mutate(scope, ({ doc, nextSeq, legacy }) => {
      const legacyOpened = legacy.entries.some((e) => e.type === "opened");
      if (doc.opened !== undefined || legacyOpened) return;
      openedNow = true;
      doc.opened = {
        id: this.#d.ids(),
        at: this.#d.now(),
        seq: nextSeq(),
        ...(opening?.summary !== undefined && opening.summary !== "" ? { summary: opening.summary } : {}),
      };
    });
    const loaded = await this.read(scope);
    return { view: sessionViewOf(loaded.log, loaded.header, scope, this.#d.now()), openedNow };
  }

  /** Updates the summary a session opens with (`SessionsApi.opensWith`). */
  async setOpensWith(scope: Scope, summary: string): Promise<SessionView> {
    const before = await this.read(scope);
    const nowSummary = before.log.opensWith?.summary ?? before.log.opened?.summary ?? "";
    if (summary !== nowSummary) {
      await this.mutate(scope, ({ doc, nextSeq }) => {
        doc.opensWith = { id: this.#d.ids(), at: this.#d.now(), seq: nextSeq(), summary };
      });
    }
    const loaded = await this.read(scope);
    return sessionViewOf(loaded.log, loaded.header, scope, this.#d.now());
  }

  /** Join the indexed thread's Pi commit. A talk has one linear turn per
   * admitted run. Do not project its conversations to change a closing. */
  async markTalk(tx: Tx, scope: RunScope, run: string, at: number, undo?: string) {
    const doc = await tx.doc(SESSION_DOC, scope.session, null);
    if (!isStoredSessionDoc(doc) || doc.header.kind !== "talk" || doc.header.id !== scope.session ||
        doc.header.user !== scope.user || doc.header.chat !== scope.chat || doc.header.ranIn?.session !== scope.session ||
        doc.leafTurn !== run || doc.turnOrder.at(-1) !== run || doc.turns[run]?.turn !== run) throw new Error("talk-session");
    const previous = doc.closings.at(-1);
    const standing = previous && !doc.reopened[previous.id] ? previous : undefined;
    const id = this.#d.ids();
    if (undo !== undefined) {
      if (!standing || standing.id !== undo || standing.by !== "user" || standing.turn !== undefined) throw new Error("talk-closing");
      doc.reopened[undo] = { id, at, seq: ++doc.seq };
    } else {
      if (standing) throw new Error("talk-closed");
      doc.closings.push({ id, at, seq: ++doc.seq, by: "user" });
    }
    const { header, turnOrder } = doc;
    const { user, chat, session } = scope;
    const view: SessionView | undefined = chat === undefined ? undefined : {
      user, chat, id: session, kind: "talk", agent: header.agent, parent: header.parent && { ...header.parent },
      opened: header.at, turns: turnOrder.length,
      ...(undo === undefined ? { state: "closed", by: "user", closedAt: at, closedHow: "user" } : { state: "open" }),
    };
    return { id, publish: () => { if (view && chat !== undefined) this.#d.changed?.({ user, chat, session }, view, []); } };
  }

  /** Closes a session (`SessionsApi.close` / talk close), writing `rph.closed` on the turn's conversation when named. */
  async closeSession(scope: Scope, how?: { by?: "user"; turn?: string }): Promise<SessionView> {
    const turn = how?.turn ?? scope.turn;
    const by = how?.by;
    await this.mutate(scope, async ({ tx, doc, nextSeq }) => {
      const id = this.#d.ids();
      const at = this.#d.now();
      const turnRec = turn !== undefined ? doc.turns[turn] : undefined;
      if (turnRec !== undefined) {
        const conv = turnRec.conversationId as ConversationId;
        const closed = await tx.appendEntry(conv, { kind: ENTRY_CLOSED, data: plain({ id, ...(turn !== undefined ? { turn } : {}), ...(by !== undefined ? { by } : {}), at }) });
        turnRec.lastEntryId = Math.max(turnRec.lastEntryId, closed.id as number);
      }
      doc.closings.push({ id, at, seq: nextSeq(), ...(turn !== undefined ? { turn } : {}), ...(by !== undefined ? { by } : {}) });
    });
    const loaded = await this.read(scope);
    return sessionViewOf(loaded.log, loaded.header, scope, this.#d.now());
  }

  /** Takes back the owner's own closings that stand (`SessionsApi.reopen` / talk reopen). */
  async reopenSession(scope: Scope): Promise<{ view: SessionView; reopened: boolean }> {
    const before = await this.read(scope);
    const turns = new Set(pathTurns(before.log, before.log.leaf).map((t) => t.entry.turn));
    const his = before.log.entries.filter(
      (entry): entry is ClosedEntry =>
        entry.type === "closed" &&
        entry.by === "user" &&
        before.log.reopened(entry.id) === undefined &&
        (entry.turn === undefined || turns.has(entry.turn) || (before.log.turn(entry.turn) === undefined && !before.log.left(entry.turn))),
    );
    if (his.length === 0) return { view: sessionViewOf(before.log, before.header, scope, this.#d.now()), reopened: false };
    await this.mutate(scope, ({ doc, nextSeq }) => {
      for (const closing of his) {
        if (doc.reopened[closing.id] !== undefined) continue;
        doc.reopened[closing.id] = { id: this.#d.ids(), at: this.#d.now(), seq: nextSeq() };
      }
    });
    const after = await this.read(scope);
    return { view: sessionViewOf(after.log, after.header, scope, this.#d.now()), reopened: standingClosingOf(after.log) === undefined };
  }

  /** Marks a host compaction ask (`SessionsApi.compact`). */
  async askCompact(scope: Scope): Promise<SessionView> {
    await this.mutate(scope, ({ doc, nextSeq }) => {
      if (doc.compactAsked === undefined || doc.compactAsked === null) {
        doc.compactAsked = { id: this.#d.ids(), at: this.#d.now(), seq: nextSeq() };
      }
    });
    const after = await this.read(scope);
    return sessionViewOf(after.log, after.header, scope, this.#d.now());
  }

  /** Undoes a summary (`SessionsApi.uncompact`). */
  async undoCompaction(scope: Scope, id: string): Promise<CompactionView[]> {
    const before = await this.read(scope);
    const entry = before.log.get(id);
    if (entry?.type === "compacted" && before.log.undone(id) === undefined) {
      await this.mutate(scope, ({ doc, nextSeq }) => {
        if (doc.uncompacted[id] === undefined) doc.uncompacted[id] = { id: this.#d.ids(), at: this.#d.now(), seq: nextSeq() };
      });
    }
    const after = await this.read(scope);
    return sessionCompactionsOf(after.log);
  }

  /** Marks a turn off the path (`Harness.turnLeft`). */
  async markTurnLeft(scope: Scope & { turn: string }): Promise<{ reopened: boolean }> {
    const before = await this.read(scope);
    if (before.log.tip(scope.turn) === undefined) return { reopened: false };
    const was = standingClosingOf(before.log);
    await this.mutate(scope, ({ doc, nextSeq }) => {
      const mark: StoredLeftMark = { id: this.#d.ids(), type: "left", turn: scope.turn, at: this.#d.now(), seq: nextSeq() };
      if (doc.left[scope.turn] === undefined) doc.left[scope.turn] = mark;
      doc.leftHistory = [...(doc.leftHistory ?? Object.values(doc.left)), mark];
      if (doc.leafTurn === scope.turn) doc.leafTurn = doc.turns[scope.turn]?.parentTurn ?? null;
    });
    const after = await this.read(scope);
    return { reopened: was !== undefined && standingClosingOf(after.log) === undefined };
  }

  /** Marks an earlier attempt shown again (`Harness.turnShown`). */
  async markTurnShown(scope: Scope & { turn: string }): Promise<{ wasClosed: ClosedEntry | undefined; nowClosed: ClosedEntry | undefined }> {
    const before = await this.read(scope);
    if (before.log.tip(scope.turn) === undefined) return { wasClosed: undefined, nowClosed: undefined };
    const wasClosed = standingClosingOf(before.log);
    const shownEntry = before.log.turn(scope.turn);
    const placeOf = (entry: TurnEntry): string | null => {
      const parent = entry.parent === null ? undefined : before.log.get(entry.parent);
      if (parent === undefined) return entry.parent;
      return parent.type === "opened" || parent.turn === undefined ? `entry ${parent.id}` : `turn ${parent.turn}`;
    };
    const siblings =
      shownEntry === undefined
        ? []
        : before.log.entries
            .filter((e): e is TurnEntry => e.type === "turn" && e.turn !== scope.turn && placeOf(e) === placeOf(shownEntry))
            .map((e) => e.turn);
    await this.mutate(scope, ({ doc, nextSeq }) => {
      const mark: StoredLeftMark = { id: this.#d.ids(), type: "shown", turn: scope.turn, at: this.#d.now(), seq: nextSeq() };
      doc.leftHistory = [...(doc.leftHistory ?? Object.values(doc.left)), mark];
      delete doc.left[scope.turn];
      delete doc.replaced[scope.turn];
      for (const other of siblings) {
        if (doc.left[other] === undefined) doc.left[other] = mark;
        doc.replaced[other] = scope.turn;
        if (doc.leafTurn === other) doc.leafTurn = scope.turn;
      }
    });
    const after = await this.read(scope);
    return { wasClosed, nowClosed: standingClosingOf(after.log) };
  }

  /**
   * Branches `from` at `from.turn` into a new session `to` (`SessionsApi.fork`):
   * Always gives `to` a standalone Pi conversation seeded with `from`'s projected path entries
   * (never `from`'s thinking) and `CACHE_DOC`, so another session never pins `from`'s Pi
   * conversation when `from` is forgotten (`kept: []`).
   */
  async forkSession(from: Scope & { turn: string }, to: Scope): Promise<{ view: SessionView; forkedConversation: boolean }> {
    const source = await this.read(from);
    const tip = source.log.tip(from.turn);
    if (tip === undefined) throw new Error(`The session ${from.session} has no turn ${from.turn} to branch from.`);
    const target = await this.read(to);
    if (target.exists) throw new Error(`The session ${to.session} has begun already; a branch begins a session of its own.`);

    const path = source.log.path(tip);
    const pathEntriesByTurn = new Map<string, SessionEntry[]>();
    const pathTurnsOrder: TurnEntry[] = [];
    for (const entry of path) {
      if (entry.type === "turn") {
        const played = entry.played ?? { chat: from.chat, session: from.session };
        pathTurnsOrder.push({ ...entry, played });
        pathEntriesByTurn.set(entry.turn, [{ ...entry, played }]);
      } else if (entry.type !== "opened" && entry.turn !== undefined) {
        pathEntriesByTurn.get(entry.turn)?.push(entry);
      }
    }

    const forkedConversation = false;
    let seedCacheEntries: Map<string, CachedEntry> | undefined;
    let toConvForSeed: ConversationId | undefined;

    await this.mutate(
      to,
      async ({ tx, doc, nextSeq }) => {
        const now = this.#d.now();
        doc.header = {
          type: "session",
          version: 1,
          id: to.session,
          user: to.user,
          chat: to.chat,
          at: now,
          from: { chat: from.chat, session: from.session, turn: from.turn },
        };

        // Never call `tx.forkConversation` across different sessions: a cross-session fork must stand on its own conversation so forgetting `from` deletes `from`'s conversation and thinking whole (`kept: []`).
        const targetConv = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
        seedCacheEntries = source.cache;
        toConvForSeed = targetConv;
        const ancestorCutoffs = new Map<number, number>();

        doc.conversations = [targetConv as number];
        doc.activeConversation = targetConv as number;
        const keyDoc = await tx.doc(KEYS, to.session, targetConv as number);
        keyDoc.id = targetConv as number;

        // Copy `opened` if present on path.
        const openedOnPath = path.find((e) => e.type === "opened");
        if (openedOnPath !== undefined && openedOnPath.type === "opened") {
          doc.opened = { id: openedOnPath.id, at: openedOnPath.at, seq: nextSeq(), ...(openedOnPath.summary !== undefined ? { summary: openedOnPath.summary } : {}) };
        }

        // Preserve relative ordering of turns, compactions, closings, and left marks from `source.log`!
        type Placed = { place: number; apply: () => void };
        const items: Placed[] = [];

        let prevTurnId: string | null = null;
        for (const turnEntry of pathTurnsOrder) {
          const parentTurn = prevTurnId;
          prevTurnId = turnEntry.turn;
          const orig = source.doc?.turns[turnEntry.turn];
          const cutoff = orig !== undefined ? ancestorCutoffs.get(orig.conversationId) : undefined;
          const inAncestry = forkedConversation && orig !== undefined && cutoff !== undefined && orig.lastEntryId <= cutoff && (orig.copiedEntries === undefined || orig.copiedEntries.length === 0);
          const place = source.log.place(turnEntry.id);
          items.push({
            place,
            apply: () => {
              const turnEntries = pathEntriesByTurn.get(turnEntry.turn) ?? [turnEntry];
              doc.turns[turnEntry.turn] = {
                id: turnEntry.id,
                turn: turnEntry.turn,
                kind: turnEntry.kind,
                lead: turnEntry.lead,
                parentTurn,
                ...(turnEntry.follows !== undefined ? { follows: turnEntry.follows } : {}),
                ...(turnEntry.played !== undefined ? { played: { ...turnEntry.played } } : {}),
                conversationId: targetConv as number,
                firstEntryId: inAncestry ? orig!.firstEntryId : 0,
                lastEntryId: inAncestry ? orig!.lastEntryId : 0,
                at: turnEntry.at,
                seq: nextSeq(),
                ...(orig?.spent !== undefined ? { spent: { ...orig.spent } } : {}),
                ...(!inAncestry ? { copiedEntries: turnEntries } : {}),
              };
              doc.turnOrder.push(turnEntry.turn);
            },
          });
          // Preserve `left` marks for turns before `from.turn` in their exact place relative to compactions.
          if (turnEntry.turn !== from.turn) {
            const mark = source.log.leftBy(turnEntry.turn);
            if (mark !== undefined) {
              items.push({
                place: source.log.place(mark.id),
                apply: () => {
                  const leftMark: StoredLeftMark = { id: mark.id, type: "left", turn: turnEntry.turn, at: mark.at, seq: nextSeq() };
                  doc.left[turnEntry.turn] = leftMark;
                  doc.leftHistory = [...(doc.leftHistory ?? []), leftMark];
                },
              });
            }
          }
        }

        // Copy standing compactions & closings & reopenings on path.
        for (const entry of path) {
          if (entry.type === "compacted") {
            items.push({
              place: source.log.place(entry.id),
              apply: () => {
                doc.compactions.push({
                  id: entry.id,
                  turn: entry.turn,
                  summary: entry.summary,
                  kept: entry.kept,
                  ...(entry.of !== undefined ? { of: entry.of } : {}),
                  ...(entry.turns !== undefined ? { turns: [...entry.turns] } : {}),
                  ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
                  ...(entry.before !== undefined ? { before: entry.before } : {}),
                  ...(entry.after !== undefined ? { after: entry.after } : {}),
                  at: entry.at,
                  seq: nextSeq(),
                });
                const undone = source.log.undone(entry.id);
                if (undone !== undefined) doc.uncompacted[entry.id] = { id: undone.id, at: undone.at, seq: nextSeq() };
              },
            });
          } else if (entry.type === "closed") {
            items.push({
              place: source.log.place(entry.id),
              apply: () => {
                doc.closings.push({ id: entry.id, at: entry.at, seq: nextSeq(), ...(entry.turn !== undefined ? { turn: entry.turn } : {}), ...(entry.by !== undefined ? { by: entry.by } : {}) });
                const undo = source.log.reopened(entry.id);
                if (undo !== undefined) doc.reopened[entry.id] = { id: undo.id, at: undo.at, seq: nextSeq() };
              },
            });
          }
        }

        items.sort((a, b) => a.place - b.place);
        for (const item of items) item.apply();

        // Copy each lead's newest opening block and newest `opensWith`.
        for (const opening of source.log.openings()) {
          doc.openings[opening.lead] = { id: opening.id, at: opening.at, seq: nextSeq(), opening: opening.opening };
        }
        const opens = source.log.opensWith;
        if (opens !== undefined) doc.opensWith = { id: opens.id, at: opens.at, seq: nextSeq(), summary: opens.summary };
        doc.leafTurn = from.turn;

        // Preserve RPH-owned cache file names for dedup / `hostCached`.
        if (source.doc?.cachedFiles !== undefined) doc.cachedFiles = plain(source.doc.cachedFiles) as unknown as Record<string, string[]>;
        else if (source.ownedCacheFiles.size > 0) {
          const files: Record<string, string[]> = {};
          for (const entry of source.log.entries) {
            if (entry.type !== "cached") continue;
            const list = files[entry.key] ?? [];
            if (!list.includes(entry.file)) list.push(entry.file);
            files[entry.key] = list;
          }
          doc.cachedFiles = files;
        }
      },
    );

    if (seedCacheEntries !== undefined && seedCacheEntries.size > 0 && toConvForSeed !== undefined) {
      const held = await this.#d.seats.hold(this.#owner(to), this.#d.settings());
      try {
        await seedConversationCache(held.seat, toConvForSeed, seedCacheEntries);
      } finally {
        held.release();
      }
    }

    const after = await this.read(to);
    return { view: sessionViewOf(after.log, after.header, to, this.#d.now()), forkedConversation };
  }

  /** Looks up recorded result metadata (`file`, `notKept`) for a call id in a session (used by rescue). */
  async recordedResult(scope: RunScope, callId: string, options?: { seat?: Seat; conversationId?: ConversationId; root?: string }): Promise<{ file?: string; notKept?: true } | undefined> {
    if (options?.seat !== undefined && options.conversationId !== undefined) {
      const handle = await options.seat.harness.conversation(options.conversationId, options.seat.own);
      if (handle !== undefined) {
        const entries = await entriesOf(handle, options.seat.own);
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const entry = entries[i]!;
          if (entry.kind !== "pi.tool-result") continue;
          const msg = entry.model?.[0];
          if (msg?.role !== "toolResult" || msg.toolCallId !== callId) continue;
          const rec = recordedFromDetails(msg.details);
          return { ...(rec?.file !== undefined ? { file: rec.file } : {}), ...(rec?.notKept === true ? { notKept: true as const } : {}) };
        }
      }
    }
    const loaded = await this.read(scope, options);
    const found = loaded.log.result(callId);
    return found === undefined ? undefined : { ...(found.file !== undefined ? { file: found.file } : {}), ...(found.notKept === true ? { notKept: true as const } : {}) };
  }

  /** Reads `header.laidAt` for a session (for cache-warm size laying). */
  async laidAt(scope: RunScope, root?: string): Promise<number | undefined> {
    try {
      const loaded = await this.read(scope, root !== undefined ? { root } : undefined);
      return loaded.header?.laidAt;
    } catch {
      return undefined;
    }
  }

  /**
   * Sets a sub-turn begin/fork point for the lead (`SessionsApi.beginAt(scope, { lead: true }, point)`):
   * forks the lead's conversation at `point` (`"release"` or explicit entry id), cuts untaken
   * `rph.said` inbox words queued after that point, and queues `pendingBeginAt` for `scope.turn`.
   */
  async beginLeadAt(
    scope: Scope & { turn: string },
    point: { turn: string; at: "release" | number },
    givenSeat?: Seat,
    current?: () => boolean,
  ): Promise<{ target: "lead"; applied: boolean; entry?: number; cutWords: number }> {
    const owner = this.#owner(scope);
    if (givenSeat === undefined && !(await this.#d.seats.stored(owner))) return { target: "lead", applied: false, cutWords: 0 };
    const held = givenSeat === undefined ? await this.#d.seats.hold(owner, this.#d.settings()) : undefined;
    try {
      const seat = givenSeat ?? held!.seat;
      const snap = await seat.harness.snapshot(SESSION_DOC, scope.session, seat.own);
      if (!isStoredSessionDoc(snap)) return { target: "lead", applied: false, cutWords: 0 };
      const turnRec = snap.turns[point.turn];
      if (turnRec === undefined) return { target: "lead", applied: false, cutWords: 0 };
      let sourceConv: ConversationId;
      let cutEntryId: number;
      let cutAt: number;
      let keepQueuedIds: ReadonlySet<string> | undefined;

      if (point.at === "release") {
        const rel = turnRec.release;
        if (rel?.lead === undefined) return { target: "lead", applied: false, cutWords: 0 };
        sourceConv = rel.lead.conversation as ConversationId;
        cutEntryId = rel.lead.entry;
        cutAt = rel.at;
        const kept = rel.queuedSaid?.[String(sourceConv)];
        if (kept !== undefined) keepQueuedIds = new Set(kept);
      } else {
        sourceConv = turnRec.conversationId as ConversationId;
        cutEntryId = point.at;
        const handle = await seat.harness.conversation(sourceConv, seat.own);
        const all = handle !== undefined ? await entriesOf(handle, seat.own) : [];
        const matched = all.find((e) => (e.id as number) === cutEntryId);
        if (matched === undefined) return { target: "lead", applied: false, cutWords: 0 };
        const dataAt = isMapping(matched.data) && typeof matched.data["at"] === "number" ? matched.data["at"] : undefined;
        const modelAt = matched.model?.[0] && "timestamp" in matched.model[0] && typeof matched.model[0].timestamp === "number" ? matched.model[0].timestamp : undefined;
        cutAt = dataAt ?? modelAt ?? turnRec.at;
      }

      // Inspect queued `rph.said` submissions on `sourceConv` before forking.
      const queued = await seat.queuedSaid(sourceConv, seat.own);
      let cutWords = 0;
      const carriedWords: typeof queued = [];
      for (const one of queued) {
        const afterCut =
          keepQueuedIds !== undefined
            ? !keepQueuedIds.has(one.data.id) && (one.data.turn === point.turn || one.data.at >= cutAt)
            : one.data.at > cutAt;
        if (afterCut) {
          if (current && !current()) throw new Error("forbidden");
          await seat.withdraw(one.submissionId);
          cutWords += 1;
        } else {
          carriedWords.push(one);
        }
      }

      let forkedConvId: ConversationId | undefined;
      await this.mutate(
        scope,
        async ({ tx, doc }) => {
          if (current && !current()) throw new Error("forbidden");
          const forked = await tx.forkConversation(sourceConv, cutEntryId as EntryId, { ownership: { kind: "ownerless" } });
          if (current && !current()) throw new Error("forbidden");
          forkedConvId = forked.id;
          if (!doc.conversations.includes(forked.id as number)) doc.conversations.push(forked.id as number);
          doc.pendingBeginAt = { forTurn: scope.turn, conversationId: forked.id as number, entryId: cutEntryId, fromTurn: point.turn, at: cutAt };
        },
        { seat, notify: false },
      );

      if (forkedConvId !== undefined && carriedWords.length > 0) {
        for (const one of carriedWords) {
          if (current && !current()) throw new Error("forbidden");
          await seat.admitSaid(forkedConvId, one.data, { passive: true, requestId: `carry:${one.data.id}:${scope.turn}`, standalone: true });
        }
      }

      return { target: "lead", applied: true, entry: cutEntryId, cutWords };
    } finally {
      held?.release();
    }
  }

  /** Reads a legacy Build 4 `.jsonl` file safely (never throws; returns `unreadable` on refusal/error). */
  async #readLegacyFileSafe(scope: RunScope, path: string): Promise<{ text?: string; unreadable?: Unreadable }> {
    let read: FileRead;
    try {
      read = await this.#d.files.read(scope, path);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#d.log.error("The session file could not be read; nothing of its earlier turns is known.", { session: scope.session, path, error: reason });
      return { unreadable: { reason } };
    }
    if (read.status === "missing") return {};
    if (read.status === "refused") {
      this.#d.log.error("The session file could not be read; nothing of its earlier turns is known.", { session: scope.session, path, reason: read.reason });
      return { unreadable: { reason: read.reason } };
    }
    return { text: read.text };
  }

  /** Compares a carried Build 4 `.jsonl` file against its recorded `(bytes, hash)`, returning whole lines added since or `drift`. */
  async #checkLegacyFile(scope: RunScope, carried: CarriedFile): Promise<{ tail?: string; carriedBytes: number; drift?: CarriedDrift }> {
    let read: FileRead;
    try {
      read = await this.#d.files.read(scope, carried.path);
    } catch {
      return { carriedBytes: carried.bytes };
    }
    if (read.status !== "read") return { carriedBytes: carried.bytes };
    const bytes = Buffer.from(read.text, "utf8");
    const hashOf = (upTo: number): string => createHash("sha256").update(bytes.subarray(0, upTo)).digest("hex");
    if (bytes.length >= carried.bytes && hashOf(carried.bytes) === carried.hash) {
      const end = bytes.lastIndexOf(0x0a);
      if (end + 1 <= carried.bytes) return { carriedBytes: carried.bytes };
      return { tail: bytes.subarray(carried.bytes, end + 1).toString("utf8"), carriedBytes: carried.bytes };
    }
    const drift: CarriedDrift = { path: carried.path, carried, bytes: bytes.length, hash: hashOf(bytes.length) };
    this.#d.log.warn("A session file of an earlier build changed after it was carried into its database; the database's lines stand and its change is not taken in.", {
      session: scope.session,
      path: carried.path,
      carriedBytes: carried.bytes,
      bytes: drift.bytes,
    });
    return { carriedBytes: carried.bytes, drift };
  }
}

/** Computes `SessionView` from a projected `SessionLog` and header. */
export function sessionViewOf(log: SessionLog, header: SessionHeader | undefined, scope: Scope, now: number): SessionView {
  const turns = pathTurns(log, log.leaf);
  const onPath = new Set(turns.map((t) => t.entry.turn));
  const closing = log.entries
    .filter((entry): entry is ClosedEntry => entry.type === "closed" && log.reopened(entry.id) === undefined && (entry.turn === undefined || onPath.has(entry.turn) || (log.turn(entry.turn) === undefined && !log.left(entry.turn))))
    .at(-1);
  const kind = header?.kind ?? "scene";
  return {
    id: scope.session,
    user: scope.user,
    chat: scope.chat,
    kind,
    ...(header?.parent !== undefined ? { parent: header.parent } : {}),
    ...(header?.agent !== undefined ? { agent: header.agent } : {}),
    ...(header?.key !== undefined ? { key: header.key } : {}),
    state: closing === undefined ? "open" : "closed",
    opened: log.opened?.at ?? header?.at ?? now,
    ...(closing?.turn !== undefined ? { closedBy: closing.turn } : {}),
    ...(closing?.by !== undefined ? { by: closing.by } : {}),
    ...(closing !== undefined ? { closedAt: closing.at, closedHow: closing.by === "user" ? "user" : kind === "scene" ? (closing.turn === undefined ? "host" : "turn") : kind === "job" ? "job" : "run" } : {}),
    ...(header?.from !== undefined ? { from: header.from } : {}),
    turns: turns.length,
    ...(log.asked !== undefined ? { compactAsked: true as const } : {}),
  };
}

/** Computes `CompactionView[]` from a projected `SessionLog` (covering both `turns` and Pi `run` compactions). */
export function sessionCompactionsOf(log: SessionLog): CompactionView[] {
  const onPath = new Set(log.path(log.leaf).map((entry) => entry.id));
  return log.entries.flatMap((entry): CompactionView[] => {
    if (entry.type !== "compacted") return [];
    const undone = log.undone(entry.id) !== undefined;
    return [
      {
        id: entry.id,
        turn: entry.turn,
        summary: entry.summary,
        at: entry.at,
        of: entry.of ?? "turns",
        turns: [...(entry.turns ?? [])],
        ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
        ...(entry.before !== undefined ? { before: entry.before } : {}),
        ...(entry.after !== undefined ? { after: entry.after } : {}),
        stands: onPath.has(entry.id) && summaryStands(log, entry),
        ...(undone ? { undone: true as const } : {}),
      },
    ];
  });
}

/** Standing closing of a `SessionLog`, if any. */
export function standingClosingOf(log: SessionLog): ClosedEntry | undefined {
  const onPath = new Set(pathTurns(log, log.leaf).map((t) => t.entry.turn));
  return log.entries
    .filter((entry): entry is ClosedEntry => entry.type === "closed" && log.reopened(entry.id) === undefined && (entry.turn === undefined || onPath.has(entry.turn) || (log.turn(entry.turn) === undefined && !log.left(entry.turn))))
    .at(-1);
}
