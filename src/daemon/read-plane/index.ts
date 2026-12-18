// PLAN 2.1.1.10 (W1). Worker-Free PostgreSQL Read Plane (< 5 ms, 0 SessionWorker spawns).
// Reads conversations, full-window context inventories, actors, rooms, standing summaries,
// compactions, usage windows, and AI provenance directly from the daemon's PostgreSQL pool.
import { apply } from "@earendil-works/chord/delta";
import type { JsonValue as ChordJsonValue } from "@earendil-works/chord/json";
import type { Context } from "@earendil-works/chord/context";
import {
  ROOT_CONVERSATION_ID,
  type ConversationRecord,
  type ConversationView,
  type EntryRecord,
  type JsonObject,
  type LiveState,
  type TaskGraph,
  type TaskRecord,
  type UsageState,
} from "@earendil-works/pi-durable";
import type {
  ActorSummary,
  CompactionSummaryItem,
  ContextInventory,
  EntryProvenance,
  HostModelInfo,
  PendingApproval,
  PendingQuestion,
  ReadConversationResult,
  RoomMessage,
  RoomReadResult,
  RoomSummary,
  StandingSummaryRead,
  UsageWindowRead,
} from "rp-harness/contracts";
import type { Sql } from "postgres";
import { buildContextInventory, previewFromEntry } from "../../context/window/zoom.ts";
import { visibleRoom } from "../../core/rooms/engine.ts";
import type { SessionCatalog } from "../catalog/index.ts";

export type ReadPlaneOptions = {
  sql: Sql;
  catalog: SessionCatalog;
  listModels?: (ask: { sessionId?: string; scope?: Record<string, string> }, ctx: Context) => Promise<HostModelInfo[]>;
};

const parse = <T>(raw: string): T => JSON.parse(raw) as T;

async function materializeDoc(
  sql: Sql,
  sessionId: string,
  kind: string,
  scopeKind: "session" | "conversation" | "task",
  ownerId: number,
  key?: string,
): Promise<JsonObject | undefined> {
  const family = key === undefined ? 0 : 1;
  const keyValue = key ?? "";
  const [doc] = await sql<{ id: string }[]>`
    SELECT id FROM rph_documents
    WHERE session_id = ${sessionId}
      AND kind = ${kind}
      AND scope_kind = ${scopeKind}
      AND owner_id = ${ownerId}
      AND family = ${family}
      AND key_value = ${keyValue}
      AND retired_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `;
  if (!doc) return undefined;
  return materializeDocById(sql, sessionId, Number(doc.id));
}

async function materializeDocById(sql: Sql, sessionId: string, docId: number): Promise<JsonObject | undefined> {
  const [base] = await sql<{ seq: string; version: number; content: string }[]>`
    SELECT seq, version, content FROM rph_document_revisions
    WHERE session_id = ${sessionId} AND document_id = ${docId} AND kind = 'base'
    ORDER BY seq DESC LIMIT 1
  `;
  if (!base) return undefined;
  let value = parse<JsonObject>(base.content);
  const tail = await sql<{ content: string }[]>`
    SELECT content FROM rph_document_revisions
    WHERE session_id = ${sessionId} AND document_id = ${docId} AND seq > ${Number(base.seq)}
    ORDER BY seq ASC
  `;
  for (const rev of tail) {
    value = apply(value as unknown as ChordJsonValue, parse(rev.content)) as unknown as JsonObject;
  }
  return value;
}

export async function loadConversationChain(
  sql: Sql,
  sessionId: string,
  conversationId: number,
): Promise<{ root: ConversationRecord; segments: Array<{ conversationId: number; upper?: number }> } | undefined> {
  const [firstRow] = await sql<{ record: string }[]>`
    SELECT record FROM rph_conversations WHERE session_id = ${sessionId} AND id = ${conversationId}
  `;
  if (!firstRow) return undefined;
  const root = parse<ConversationRecord>(firstRow.record);
  const segments: Array<{ conversationId: number; upper?: number }> = [];
  let conv: ConversationRecord | undefined = root;
  let upper: number | undefined;
  while (conv) {
    segments.push({ conversationId: conv.id, upper });
    if (!conv.parent) break;
    upper = upper === undefined ? conv.parent.at : Math.min(upper, conv.parent.at);
    const parentRows: Array<{ record: string }> = await sql<{ record: string }[]>`
      SELECT record FROM rph_conversations WHERE session_id = ${sessionId} AND id = ${conv.parent.conversationId}
    `;
    const parentRow = parentRows[0];
    conv = parentRow ? parse<ConversationRecord>(parentRow.record) : undefined;
  }
  return { root, segments };
}

