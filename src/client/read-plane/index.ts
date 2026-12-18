// PLAN 2.1.1.10 (W1/W4). Read-Plane client adapter wrapping CatalogContract.readConversation
// into a lazy RphSessionClient facade that spawns 0 SessionWorkers on passive reads and
// upgrades transparently to an Execution-Plane SessionClient on the first write/mutation.
import type { EntryRecord } from "@earendil-works/pi-durable";
import type {
  EntryProvenance,
  ReadConversationResult,
  RphCatalogClient,
  RphSessionClient,
  SessionSnapshot,
} from "rp-harness/contracts";
import { createTranscriptHandle } from "../transcript/index.ts";

export type ReadPlaneSessionClient = RphSessionClient & {
  readonly isReadOnly: boolean;
  readonly provenance: Record<string, EntryProvenance>;
  refreshRead(): Promise<ReadConversationResult | null>;
  ensureLive(): Promise<RphSessionClient>;
};

export function createReadPlaneSessionClient(
  catalog: RphCatalogClient,
  initial: ReadConversationResult,
  openTarget?: () => Promise<RphSessionClient>,
): ReadPlaneSessionClient {
  let latest = initial;
  const provenanceMap: Record<string, EntryProvenance> = { ...(initial.provenance ?? {}) };
  let liveClient: RphSessionClient | undefined;
  let upgrading: Promise<RphSessionClient> | undefined;
  let liveDetach: (() => void) | undefined;
  let liveTranscriptDetach: (() => void) | undefined;
  let closed = false;
  const listeners = new Set<() => void>();
  const transcriptListeners = new Set<() => void>();

  const emit = () => {
    for (const fn of listeners) fn();
  };
  const emitTranscript = () => {
    for (const fn of transcriptListeners) fn();
  };

  const catalogStatus = (): SessionSnapshot["status"] =>
    (catalog.getSnapshot() as { status?: SessionSnapshot["status"] }).status ?? "live";

  const toSnapshot = (r: ReadConversationResult): SessionSnapshot => ({
    id: r.session.id,
    pid: 0,
    view: r.view,
    taskGraph: r.taskGraph,
    actors: r.actors,
    rooms: r.rooms,
    pendingApprovals: r.pendingApprovals,
    pendingQuestions: r.pendingQuestions,
    contextInventory: r.contextInventory,
    status: catalogStatus(),
  });

  let snapshot = toSnapshot(initial);
  const catalogUnsub = catalog.subscribe(() => {
    if (!liveClient && !closed) {
      const nextStatus = catalogStatus();
      if (snapshot.status !== nextStatus) {
        snapshot = { ...snapshot, status: nextStatus };
        emit();
      }
    }
  });
  const readTranscript = createTranscriptHandle(
    async (query, limit) => {
      const page = await catalog.readConversation({
        id: initial.session.id,
        conversationId: latest.conversationId,
        limit,
        minEntryId: query.minEntryId,
        maxEntryId: query.maxEntryId,
        order: query.order ?? "descending",
      });
      if (page?.provenance) Object.assign(provenanceMap, page.provenance);
      const items: EntryRecord[] = page?.entries ?? [];
      return {
        items,
        ...(page?.hasEarlier && items.length ? { next: { after: items.at(-1)!.id, order: query.order ?? "descending" } } : {}),
      };
    },
    initial.view,
  );
  const readTranscriptUnsub = readTranscript.subscribe(emitTranscript);

  async function ensureLive(): Promise<RphSessionClient> {
    if (closed) throw new Error("client_closed");
    if (liveClient) return liveClient;
    if (!upgrading) {
      const opener = openTarget ?? (() => catalog.openSession(initial.session.id));
      upgrading = opener().then(client => {
        if (closed) {
          void client.close();
          throw new Error("client_closed");
        }
        liveClient = client;
        snapshot = client.getSnapshot();
        liveDetach = client.subscribe(() => {
          snapshot = client.getSnapshot();
          emit();
        });
        liveTranscriptDetach = client.transcript.subscribe(emitTranscript);
        emit();
        emitTranscript();
        return client;
      }).finally(() => {
        upgrading = undefined;
      });
    }
    return upgrading;
  }

  async function refreshRead(): Promise<ReadConversationResult | null> {
    if (closed) return null;
    const next = await catalog.readConversation({
      id: initial.session.id,
      conversationId: latest.conversationId,
      limit: 50,
    });
    if (next && !liveClient && !closed) {
      latest = next;
      if (next.provenance) Object.assign(provenanceMap, next.provenance);
      snapshot = toSnapshot(next);
      readTranscript.merge(next.view);
      emit();
    }
    return next;
  }

  const transcript = {
    getSnapshot: () => (liveClient ? liveClient.transcript.getSnapshot() : readTranscript.getSnapshot()),
    subscribe(listener: () => void) {
      transcriptListeners.add(listener);
      return () => { transcriptListeners.delete(listener); };
    },
    loadEarlier: () => (liveClient ? liveClient.transcript.loadEarlier() : readTranscript.loadEarlier()),
    fillGap: (gap: Parameters<RphSessionClient["transcript"]["fillGap"]>[0]) =>
      (liveClient ? liveClient.transcript.fillGap(gap) : readTranscript.fillGap(gap)),
  };

  return {
    get isReadOnly() { return !liveClient; },
    get provenance() { return provenanceMap; },
    refreshRead,
    ensureLive,
    transcript,
    getSnapshot: () => (liveClient ? liveClient.getSnapshot() : snapshot),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async openChild(conversationId) {
      if (liveClient) return liveClient.openChild(conversationId);
      const childRead = await catalog.readConversation({ id: initial.session.id, conversationId, limit: 50 });
      if (!childRead) {
        const live = await ensureLive();
        return live.openChild(conversationId);
      }
      const childClient = createReadPlaneSessionClient(catalog, childRead, async () => {
        const live = await ensureLive();
        return live.openChild(conversationId);
      });
      if (childRead.activeRun) void childClient.ensureLive().catch(() => {});
      return childClient;
    },
    async listModels() {
      return catalog.listModels?.({ sessionId: initial.session.id, scope: initial.session.scope }) ?? [];
    },
    async close() {
      if (closed) return;
      closed = true;
      catalogUnsub();
      readTranscriptUnsub();
      liveDetach?.();
      liveTranscriptDetach?.();
      listeners.clear();
      transcriptListeners.clear();
      if (liveClient) await liveClient.close();
    },
    ping: async args => (await ensureLive()).ping(args),
    submit: async args => (await ensureLive()).submit(args),
    continueRun: async args => (await ensureLive()).continueRun(args),
    abort: async args => (await ensureLive()).abort(args),
    entries: async args => {
      if (liveClient) return liveClient.entries(args);
      const res = await catalog.readConversation({
        id: initial.session.id,
        conversationId: args.conversationId ?? latest.conversationId,
        limit: args.limit,
        minEntryId: args.minEntryId,
        maxEntryId: args.maxEntryId,
        order: args.order,
      });
      const items = res?.entries ?? [];
      return { items };
    },
    configure: async args => (await ensureLive()).configure(args),
    ensureActor: async args => (await ensureLive()).ensureActor(args),
    fork: async args => (await ensureLive()).fork(args),
    compact: async args => (await ensureLive()).compact(args),
    windowOp: async args => (await ensureLive()).windowOp(args),
    answerApproval: async args => (await ensureLive()).answerApproval(args),
    answerQuestion: async args => (await ensureLive()).answerQuestion(args),
    excise: async args => (await ensureLive()).excise(args),
    setWorkflow: async args => (await ensureLive()).setWorkflow(args),
    listArtifacts: async args => (await ensureLive()).listArtifacts(args),
    readArtifact: async args => (await ensureLive()).readArtifact(args),
    mutateArtifact: async args => (await ensureLive()).mutateArtifact(args),
    listRoomsForActor: async args => {
      if (liveClient) return liveClient.listRoomsForActor(args);
      return (await catalog.readRooms({ id: initial.session.id, actorId: args.actorId })).rooms;
    },
  };
}
