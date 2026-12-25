// CONTRACT §8.2. Keep Pi Durable's transcript across the first Chord mutation.
// Passive catalog reads do not start a worker.
import type { EntryRecord } from "@earendil-works/pi-durable";
import type {
  EntryProvenance,
  ReadConversationResult,
  RphCatalogClient,
  RphSessionClient,
  SessionSnapshot,
  SessionTranscript,
} from "rp-harness/contracts";
import { createTranscriptHandle } from "../transcript/index.ts";

export type ReadPlaneSessionClient = RphSessionClient & {
  readonly isReadOnly: boolean;
  readonly provenance: Record<string, EntryProvenance>;
  refreshRead(): Promise<ReadConversationResult | null>;
  ensureLive(): Promise<RphSessionClient>;
};

type OpenTarget = (transcript: SessionTranscript) => Promise<RphSessionClient>;
export function createReadPlaneSessionClient(catalog: RphCatalogClient, sessionId: string): Promise<ReadPlaneSessionClient>;
export function createReadPlaneSessionClient(catalog: RphCatalogClient, initial: ReadConversationResult,
  openTarget?: OpenTarget): ReadPlaneSessionClient;
export function createReadPlaneSessionClient(catalog: RphCatalogClient, initial: ReadConversationResult | string,
  openTarget?: OpenTarget): ReadPlaneSessionClient | Promise<ReadPlaneSessionClient> {
  if (typeof initial === "string") return catalog.readConversation({ id: initial }).then(read => {
    if (!read) throw new Error("session_missing");
    return createReadPlaneSessionClient(catalog, read);
  });
  return fromRead(catalog, initial, openTarget);
}

function fromRead(catalog: RphCatalogClient, initial: ReadConversationResult, openTarget?: OpenTarget): ReadPlaneSessionClient {
  let latest = initial;
  const provenanceMap: Record<string, EntryProvenance> = { ...(initial.provenance ?? {}) };
  let liveClient: RphSessionClient | undefined;
  let upgrading: Promise<RphSessionClient> | undefined;
  let liveDetach: (() => void) | undefined;
  let closed = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const fn of listeners) fn();
  };

  const catalogStatus = (): SessionSnapshot["status"] =>
    (catalog.getSnapshot() as { status?: SessionSnapshot["status"] }).status ?? "live";

  const toSnapshot = (r: ReadConversationResult): SessionSnapshot => ({
    id: r.session.id,
    pid: 0,
    headEventSeq: 0,
    view: r.view,
    taskGraph: r.taskGraph,
    actors: r.actors,
    rooms: r.rooms,
    multiplexSummary: r.multiplexSummary,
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
  const transcript = createTranscriptHandle(
    async (query, limit) => {
      if (liveClient) return liveClient.entries({ ...query, limit });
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

  async function ensureLive(): Promise<RphSessionClient> {
    if (closed) throw new Error("client_closed");
    if (liveClient) return liveClient;
    if (!upgrading) {
      const opening = openTarget ? openTarget(transcript) : catalog.openSession(initial.session.id, transcript);
      upgrading = opening.then(client => {
        if (closed) {
          void client.close();
          throw new Error("client_closed");
        }
        liveClient = client;
        snapshot = client.getSnapshot();
        if (client.transcript !== transcript) transcript.merge(snapshot.view);
        liveDetach = client.subscribe(() => {
          snapshot = client.getSnapshot();
          if (client.transcript !== transcript) transcript.merge(snapshot.view);
          emit();
        });
        emit();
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
      transcript.merge(next.view);
      emit();
      if (next.activeRun) await ensureLive();
    }
    return next;
  }

  if (initial.activeRun) void ensureLive().catch(() => {
    if (!closed && !liveClient) { snapshot = { ...snapshot, status: "failed" }; emit(); }
  });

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
      const childClient = createReadPlaneSessionClient(catalog, childRead, async shared => {
        const live = await ensureLive();
        return live.openChild(conversationId, shared);
      });
      return childClient;
    },
    async listModels() {
      return catalog.listModels?.({ sessionId: initial.session.id, scope: initial.session.scope }) ?? [];
    },
    async close() {
      if (closed) return;
      closed = true;
      catalogUnsub();
      liveDetach?.();
      listeners.clear();
      if (liveClient) await liveClient.close();
    },
    ping: async args => (await ensureLive()).ping(args),
    submit: async args => (await ensureLive()).submit(args),
    editQueuedSubmission: async args => (await ensureLive()).editQueuedSubmission(args),
    withdrawQueuedSubmission: async args => (await ensureLive()).withdrawQueuedSubmission(args),
    wakeActorNow: async args => (await ensureLive()).wakeActorNow(args),
    wakeActors: async args => (await ensureLive()).wakeActors(args),
    joinActors: async args => (await ensureLive()).joinActors(args),
    continueRun: async args => (await ensureLive()).continueRun(args),
    abort: async args => (await ensureLive()).abort(args),
    abortEpoch: async args => (await ensureLive()).abortEpoch(args),
    holdScope: async args => (await ensureLive()).holdScope(args),
    hotSwapModel: async args => (await ensureLive()).hotSwapModel(args),
    readEvents: async args => (await ensureLive()).readEvents(args),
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
    invalidateGuidance: async args => (await ensureLive()).invalidateGuidance(args),
    registerSeat: async args => (await ensureLive()).registerSeat(args),
    reportSeatFault: async args => (await ensureLive()).reportSeatFault(args),
    retrySeat: async args => (await ensureLive()).retrySeat(args),
    createChannel: async args => (await ensureLive()).createChannel(args),
    drainStage: async args => (await ensureLive()).drainStage(args),
    promoteArtifacts: async args => (await ensureLive()).promoteArtifacts(args),
    discardBranch: async args => (await ensureLive()).discardBranch(args),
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
