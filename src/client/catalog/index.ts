// PLAN §§4, 2.1.1.10. Catalog client owning Chord holds and exposing the worker-free Read Plane.
import type { Host } from "@earendil-works/chord";
import { CatalogContract, ConfigContract, type RphCatalogClient, type SessionSnapshot, type SessionTranscript } from "rp-harness/contracts";
import { lifetime, openSessionClient, statusOf, type SessionClient } from "../session/index.ts";

export type ConnectionStatus = SessionSnapshot["status"];
export interface CatalogClient extends RphCatalogClient {
  getSnapshot(): ReturnType<RphCatalogClient["getSnapshot"]> & { status: ConnectionStatus };
  openSession(id: string, transcript?: SessionTranscript): Promise<SessionClient>;
}

// A caller-supplied host can serve other consumers. Release only our references.
export async function createCatalogClient(host: Host): Promise<CatalogClient> {
  const scope = lifetime();
  try {
    return await catalog(host, scope, scope.close);
  } catch (error) {
    await scope.close();
    throw error;
  }
}

export async function catalog(host: Host, scope: ReturnType<typeof lifetime>, close: () => Promise<void>,
  attached?: (refresh: () => void) => void, statusOfLink = (status: ConnectionStatus) => status): Promise<CatalogClient> {
  const { context, observe, own } = scope;
  const ref = await host.get(CatalogContract, {}, context);
  own(() => ref.release());
  const store = await observe([ref.state, ref.sessions, ref.workers, ref.ready], () => {
    const status = statusOfLink(statusOf(ref));
    return {
      sessions: ref.sessions.value,
      workers: ref.workers.value,
      ready: status === "live" && ref.ready.value,
      status,
    };
  });
  attached?.(store.refresh);
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    close,
    openSession: (id, transcript) => openSessionClient(host, id, context,
      () => store.getSnapshot().sessions.find(session => session.id === id)?.scope, transcript),
    listSessions: args => ref.listSessions(args, context),
    getSession: args => ref.getSession(args, context),
    createSession: args => ref.createSession(args, context),
    updateSession: args => ref.updateSession(args, context),
    archiveSession: args => ref.archiveSession(args, context),
    deleteSession: args => ref.deleteSession(args, context),
    retryWorker: args => ref.retryWorker(args, context),
    migrateLegacy: args => ref.migrateLegacy(args, context),
    readActorEvents: args => ref.readActorEvents(args, context),
    readConversation: args => ref.readConversation(args, context),
    readContextInventory: args => ref.readContextInventory(args, context),
    readActors: args => ref.readActors(args, context),
    readMultiplexView: args => ref.readMultiplexView(args, context),
    readRooms: args => ref.readRooms(args, context),
    readStandingSummary: args => ref.readStandingSummary(args, context),
    listCompactions: args => ref.listCompactions(args, context),
    readUsageWindow: args => ref.readUsageWindow(args, context),
    curateWindowDirect: args => ref.curateWindowDirect(args, context),
    readDocumentSlice: args => ref.readDocumentSlice(args, context),
    async listModels(ask = {}) {
      const cfg = await host.get(ConfigContract, {}, context);
      try { return await cfg.listModels(ask, context); }
      finally { cfg.release(); }
    },
  };
}
