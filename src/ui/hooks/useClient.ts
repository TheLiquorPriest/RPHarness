// PLAN §4. Bind Preact to Pi's snapshots through the portable SDK. Release
// borrowed branches even when the user collapses a panel during acquisition.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CatalogClient, RphCatalogClient, RphSessionClient, RphUiSlots, SessionSnapshot } from "rp-harness/client";

export type ChatProps = {
  client: RphSessionClient;
  session: SessionSnapshot;
  slots?: RphUiSlots<ComponentChildren>;
};
type Store<T> = { getSnapshot(): T; subscribe(listener: () => void): () => void };

export function useSnapshot<T>(store: Store<T>) {
  const [, setRevision] = useState(0);
  const snapshot = store.getSnapshot();
  useLayoutEffect(() => {
    const update = () => setRevision(n => n + 1);
    const off = store.subscribe(update);
    if (snapshot !== store.getSnapshot()) update();
    return off;
  }, [store]);
  return snapshot;
}

export function useSessionSnapshot(client: RphSessionClient) { return useSnapshot(client); }
export function useTranscript(client: RphSessionClient) { return useSnapshot(client.transcript); }
export function useCatalogSnapshot<T extends CatalogClient | RphCatalogClient>(catalog: T) {
  return useSnapshot(catalog) as ReturnType<T["getSnapshot"]>;
}

export function useMediaQuery(query: string) {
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

export function useChildSession(parent: RphSessionClient, conversationId?: number) {
  const [result, set] = useState<{ parent: RphSessionClient; id: number; value?: RphSessionClient; error?: string }>();
  useEffect(() => {
    if (conversationId === undefined) return;
    let disposed = false, opened: RphSessionClient | undefined;
    const id = conversationId;
    parent.openChild(id).then(value => {
      if (disposed) void value.close();
      else { opened = value; set({ parent, id, value }); }
    }, error => { if (!disposed) set({ parent, id, error: String(error) }); });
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
  async function run(action: () => Promise<unknown>, success?: () => void) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (await action() === false) throw new Error("The request was declined.");
      success?.();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); locked.current = false; }
  }
  return { run, busy, error };
}

export function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return ref;
}
