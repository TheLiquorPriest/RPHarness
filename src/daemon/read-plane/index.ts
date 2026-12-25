// CONTRACT §8.2. Read Pi Durable checkpoints directly, without spawning a worker.
// Reads conversations, full-window context inventories, actors, rooms, standing summaries,
// compactions, usage windows, and AI provenance directly from the daemon's PostgreSQL pool.
import { apply } from "@earendil-works/chord/delta";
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
  CurateWindowDirectInput,
  CurateWindowDirectResult,
  EntryProvenance,
  HostModelInfo,
  PendingApproval,
  PendingQuestion,
  ReadConversationResult,
  ReadDocumentSliceInput,
  ReadDocumentSliceResult,
  RoomMessage,
  RoomReadResult,
  RoomSummary,
  StandingSummaryRead,
  UsageWindowRead,
} from "rp-harness/contracts";
import type { ISql, Sql } from "postgres";
import { buildContextInventory, previewFromEntry } from "../../context/window/zoom.ts";
import { multiplexReads } from "./multiplex.ts";
import { seatId } from "../../multiplex/adapter/index.ts";
import { seatTurnKind } from "../../multiplex/adapter/turns.ts";
import { asMessage, asRoom, type ViewQuery } from "../../multiplex/adapter/views.ts";
import { visibleRoom } from "../../core/rooms/engine.ts";
import { canonicalModel, canonicalProvider, matchModel, normalizeModelProviders } from "../../models/provider.ts";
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
  const current = await materializeDocById(sql, sessionId, doc.id);
  if (current && kind === "pi.agent") normalizeModelProviders(current.value);
  return current?.value;
}

