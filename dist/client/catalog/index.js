import { CatalogContract, ConfigContract } from "rp-harness/contracts";
import { lifetime, openSessionClient, statusOf } from "../session/index.js";
// A caller-supplied host can serve other consumers. Release only our references.
export async function createCatalogClient(host) {
    const scope = lifetime();
    try {
        return await catalog(host, scope, scope.close);
    }
    catch (error) {
        await scope.close();
        throw error;
    }
}
export async function catalog(host, scope, close, attached, statusOfLink = (status) => status) {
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
        openSession: (id, transcript) => openSessionClient(host, id, context, () => store.getSnapshot().sessions.find(session => session.id === id)?.scope, transcript),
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
            try {
                return await cfg.listModels(ask, context);
            }
            finally {
                cfg.release();
            }
        },
    };
}
//# sourceMappingURL=index.js.map