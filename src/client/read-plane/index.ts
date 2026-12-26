// CONTRACT §§8.2, 8.8–8.9, 9.2. Keep Pi Durable's transcript across the first Chord mutation.
// Passive catalog reads do not start a worker.
import { withCancel, BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { compile } from "@earendil-works/pi-schema";
import { HoldsDocSchema, WaitGraphDocSchema } from "rp-harness/contracts";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type {
  CurateWindowDirectInput,
  CurateWindowDirectResult,
  EntryProvenance,
  ReadConversationResult,
  RphCatalogClient,
  RphSessionClient,
  SessionSnapshot,
  SessionTranscript,
} from "rp-harness/contracts";
import { createTranscriptHandle } from "../transcript/index.ts";

type SessionInput<T> = Omit<T, "id"> & { id?: string };
type CatalogInput<K extends "readConversation" | "readRooms" | "readContextInventory" | "readDocumentSlice"> =
  SessionInput<Parameters<RphCatalogClient[K]>[0]>;
type ReadSnapshot = ReadConversationResult & Partial<Pick<SessionSnapshot, "headEventSeq" | "waitGraph" | "holds">>;
const waitGraphDoc = compile(WaitGraphDocSchema);
const holdsDoc = compile(HoldsDocSchema);

export type ReadPlaneSessionClient = RphSessionClient & {
  readConversation(input?: CatalogInput<"readConversation">): Promise<ReadConversationResult | null>;
  readRooms(input?: CatalogInput<"readRooms">): ReturnType<RphCatalogClient["readRooms"]>;
  readContextInventory(input?: CatalogInput<"readContextInventory">): ReturnType<RphCatalogClient["readContextInventory"]>;
  curateWindowDirect(input: SessionInput<CurateWindowDirectInput>): Promise<CurateWindowDirectResult>;
  readDocumentSlice(input: CatalogInput<"readDocumentSlice">): ReturnType<RphCatalogClient["readDocumentSlice"]>;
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
    if (read.session.id !== initial) throw new Error("session_mismatch");
    return createReadPlaneSessionClient(catalog, read);
  });
  return fromRead(catalog, initial, openTarget);
}

