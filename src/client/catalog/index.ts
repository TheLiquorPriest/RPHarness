// PLAN §4. The catalog owns the Chord holds of its open sessions, never the
// injected host. Socket lifetime belongs to the client that opened the link.
import type { Host } from "@earendil-works/chord";
import { CatalogContract, ConfigContract, type RphCatalogClient, type SessionSnapshot } from "rp-harness/contracts";
import { lifetime, openSessionClient, statusOf, type SessionClient } from "../session/index.ts";

export type ConnectionStatus = SessionSnapshot["status"];
export interface CatalogClient extends RphCatalogClient {
  getSnapshot(): ReturnType<RphCatalogClient["getSnapshot"]> & { status: ConnectionStatus };
  openSession(id: string): Promise<SessionClient>;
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
    return { sessions: ref.sessions.value, workers: ref.workers.value,
      ready: status === "live" && ref.ready.value, status };
  });
  attached?.(store.refresh);
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, close,
    openSession: id => openSessionClient(host, id, context),
    listSessions: args => ref.listSessions(args, context),
    getSession: args => ref.getSession(args, context),
    createSession: args => ref.createSession(args, context),
    updateSession: args => ref.updateSession(args, context),
    archiveSession: args => ref.archiveSession(args, context),
    deleteSession: args => ref.deleteSession(args, context),
    retryWorker: args => ref.retryWorker(args, context),
    migrateLegacy: args => ref.migrateLegacy(args, context),
    async listModels(ask = {}) {
      const cfg = await host.get(ConfigContract, {}, context);
      try { return await cfg.listModels(ask, context); }
      finally { cfg.release(); }
    },
  };
}