async function queryEntriesDescending(
  sql: Sql,
  sessionId: string,
  segments: Array<{ conversationId: number; upper?: number }>,
  opts: { limit: number; minEntryId?: number; maxEntryId?: number },
): Promise<{ items: EntryRecord[]; hasMore: boolean }> {
  const values: EntryRecord[] = [];
  for (const seg of segments) {
    let upper = seg.upper;
    if (opts.maxEntryId !== undefined) {
      upper = upper === undefined ? opts.maxEntryId : Math.min(upper, opts.maxEntryId);
    }
    if (opts.minEntryId !== undefined && upper !== undefined && upper < opts.minEntryId) continue;
    const clauses = ["session_id = $1", "conversation_id = $2"];
    const params: (string | number)[] = [sessionId, seg.conversationId];
    if (opts.minEntryId !== undefined) {
      clauses.push(`id >= $${params.length + 1}`);
      params.push(opts.minEntryId);
    }
    if (upper !== undefined) {
      clauses.push(`id <= $${params.length + 1}`);
      params.push(upper);
    }
    params.push(opts.limit + 1 - values.length);
    const rows = await sql.unsafe<{ record: string }[]>(
      `SELECT record FROM rph_entries WHERE ${clauses.join(" AND ")} ORDER BY id DESC LIMIT $${params.length}`,
      params,
    );
    values.push(...rows.map(r => parse<EntryRecord>(r.record)));
    if (values.length > opts.limit) break;
  }
  const hasMore = values.length > opts.limit;
  return { items: values.slice(0, opts.limit), hasMore };
}

export async function queryFullWindowEntries(
  sql: Sql,
  sessionId: string,
  segments: Array<{ conversationId: number; upper?: number }>,
): Promise<EntryRecord[]> {
  // Locate the newest head marker across the ancestry chain.
  let headLowerBound = 1;
  for (const seg of segments) {
    const rows = seg.upper === undefined
      ? await sql<{ head: string }[]>`
          SELECT head FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND head IS NOT NULL
          ORDER BY id DESC LIMIT 1
        `
      : await sql<{ head: string }[]>`
          SELECT head FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND head IS NOT NULL AND id <= ${seg.upper}
          ORDER BY id DESC LIMIT 1
        `;
    if (rows[0]) {
      headLowerBound = Number(rows[0].head);
      break;
    }
  }
  const collected: EntryRecord[] = [];
  for (const seg of [...segments].reverse()) {
    if (seg.upper !== undefined && seg.upper < headLowerBound) continue;
    const rows = seg.upper === undefined
      ? await sql<{ record: string }[]>`
          SELECT record FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND id >= ${headLowerBound}
          ORDER BY id ASC
        `
      : await sql<{ record: string }[]>`
          SELECT record FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND id >= ${headLowerBound} AND id <= ${seg.upper}
          ORDER BY id ASC
        `;
    for (const r of rows) collected.push(parse<EntryRecord>(r.record));
  }
  return collected;
}

async function resolveConversationId(sql: Sql, sessionId: string, explicit?: number, catalogConvId?: number): Promise<number> {
  if (explicit !== undefined) return explicit;
  if (catalogConvId !== undefined) return catalogConvId;
  const bindings = await materializeDoc(sql, sessionId, "rph.session.bindings", "session", 0);
  const bySession = bindings?.bySession as Record<string, unknown> | undefined;
  const bound = bySession?.[sessionId];
  if (typeof bound === "number") return bound;
  const [first] = await sql<{ id: string }[]>`
    SELECT id FROM rph_conversations WHERE session_id = ${sessionId} ORDER BY id ASC LIMIT 1
  `;
  return first ? Number(first.id) : ROOT_CONVERSATION_ID;
}