// Fetch base and deltas in one MVCC snapshot, even when a writer checkpoints.
export async function materializeDocById(sql: ISql, sessionId: string, docId: string) {
  const [base, ...tail] = await sql<{ version: number; content: string }[]>`
    SELECT version, content FROM rph_document_revisions
    WHERE session_id = ${sessionId} AND document_id = ${docId} AND seq >= (
      SELECT seq FROM rph_document_revisions
      WHERE session_id = ${sessionId} AND document_id = ${docId} AND kind = 'base'
      ORDER BY seq DESC LIMIT 1
    ) ORDER BY seq
  `;
  if (!base) return undefined;
  let value = parse<JsonObject>(base.content);
  for (const rev of tail) {
    if (rev.version !== base.version) throw new Error("invalid_document_delta");
    value = apply(value, parse(rev.content));
  }
  return { value, version: base.version };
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

async function queryEntryPage(
  sql: Sql,
  sessionId: string,
  segments: Array<{ conversationId: number; upper?: number }>,
  opts: { limit: number; minEntryId?: number; maxEntryId?: number; order?: "ascending" | "descending" },
) {
  const ascending = opts.order === "ascending";
  const values: EntryRecord[] = [];
  for (const seg of ascending ? [...segments].reverse() : segments) {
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
    const rows = await sql.unsafe<{ id: string; record: string }[]>(
      `SELECT id, record FROM rph_entries WHERE ${clauses.join(" AND ")} ORDER BY id ${ascending ? "ASC" : "DESC"} LIMIT $${params.length}`,
      params,
    );
    for (const row of rows) {
      if (values.length === opts.limit) {
        return { items: values, hasMore: true, before: ascending ? undefined : Number(row.id) };
      }
      values.push(parse<EntryRecord>(row.record));
    }
  }
  return { items: values, hasMore: false };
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
    if (t.kind === seatTurnKind) continue;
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
  const byKey = new Map<string, HostModelInfo | undefined>();
  for (const m of models) {
    if (!m.targetProvider) continue;
    const key = `${canonicalProvider(m.targetProvider)}\0${m.modelId}`;
    byKey.set(key, byKey.has(key) ? undefined : m);
  }
  for (const m of models) {
    byKey.set(`${canonicalProvider(m.provider)}\0${m.modelId}`, m);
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

    const rawProvider = stored?.provider
      ?? (typeof provData?.provider === "string" ? provData.provider : undefined)
      ?? (typeof msgAny.provider === "string" ? msgAny.provider : undefined)
      ?? agentModel?.provider;
    const provider = rawProvider && canonicalProvider(rawProvider);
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
  const multiplex = multiplexReads(sql);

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
    const found = matchModel(models, ref.provider, ref.modelId);
    return {
      ...(found?.contextWindow ? { capacity: found.contextWindow } : {}),
      ...(found?.connectionName || found?.name ? { connectionName: found.connectionName ?? found.name } : {}),
    };
  }

  async function readActors(id: string): Promise<ActorSummary[]> {
    // Actors, ActorState and Pi's AgentDoc checkpoint every change. Read the
    // three latest bases in one snapshot, scoped to listed conversations only.
    // Keep the roster's insertion order and leave agent instructions in SQL.
    const latest = (kind: "rph.actors" | "rph.actor.state" | "pi.agent") => sql`
      SELECT (SELECT r.content::json FROM rph_document_revisions r
        WHERE r.session_id = d.session_id AND r.document_id = d.id AND r.kind = 'base'
        ORDER BY r.seq DESC LIMIT 1) AS doc
      FROM rph_documents d
      WHERE d.session_id = ${id} AND d.kind = ${kind} AND d.family = 0 AND d.key_value = ''
        AND d.retired_at IS NULL AND ${kind === "rph.actors"
          ? sql`d.scope_kind = 'session' AND d.owner_id = 0`
          : sql`d.scope_kind = 'conversation' AND d.owner_id = (a.summary ->> 'conversationId')::bigint`}
      ORDER BY d.created_at DESC LIMIT 1
    `;
    const rows = await sql<{
      summary: ActorSummary; state: Partial<ActorSummary> | null;
      model: ActorSummary["model"] | null; effort: ActorSummary["thinkingLevel"] | null; turns: number | null;
    }[]>`
      SELECT a.summary, s.doc AS state, p.doc -> 'model' AS model, p.doc ->> 'thinkingLevel' AS effort,
        p.doc -> 'maxTurns' AS turns
      FROM (${latest("rph.actors")}) roster
      CROSS JOIN LATERAL json_each(roster.doc -> 'byId') WITH ORDINALITY a(key, summary, ordinal)
      LEFT JOIN LATERAL (${latest("rph.actor.state")}) s ON true
      LEFT JOIN LATERAL (${latest("pi.agent")}) p ON true
      ORDER BY a.ordinal
    `;
    return rows.map(({ summary, state, model, effort, turns }) => {
      const role = summary.role ?? state?.role;
      const effectiveModel = summary.model ?? state?.model ?? model;
      const thinkingLevel = summary.thinkingLevel ?? state?.thinkingLevel ?? effort;
      const sampling = summary.sampling ?? state?.sampling;
      const limits = summary.limits ?? state?.limits ?? (turns ? { maxTurns: turns } : undefined);
      return { id: summary.id, name: summary.name, conversationId: summary.conversationId,
        standing: summary.standing ?? state?.standing ?? false,
        ...(role && { role }), ...(effectiveModel && { model: canonicalModel(effectiveModel) }),
        ...(thinkingLevel && { thinkingLevel }), ...(sampling && { sampling }), ...(limits && { limits }) };
    });
  }

  async function readRooms(args: {
    id: string;
    actorId?: string;
    roomId?: string;
    before?: number;
    limit?: number;
  }, projection?: ReturnType<typeof multiplex>): Promise<RoomReadResult> {
    const viewerSeatId = seatId(args.actorId ?? "lead");
    const [doc, projected] = await Promise.all([
      materializeDoc(sql, args.id, "rph.rooms", "session", 0),
      projection ?? multiplex({ id: args.id, viewerSeatId, ...(args.roomId && { channelId: args.roomId }),
        ...(args.before !== undefined && { beforeSeq: args.before }), limit: args.roomId ? args.limit ?? 50 : 0 }),
    ]);
    const byId = doc?.byId as Record<string, RoomSummary> | undefined;
    if (projected) {
      const rooms = projected.view.visibleChannels.map(c => {
        const saved = byId?.["room:" + c.id];
        return { ...asRoom(c, saved), ...(!args.roomId && saved && { messageCount: saved.messageCount }) };
      });
      return { rooms, ...(args.roomId && { messages: projected.view.messages.map(asMessage) }) };
    }
    const rooms = Object.values(byId ?? {}).filter(r => !r.archetype && visibleRoom(r, viewerSeatId));
    if (!args.roomId) return { rooms };
    const target = rooms.find(r => r.id === args.roomId);
    if (!target) return { rooms, messages: [] };
    const end = Math.min(target.messageCount + 1, args.before ?? Infinity);
    const start = Math.max(1, end - (args.limit ?? 50));
    const messages = await Promise.all(Array.from({ length: end - start }, (_, i) =>
      materializeDoc(sql, args.id, "rph.room.message", "session", 0, "room:" + target.id + ":" + (start + i))));
    return { rooms, messages: messages.filter(Boolean) as RoomMessage[] };
  }

  // Pi entries are immutable. Cache only the compact projection at an indexed
  // conversation tip, never the raw messages or mutable model capacity.
  const inventories = new Map<string, ContextInventory>();
  let cachedItems = 0;
  async function inventoryFor(id: string, chain: NonNullable<Awaited<ReturnType<typeof loadConversationChain>>>,
    capacity?: number, complete?: EntryRecord[]): Promise<ContextInventory> {
    const [tip] = await sql`SELECT id, xmin FROM rph_entries
      WHERE session_id = ${id} AND conversation_id = ${chain.root.id} ORDER BY id DESC LIMIT 1`;
    const key = JSON.stringify([id, chain.segments, tip?.id, tip?.xmin]);
    let projection = inventories.get(key);
    if (!projection) {
      const entries = complete && complete.at(-1)?.id === Number(tip?.id)
        ? complete : await queryFullWindowEntries(sql, id, chain.segments);
      projection = buildContextInventory(entries, { completeWindow: true });
      if (tip && projection.items.length <= 4096 && !inventories.has(key)) {
        inventories.set(key, projection);
        cachedItems += projection.items.length;
        while (cachedItems > 4096 || inventories.size > 32) {
          const first = inventories.keys().next().value!;
          cachedItems -= inventories.get(first)!.items.length;
          inventories.delete(first);
        }
      }
    }
    return { ...projection, ...(capacity === undefined ? {} : { capacity }) };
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
    return inventoryFor(args.id, chain, capacity);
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

    const head = multiplex({ id: args.id, viewerSeatId: "lead", limit: 0 });
    const [agentDoc, liveDoc, inboxDoc, usageDoc, actorStateDoc, provenanceDoc, actors, roomsRes, coordination, approvalsDoc, questionsDoc, taskGraph, models] =
      await Promise.all([
        materializeDoc(sql, args.id, "pi.agent", "conversation", convId),
        materializeDoc(sql, args.id, "pi.live", "conversation", convId),
        materializeDoc(sql, args.id, "pi.inbox", "conversation", convId),
        materializeDoc(sql, args.id, "pi.usage", "conversation", convId),
        materializeDoc(sql, args.id, "rph.actor.state", "conversation", convId),
        materializeDoc(sql, args.id, "rph.provenance", "conversation", convId),
        readActors(args.id),
        readRooms({ id: args.id }, head),
        head,
        materializeDoc(sql, args.id, "rph.pending-approvals", "session", 0),
        materializeDoc(sql, args.id, "rph.pending-questions", "session", 0),
        readTaskGraph(sql, args.id),
        resolveModels(args.id, session.scope, ctx),
      ]);

    const { capacity } = findCapacity(agentDoc, models);
    let entries: EntryRecord[] = [];
    let hasEarlier = false;
    let before: number | undefined;
    let inventory: ContextInventory = { items: [], tokens: 0, ...(capacity !== undefined ? { capacity } : {}) };

    if (chain) {
      const page = await queryEntryPage(sql, args.id, chain.segments, { ...args, limit });
      entries = args.order ? page.items : page.items.reverse();
      hasEarlier = page.hasMore;
      before = page.before;
      const complete = !page.hasMore && !args.order && args.minEntryId === undefined && args.maxEntryId === undefined
        && !entries.some(e => e.head);
      inventory = await inventoryFor(args.id, chain, capacity, complete ? entries : undefined);
    }

    const docs: Record<string, JsonObject> = {};
    if (agentDoc) docs["pi.agent"] = agentDoc;
    if (liveDoc) docs["pi.live"] = liveDoc;
    if (inboxDoc) docs["pi.inbox"] = inboxDoc;
    if (usageDoc) docs["pi.usage"] = usageDoc;
    if (provenanceDoc) docs["rph.provenance"] = provenanceDoc;

    const conversation: ConversationRecord = chain?.root ?? { id: convId as ConversationRecord["id"] };
    const view: ConversationView = {
      conversation,
      entries,
      docs,
      ...(before !== undefined ? { before } : {}),
    } as unknown as ConversationView;

    const live = (liveDoc ?? {}) as LiveState;
    const activeRun = Boolean(live.run || live.compactions?.length || Object.keys(taskGraph.tasks).length > 0);
    const pendingApprovals = Object.values((approvalsDoc?.byTask ?? {}) as unknown as Record<string, PendingApproval>);
    const pendingQuestions = Object.values((questionsDoc?.byTask ?? {}) as unknown as Record<string, PendingQuestion>);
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
      ...(coordination && { multiplexSummary: structuredClone(coordination.summary) }),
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
    const session = await catalog.getSession(args.id);
    if (!session) return null;
    const conversationId = await resolveConversationId(sql, args.id, args.conversationId, session.conversationId);
    const [chain, actorState, agentDoc, usageDoc, live, actors, models, tasks] = await Promise.all([
      loadConversationChain(sql, args.id, conversationId),
      materializeDoc(sql, args.id, "rph.actor.state", "conversation", conversationId),
      materializeDoc(sql, args.id, "pi.agent", "conversation", conversationId),
      materializeDoc(sql, args.id, "pi.usage", "conversation", conversationId),
      materializeDoc(sql, args.id, "pi.live", "conversation", conversationId),
      readActors(args.id),
      resolveModels(args.id, session.scope, ctx),
      sql`SELECT 1 FROM rph_tasks WHERE session_id = ${args.id} AND conversation_id = ${conversationId}
        AND status <> 'terminal' LIMIT 1`,
    ]);
    const modelRef = agentDoc?.model as { provider?: string; modelId?: string } | undefined;
    const { capacity, connectionName } = findCapacity(agentDoc, models);
    const matchedActor = actors.find(a => a.conversationId === conversationId);
    const page = chain && await queryEntryPage(sql, args.id, chain.segments, { limit: 10 });
    const latestEntries = page?.items.reverse() ?? [];
    const contextInventory = chain
      ? await inventoryFor(args.id, chain, capacity, !page?.hasMore && !latestEntries.some(e => e.head) ? latestEntries : undefined)
      : { items: [], capacity, tokens: 0 };
    const usage = usageDoc as UsageState | undefined;
    return {
      session,
      conversationId,
      actor: {
        id: (typeof actorState?.id === "string" && actorState.id) || matchedActor?.id || "lead",
        name: (typeof actorState?.name === "string" && actorState.name) || matchedActor?.name || session.title || "lead",
        standing: Boolean(actorState?.standing ?? matchedActor?.standing ?? (session.kind === "actor" || session.kind === "standing")),
        stretch: typeof actorState?.stretch === "number" ? actorState.stretch : 0,
      },
      ...(modelRef?.provider && modelRef?.modelId
        ? { model: { provider: modelRef.provider, modelId: modelRef.modelId, ...(connectionName ? { connectionName } : {}) } }
        : {}),
      ...(typeof agentDoc?.thinkingLevel === "string" ? { effort: agentDoc.thinkingLevel } : {}),
      activeRun: Boolean(live?.run || (live as LiveState | undefined)?.compactions?.length || tasks.length),
      contextInventory,
      ...(usage ? { usage } : {}),
      latestEntries,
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
    async readMultiplexView(args: ViewQuery) {
      return structuredClone((await multiplex(args))?.view ?? null);
    },
    readStandingSummary,
    listCompactions,
    readUsageWindow,
    curateWindowDirect: async (_args: CurateWindowDirectInput, _ctx: Context): Promise<CurateWindowDirectResult> => {
      throw new Error("curate_window_direct_unwired");
    },
    readDocumentSlice: async (_args: ReadDocumentSliceInput, _ctx: Context): Promise<ReadDocumentSliceResult | null> => {
      throw new Error("read_document_slice_unwired");
    },
  };
}

export type ReadPlane = ReturnType<typeof createReadPlane>;