function fromRead(catalog: RphCatalogClient, initial: ReadConversationResult, openTarget?: OpenTarget,
  parent?: Set<RphSessionClient>, sharedTranscript?: SessionTranscript): ReadPlaneSessionClient {
  const id = initial.session.id;
  const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
  const children = new Set<RphSessionClient>();
  let latest = initial;
  let refreshGeneration = 0;
  let refresh: Promise<ReadConversationResult | null> | undefined;
  const provenanceMap: Record<string, EntryProvenance> = { ...(initial.provenance ?? {}) };
  let liveClient: RphSessionClient | undefined;
  let upgrading: Promise<RphSessionClient> | undefined;
  let liveDetach: (() => void) | undefined;
  let closed = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const fn of listeners) fn();
  };

  function bound<T extends { id?: string }>(input: T) {
    if (closed) throw new Error("client_closed");
    if (input.id !== undefined && input.id !== id) throw new Error("session_mismatch");
    return { ...input, id };
  }

  // A catalog notification may describe any session. Only the worker for
  // this ID can affect this handle. A stopped worker is normal on idle reads.
  const workerStatus = () => catalog.getSnapshot().workers[id]?.status;
  let worker = workerStatus();
  let localFailure: "failed" | undefined;
  const status = () => localFailure ?? (worker === "failed" ? "failed" : "live");
  function toSnapshot(r: ReadSnapshot, previous?: SessionSnapshot): SessionSnapshot {
    const graph = r.view.docs["rph.wait-graph"];
    const holds = r.view.docs["rph.holds"];
    if (graph && !waitGraphDoc.check(graph)) throw new Error("invalid_wait_graph");
    if (holds && !holdsDoc.check(holds)) throw new Error("invalid_holds");
    return {
      id, pid: 0, status: status(),
      headEventSeq: Math.max(previous?.headEventSeq ?? 0, r.headEventSeq ?? 0),
      waitGraph: r.waitGraph ?? graph ?? previous?.waitGraph,
      holds: r.holds ?? holds ?? previous?.holds,
      view: r.view,
      taskGraph: r.taskGraph,
      actors: r.actors,
      rooms: r.rooms,
      multiplexSummary: r.multiplexSummary,
      pendingApprovals: r.pendingApprovals,
      pendingQuestions: r.pendingQuestions,
      contextInventory: r.contextInventory,
    };
  }

  let snapshot = toSnapshot(initial);
  function publishStatus() {
    if (!closed && !liveClient && snapshot.status !== status()) {
      snapshot = { ...snapshot, status: status() };
      emit();
    }
  }
  const catalogUnsub = catalog.subscribe(() => {
    if (liveClient || closed) return;
    const next = workerStatus();
    if (worker === next) return;
    worker = next;
    if (next === "running") localFailure = undefined;
    publishStatus();
  });

  async function readConversation(input: CatalogInput<"readConversation"> = {}) {
    const conversationId = input.conversationId ?? latest.conversationId;
    const read = await catalog.readConversation({ ...bound(input), conversationId });
    if (read && (read.session.id !== id || read.conversationId !== conversationId)) throw new Error("session_mismatch");
    return read;
  }

  const entries: RphSessionClient["entries"] = async args => {
    if (closed) throw new Error("client_closed");
    if (liveClient) return liveClient.entries(args);
    const { cursor, ...query } = args;
    const order = args.order ?? cursor?.order ?? "descending";
    if (order !== "ascending" && order !== "descending") throw new Error("invalid_order");
    if (cursor) {
      const after = cursor.after;
      if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 1
        || (cursor.order !== undefined && cursor.order !== order)) throw new Error("invalid_cursor");
      if (order === "ascending") query.minEntryId = Math.max(query.minEntryId ?? 1, after + 1);
      else {
        const max = Math.min(query.maxEntryId ?? after, after - 1);
        if (max < (query.minEntryId ?? 1)) return { items: [] };
        query.maxEntryId = max;
      }
    }
    const page = await readConversation({ ...query, order });
    if (!page) throw new Error("session_missing");
    if (page.provenance && page.conversationId === latest.conversationId) Object.assign(provenanceMap, page.provenance);
    const items = page.entries;
    return { items, ...(page.hasEarlier && items.length ? { next: { after: items.at(-1)!.id, order } } : {}) };
  };
  const transcript = sharedTranscript ?? createTranscriptHandle(
    (query, limit) => entries({ ...query, limit }), initial.view, undefined, context);
  sharedTranscript?.merge(initial.view);

  // A caller can start directly on a child read. Never merge a root view
  // into that transcript, even briefly, while acquiring the child reference.
  let ownedRoot: RphSessionClient | undefined;
  async function openLive() {
    if (openTarget) return openTarget(transcript);
    if (latest.conversationId === (latest.session.conversationId ?? ROOT_CONVERSATION_ID))
      return catalog.openSession(id, transcript);
    const root = await catalog.openSession(id);
    try {
      if (closed) throw new Error("client_closed");
      const target = root.getSnapshot().view.conversation.id === latest.conversationId
        ? root : await root.openChild(latest.conversationId, transcript);
      if (closed) throw new Error("client_closed");
      if (target !== root) ownedRoot = root;
      return target;
    } catch (error) {
      await root.close();
      throw error;
    }
  }

  async function ensureLive(): Promise<RphSessionClient> {
    if (closed) throw new Error("client_closed");
    if (liveClient) return liveClient;
    if (!upgrading) {
      upgrading = openLive().then(async client => {
        const first = client.getSnapshot();
        if (closed || first.id !== id || first.view.conversation.id !== latest.conversationId) {
          await client.close();
          await ownedRoot?.close();
          ownedRoot = undefined;
          throw new Error(closed ? "client_closed" : "session_mismatch");
        }
        liveClient = client;
        catalogUnsub();
        const sync = () => {
          if (closed) return;
          const next = client.getSnapshot();
          snapshot = {
            ...next, headEventSeq: Math.max(snapshot.headEventSeq, next.headEventSeq),
            waitGraph: next.waitGraph ?? snapshot.waitGraph,
            holds: next.holds ?? snapshot.holds,
          };
          if (client.transcript !== transcript) transcript.merge(snapshot.view);
          emit();
        };
        liveDetach = client.subscribe(sync);
        sync();
        return client;
      }).catch(error => {
        localFailure = "failed";
        publishStatus();
        throw error;
      }).finally(() => {
        upgrading = undefined;
      });
    }
    return upgrading;
  }

  function refreshRead(force = false): Promise<ReadConversationResult | null> {
    if (closed) return Promise.reject(new Error("client_closed"));
    if (refresh && !force) return refresh;
    const generation = ++refreshGeneration;
    const current = () => generation === refreshGeneration && !liveClient && !closed;
    refresh = readConversation({ limit: 50 }).then(async next => {
      if (!current()) return next;
      if (!next) {
        localFailure = "failed";
        publishStatus();
        return null;
      }
      localFailure = undefined;
      snapshot = toSnapshot(next, snapshot);
      latest = next;
      if (next.provenance) Object.assign(provenanceMap, next.provenance);
      transcript.merge(next.view);
      emit();
      if (next.activeRun) await ensureLive();
      return next;
    }).catch(error => {
      if (current()) {
        localFailure = "failed";
        publishStatus();
      }
      throw error;
    }).finally(() => {
      if (generation === refreshGeneration) refresh = undefined;
    });
    return refresh;
  }

  async function curateWindowDirect(input: SessionInput<CurateWindowDirectInput>) {
    const conversationId = input.conversationId ?? latest.conversationId;
    const result = await catalog.curateWindowDirect({ ...bound(input), conversationId });
    // A failed follow-up read marks the snapshot stale. Preserve the actual
    // receipt so a caller never retries an edit that already committed.
    if (conversationId === latest.conversationId && !liveClient && !closed) {
      try { await refreshRead(true); }
      catch (error) {
        if (!closed) console.error("window_refresh_failed", { cause: error instanceof Error ? error.name : "read_failed" });
      }
    }
    return result;
  }

  if (initial.activeRun) void ensureLive().catch(error => {
    if (!closed) console.error("session_upgrade_failed", { cause: error instanceof Error ? error.name : "open_failed" });
  });

  const client: ReadPlaneSessionClient = {
    get isReadOnly() { return !liveClient; },
    get provenance() { return provenanceMap; },
    refreshRead: () => refreshRead(),
    readConversation,
    readRooms: async (input = {}) => catalog.readRooms(bound(input)),
    readContextInventory: async (input = {}) => catalog.readContextInventory({
      ...bound(input), conversationId: input.conversationId ?? latest.conversationId,
    }),
    curateWindowDirect,
    readDocumentSlice: async input => catalog.readDocumentSlice(bound(input)),
    ensureLive,
    transcript,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (!closed) listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async openChild(conversationId, childTranscript) {
      if (closed) throw new Error("client_closed");
      if (liveClient) return liveClient.openChild(conversationId, childTranscript);
      const childRead = await readConversation({ conversationId, limit: 50 });
      if (closed) throw new Error("client_closed");
      if (!childRead) throw new Error("conversation_missing");
      return fromRead(catalog, childRead, async shared => {
        const live = await ensureLive();
        return live.openChild(conversationId, shared);
      }, children, childTranscript);
    },
    async listModels() {
      return catalog.listModels?.({ sessionId: initial.session.id, scope: initial.session.scope }) ?? [];
    },
    async close() {
      if (closed) return;
      closed = true;
      parent?.delete(client);
      cancel();
      if (!liveClient) catalogUnsub();
      liveDetach?.();
      listeners.clear();
      await Promise.all([...Array.from(children, child => child.close()), liveClient?.close(), ownedRoot?.close()]);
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
    cutoffActors: async args => (await ensureLive()).cutoffActors(args),
    async readActorEvents(args) {
      if (liveClient) return liveClient.readActorEvents(args);
      const result = await catalog.readActorEvents(bound({ id,
        ...(parent && { conversationId: String(latest.conversationId) }), ...args }));
      if (closed) throw new Error("client_closed");
      if (result.headEventSeq > snapshot.headEventSeq) {
        snapshot = { ...snapshot, headEventSeq: result.headEventSeq };
        emit();
      }
      return result;
    },
    holdScope: async args => (await ensureLive()).holdScope(args),
    hotSwapModel: async args => (await ensureLive()).hotSwapModel(args),
    readEvents: async args => (await ensureLive()).readEvents(args),
    entries,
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
    async windowOp(args) {
      if (liveClient) return liveClient.windowOp(args);
      const conversationId = args.conversationId ?? latest.conversationId;
      const read = conversationId === latest.conversationId ? latest : await readConversation({ conversationId, limit: 1 });
      if (!read) throw new Error("conversation_missing");
      // The view includes the parent's visible tail on a freshly forked child.
      const expectedHeadEntryId = args.expectedHeadEntryId ?? read.view.entries.at(-1)?.id ?? 0;
      const result = await curateWindowDirect({ ...args, conversationId, expectedHeadEntryId });
      if (result.conflict) throw new Error("window_conflict");
      return result.ok;
    },
    answerApproval: async args => (await ensureLive()).answerApproval(args),
    answerQuestion: async args => (await ensureLive()).answerQuestion(args),
    excise: async args => (await ensureLive()).excise(args),
    setWorkflow: async args => (await ensureLive()).setWorkflow(args),
    listArtifacts: async args => (await ensureLive()).listArtifacts(args),
    readArtifact: async args => (await ensureLive()).readArtifact(args),
    mutateArtifact: async args => (await ensureLive()).mutateArtifact(args),
    listRoomsForActor: async args => {
      if (liveClient) return liveClient.listRoomsForActor(args);
      return (await catalog.readRooms(bound({ id, actorId: args.actorId }))).rooms;
    },
  };
  parent?.add(client);
  return client;
}