async function readTaskGraph(sql: Sql, sessionId: string): Promise<TaskGraph> {
  const rows = await sql<{ record: string }[]>`
    SELECT record FROM rph_tasks
    WHERE session_id = ${sessionId} AND status <> 'terminal'
    ORDER BY id ASC
  `;
  const tasks: Record<string, TaskGraph["tasks"][string]> = {};
  for (const r of rows) {
    const t = parse<TaskRecord<unknown, unknown, unknown>>(r.record);
    tasks[String(t.id)] = {
      id: t.id,
      conversationId: t.conversationId,
      kind: t.kind,
      state: t.state,
      background: t.background,
      abortRequested: t.abortRequested,
      ...(t.owner !== undefined ? { owner: t.owner } : {}),
      conversations: [],
    } as unknown as TaskGraph["tasks"][string];
  }
  return { tasks } as TaskGraph;
}

function cleanActorName(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (!trimmed || trimmed.toLowerCase() === "lead") return undefined;
  return trimmed;
}

function buildProvenanceMap(
  entries: readonly EntryRecord[],
  provenanceDoc: JsonObject | undefined,
  agentDoc: JsonObject | undefined,
  actorName: string | undefined,
  models: readonly HostModelInfo[],
): Record<string, EntryProvenance> {
  const out: Record<string, EntryProvenance> = {};
  const byKey = new Map<string, HostModelInfo>();
  for (const m of models) {
    byKey.set(`${m.provider}\0${m.modelId}`, m);
    if (m.targetProvider) byKey.set(`${m.targetProvider}\0${m.modelId}`, m);
  }
  const storedByEntry = (provenanceDoc?.byEntryId ?? {}) as Record<string, EntryProvenance | undefined>;
  const agentModel = agentDoc?.model as { provider?: string; modelId?: string } | undefined;

  for (const entry of entries) {
    const msg = entry.model?.[0];
    if (!msg || msg.role !== "assistant") continue;
    const stored = storedByEntry[String(entry.id)];
    const data = entry.data as Record<string, unknown> | undefined;
    const provData = (data?.provenance && typeof data.provenance === "object" ? data.provenance : data) as Record<string, unknown> | undefined;
    const msgAny = msg as unknown as {
      provider?: string;
      model?: string;
      responseModel?: string;
      thinkingLevel?: string;
      providerThinkingLevel?: string;
    };

    const provider = stored?.provider
      ?? (typeof provData?.provider === "string" ? provData.provider : undefined)
      ?? (typeof msgAny.provider === "string" ? msgAny.provider : undefined)
      ?? agentModel?.provider;
    const model = stored?.model
      ?? (typeof provData?.model === "string" ? provData.model : undefined)
      ?? (typeof msgAny.responseModel === "string" ? msgAny.responseModel : undefined)
      ?? (typeof msgAny.model === "string" ? msgAny.model : undefined)
      ?? agentModel?.modelId;
    const lookup = provider && model ? byKey.get(`${provider}\0${model}`) : undefined;
    const connectionName = stored?.connectionName
      ?? (typeof provData?.connectionName === "string" ? provData.connectionName : undefined)
      ?? lookup?.connectionName
      ?? lookup?.name
      ?? (provider && provider !== "seat" ? provider : undefined);
    // True per-call historical effort ONLY: never fabricate from mutable pi.agent.thinkingLevel.
    const effort = stored?.effort
      ?? (typeof provData?.effort === "string" ? provData.effort : undefined)
      ?? (typeof provData?.thinkingLevel === "string" ? provData.thinkingLevel : undefined)
      ?? (typeof msgAny.thinkingLevel === "string" ? msgAny.thinkingLevel : undefined)
      ?? (typeof msgAny.providerThinkingLevel === "string" ? msgAny.providerThinkingLevel : undefined);
    const resolvedActor = cleanActorName(stored?.actorName)
      ?? cleanActorName(provData?.actorName)
      ?? cleanActorName(actorName);
    out[String(entry.id)] = {
      ...(resolvedActor ? { actorName: resolvedActor } : {}),
      ...(provider ? { provider } : {}),
      ...(connectionName ? { connectionName } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(typeof (stored?.timestamp ?? msg.timestamp) === "number" ? { timestamp: stored?.timestamp ?? msg.timestamp } : {}),
      ...(typeof (stored?.durationMs ?? provData?.durationMs) === "number"
        ? { durationMs: Number(stored?.durationMs ?? provData?.durationMs) }
        : {}),
    };
  }
  return out;
}

export function createReadPlane(options: ReadPlaneOptions) {
  const { sql, catalog } = options;

  async function resolveModels(sessionId: string, scope: Record<string, string> | undefined, ctx: Context): Promise<HostModelInfo[]> {
    if (!options.listModels) return [];
    try {
      return await options.listModels({ sessionId, scope }, ctx);
    } catch {
      return [];
    }
  }

  function findCapacity(
    agentDoc: JsonObject | undefined,
    models: readonly HostModelInfo[],
  ): { capacity?: number; connectionName?: string } {
    const ref = agentDoc?.model as { provider?: string; modelId?: string } | undefined;
    if (!ref?.provider || !ref?.modelId) return {};
    const found = models.find(
      m => (m.provider === ref.provider || m.targetProvider === ref.provider) && m.modelId === ref.modelId,
    );
    return {
      ...(found?.contextWindow ? { capacity: found.contextWindow } : {}),
      ...(found?.connectionName || found?.name ? { connectionName: found.connectionName ?? found.name } : {}),
    };
  }

  async function readActors(id: string): Promise<ActorSummary[]> {
    const doc = await materializeDoc(sql, id, "rph.actors", "session", 0);
    const byId = doc?.byId as Record<string, ActorSummary> | undefined;
    if (!byId) return [];
    return Object.values(byId);
  }

  async function readRooms(args: {
    id: string;
    actorId?: string;
    roomId?: string;
    before?: number;
    limit?: number;
  }): Promise<RoomReadResult> {
    const doc = await materializeDoc(sql, args.id, "rph.rooms", "session", 0);
    const byId = doc?.byId as Record<string, RoomSummary> | undefined;
    const all = byId ? Object.values(byId) : [];
    const rooms = args.actorId ? all.filter(r => visibleRoom(r, args.actorId!)) : all;
    if (!args.roomId) return { rooms };
    const target = rooms.find(r => r.id === args.roomId);
    if (!target) return { rooms, messages: [] };
    const end = Math.min(target.messageCount + 1, args.before ?? Infinity);
    const start = Math.max(1, end - (args.limit ?? 50));
    const messages: RoomMessage[] = [];
    for (let idx = start; idx < end; idx++) {
      const msg = await materializeDoc(sql, args.id, "rph.room.message", "session", 0, `room:${target.id}:${idx}`);
      if (msg) messages.push(msg as unknown as RoomMessage);
    }
    return { rooms, messages };
  }

  async function readContextInventory(
    args: { id: string; conversationId?: number },
    ctx: Context,
  ): Promise<ContextInventory | null> {
    const session = await catalog.getSession(args.id);
    if (!session) return null;
    const convId = await resolveConversationId(sql, args.id, args.conversationId, session.conversationId);
    const chain = await loadConversationChain(sql, args.id, convId);
    const [agentDoc, models] = await Promise.all([
      materializeDoc(sql, args.id, "pi.agent", "conversation", convId),
      resolveModels(args.id, session.scope, ctx),
    ]);
    const { capacity } = findCapacity(agentDoc, models);
    if (!chain) return { items: [], tokens: 0, ...(capacity !== undefined ? { capacity } : {}) };
    const fullEntries = await queryFullWindowEntries(sql, args.id, chain.segments);
    return buildContextInventory(fullEntries, { capacity, completeWindow: true });
  }

  async function readConversation(
    args: {
      id: string;
      conversationId?: number;
      limit?: number;
      minEntryId?: number;
      maxEntryId?: number;
      order?: "ascending" | "descending";
    },
    ctx: Context,
  ): Promise<ReadConversationResult | null> {
    const session = await catalog.getSession(args.id);
    if (!session) return null;
    const convId = await resolveConversationId(sql, args.id, args.conversationId, session.conversationId);
    const chain = await loadConversationChain(sql, args.id, convId);
    const limit = args.limit ?? 50;

    const [agentDoc, liveDoc, inboxDoc, usageDoc, actorStateDoc, provenanceDoc, actors, roomsRes, approvalsDoc, questionsDoc, taskGraph, models] =
      await Promise.all([
        materializeDoc(sql, args.id, "pi.agent", "conversation", convId),
        materializeDoc(sql, args.id, "pi.live", "conversation", convId),
        materializeDoc(sql, args.id, "pi.inbox", "conversation", convId),
        materializeDoc(sql, args.id, "pi.usage", "conversation", convId),
        materializeDoc(sql, args.id, "rph.actor.state", "conversation", convId),
        materializeDoc(sql, args.id, "rph.provenance", "conversation", convId),
        readActors(args.id),
        readRooms({ id: args.id }),
        materializeDoc(sql, args.id, "rph.pending-approvals", "session", 0),
        materializeDoc(sql, args.id, "rph.pending-questions", "session", 0),
        readTaskGraph(sql, args.id),
        resolveModels(args.id, session.scope, ctx),
      ]);

    const { capacity } = findCapacity(agentDoc, models);
    let entries: EntryRecord[] = [];
    let hasEarlier = false;
    let inventory: ContextInventory = { items: [], tokens: 0, ...(capacity !== undefined ? { capacity } : {}) };

    if (chain) {
      const [page, fullWindow] = await Promise.all([
        queryEntriesDescending(sql, args.id, chain.segments, {
          limit,
          minEntryId: args.minEntryId,
          maxEntryId: args.maxEntryId,
        }),
        queryFullWindowEntries(sql, args.id, chain.segments),
      ]);
      entries = args.order === "descending" ? page.items : [...page.items].reverse();
      hasEarlier = page.hasMore;
      inventory = buildContextInventory(fullWindow, { capacity, completeWindow: true });
    }

    const docs: Record<string, JsonObject> = {};
    if (agentDoc) docs["pi.agent"] = agentDoc;
    if (liveDoc) docs["pi.live"] = liveDoc;
    if (inboxDoc) docs["pi.inbox"] = inboxDoc;
    if (usageDoc) docs["pi.usage"] = usageDoc;
    if (provenanceDoc) docs["rph.provenance"] = provenanceDoc;

    const conversation: ConversationRecord = chain?.root ?? { id: convId as ConversationRecord["id"] };
    const before = hasEarlier && entries.length > 0 ? entries[0]!.id : undefined;
    const view: ConversationView = {
      conversation,
      entries,
      docs,
      ...(before !== undefined ? { before } : {}),
    } as unknown as ConversationView;

    const live = (liveDoc ?? {}) as LiveState;
    const activeRun = Boolean(live.run || live.compactions?.length || Object.keys(taskGraph.tasks).length > 0);
    const pendingApprovals = Object.values((approvalsDoc?.byTask ?? {}) as Record<string, PendingApproval>);
    const pendingQuestions = Object.values((questionsDoc?.byTask ?? {}) as Record<string, PendingQuestion>);
    const actorName = cleanActorName(actorStateDoc?.name)
      ?? cleanActorName(actors.find(a => a.conversationId === convId)?.name);

    const provenance = buildProvenanceMap(entries, provenanceDoc, agentDoc, actorName, models);

    return {
      session,
      conversationId: convId,
      view,
      entries,
      hasEarlier,
      taskGraph,
      actors,
      rooms: roomsRes.rooms,
      pendingApprovals,
      pendingQuestions,
      contextInventory: inventory,
      activeRun,
      provenance,
    };
  }

  async function readStandingSummary(
    args: { id: string; conversationId?: number },
    ctx: Context,
  ): Promise<StandingSummaryRead | null> {
    const read = await readConversation({ ...args, limit: 10 }, ctx);
    if (!read) return null;
    const actorState = await materializeDoc(sql, args.id, "rph.actor.state", "conversation", read.conversationId);
    const agentDoc = read.view.docs["pi.agent"] as JsonObject | undefined;
    const usage = read.view.docs["pi.usage"] as UsageState | undefined;
    const modelRef = agentDoc?.model as { provider?: string; modelId?: string } | undefined;
    const models = await resolveModels(args.id, read.session.scope, ctx);
    const { connectionName } = findCapacity(agentDoc, models);
    const matchedActor = read.actors.find(a => a.conversationId === read.conversationId);
    return {
      session: read.session,
      conversationId: read.conversationId,
      actor: {
        id: (typeof actorState?.id === "string" && actorState.id) || matchedActor?.id || "lead",
        name: (typeof actorState?.name === "string" && actorState.name) || matchedActor?.name || read.session.title || "lead",
        standing: Boolean(actorState?.standing ?? matchedActor?.standing ?? read.session.kind === "standing"),
        stretch: typeof actorState?.stretch === "number" ? actorState.stretch : 0,
      },
      ...(modelRef?.provider && modelRef?.modelId
        ? { model: { provider: modelRef.provider, modelId: modelRef.modelId, ...(connectionName ? { connectionName } : {}) } }
        : {}),
      ...(typeof agentDoc?.thinkingLevel === "string" ? { effort: agentDoc.thinkingLevel } : {}),
      activeRun: read.activeRun,
      contextInventory: read.contextInventory,
      ...(usage ? { usage } : {}),
      latestEntries: read.entries,
    };
  }

  async function listCompactions(
    args: { id: string; conversationId?: number; limit?: number },
  ): Promise<CompactionSummaryItem[]> {
    const session = await catalog.getSession(args.id);
    if (!session) return [];
    const convId = await resolveConversationId(sql, args.id, args.conversationId, session.conversationId);
    const limit = args.limit ?? 50;
    const rows = await sql<{ record: string }[]>`
      SELECT record FROM rph_entries
      WHERE session_id = ${args.id}
        AND conversation_id = ${convId}
        AND head IS NOT NULL
      ORDER BY id DESC
      LIMIT ${limit}
    `;
    const items: CompactionSummaryItem[] = [];
    for (const row of rows) {
      const entry = parse<EntryRecord>(row.record);
      if (entry.kind !== "pi.compaction" && entry.kind !== "pi.reset") continue;
      const firstMsg = entry.model?.[0];
      const at = typeof firstMsg?.timestamp === "number" ? firstMsg.timestamp : 0;
      const summary = previewFromEntry(entry, 2000);
      const tokensVal = typeof (entry.data as Record<string, unknown> | undefined)?.tokensBefore === "number"
        ? Number((entry.data as Record<string, unknown>).tokensBefore)
        : undefined;
      items.push({
        entryId: entry.id,
        conversationId: entry.conversationId,
        ...(entry.head !== undefined ? { head: entry.head } : {}),
        at,
        summary,
        ...(tokensVal !== undefined ? { tokens: tokensVal } : {}),
        kind: entry.kind,
      });
    }
    return items;
  }

  async function readUsageWindow(
    args: { id: string; conversationId?: number },
    ctx: Context,
  ): Promise<UsageWindowRead | null> {
    const session = await catalog.getSession(args.id);
    if (!session) return null;
    const convId = await resolveConversationId(sql, args.id, args.conversationId, session.conversationId);
    const [usageDoc, inventory] = await Promise.all([
      materializeDoc(sql, args.id, "pi.usage", "conversation", convId),
      readContextInventory({ id: args.id, conversationId: convId }, ctx),
    ]);
    return {
      sessionId: args.id,
      conversationId: convId,
      ...(usageDoc ? { usage: usageDoc as unknown as UsageState } : {}),
      contextInventory: inventory ?? { items: [], tokens: 0 },
    };
  }

  return {
    readConversation,
    readContextInventory,
    readActors,
    readRooms,
    readStandingSummary,
    listCompactions,
    readUsageWindow,
  };
}

export type ReadPlane = ReturnType<typeof createReadPlane>;
