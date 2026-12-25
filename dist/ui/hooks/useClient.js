import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { createReadPlaneSessionClient } from "../../client/read-plane/index.js";
export function useSnapshot(store) {
    const [, setRevision] = useState(0);
    const snapshot = store.getSnapshot();
    useLayoutEffect(() => {
        const update = () => setRevision(n => n + 1);
        const off = store.subscribe(update);
        if (snapshot !== store.getSnapshot())
            update();
        return off;
    }, [store]);
    return snapshot;
}
export function useSessionSnapshot(client) { return useSnapshot(client); }
export function useTranscript(client) { return useSnapshot(client.transcript); }
export function useCatalogSnapshot(catalog) {
    return useSnapshot(catalog);
}
// Read-Plane-first conversation loader: spawns 0 SessionWorkers for idle sessions
// and upgrades transparently to a live worker when activeRun is true or the user writes.
export function useConversationRead(catalog, sessionId, conversationId) {
    const [state, setState] = useState({ loading: Boolean(catalog && sessionId), error: "" });
    useEffect(() => {
        if (!catalog || !sessionId) {
            setState({ loading: false, error: "" });
            return;
        }
        let disposed = false;
        let opened;
        setState(prev => (prev.sessionId === sessionId && prev.conversationId === conversationId
            ? prev
            : { sessionId, conversationId, loading: true, error: "" }));
        async function load() {
            const read = await catalog.readConversation({ id: sessionId, conversationId, limit: 50 });
            if (disposed)
                return;
            if (!read) {
                setState({ sessionId, conversationId, loading: false, error: "Session unavailable" });
                return;
            }
            // The read-plane client already upgrades an active run and publishes failures.
            opened = createReadPlaneSessionClient(catalog, read);
            setState({ sessionId, conversationId, client: opened, read, loading: false, error: "" });
        }
        void load().catch(err => {
            if (!disposed) {
                setState({
                    sessionId,
                    conversationId,
                    loading: false,
                    error: "Couldn’t open this conversation. Choose another session or try again.",
                });
            }
        });
        return () => {
            disposed = true;
            void opened?.close();
        };
    }, [catalog, sessionId, conversationId]);
    const current = state.sessionId === sessionId && state.conversationId === conversationId;
    return {
        client: current ? state.client : undefined,
        read: current ? state.read : undefined,
        loading: Boolean(catalog && sessionId) && (!current || state.loading),
        error: current ? state.error : "",
    };
}
export function useMediaQuery(query) {
    const media = useMemo(() => matchMedia(query), [query]);
    const [matches, set] = useState(media.matches);
    useLayoutEffect(() => {
        const change = () => set(media.matches);
        change();
        media.addEventListener("change", change);
        return () => media.removeEventListener("change", change);
    }, [media]);
    return matches;
}
export function useChildSession(parent, conversationId) {
    const [result, set] = useState();
    useEffect(() => {
        if (conversationId === undefined)
            return;
        let disposed = false, opened;
        const id = conversationId;
        parent.openChild(id).then(value => {
            if (disposed)
                void value.close();
            else {
                opened = value;
                set({ parent, id, value });
            }
        }, error => { if (!disposed)
            set({ parent, id, error: "Couldn’t open this conversation." }); });
        return () => {
            disposed = true;
            set(undefined);
            void opened?.close();
        };
    }, [parent, conversationId]);
    return result?.parent === parent && result.id === conversationId ? result : undefined;
}
// Lock only the control that sent a request. Never silently consume a refused
// operation, replay it on reconnect or clear the writer's unaccepted draft.
export function useAction() {
    const locked = useRef(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function run(action, success) {
        if (locked.current)
            return;
        locked.current = true;
        setBusy(true);
        setError("");
        try {
            if (await action() === false)
                throw new Error("The request was declined.");
            success?.();
        }
        catch (err) {
            setError("Couldn’t complete the request. Check your connection and try again.");
        }
        finally {
            setBusy(false);
            locked.current = false;
        }
    }
    return { run, busy, error };
}
export function useModal() {
    const ref = useRef(null);
    useLayoutEffect(() => {
        const dialog = ref.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);
    return ref;
}
//# sourceMappingURL=useClient.js.map