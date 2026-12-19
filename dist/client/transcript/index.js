// PLAN §4. Pi Durable owns ordering, gap detection and coalescing competing page loads.
// Keep the same transcript across Chord rebindings so a short new window never erases history.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript } from "@earendil-works/pi-durable";
export function createTranscriptHandle(load, initial, options, context = BACKGROUND_CONTEXT) {
    const transcript = new ConversationTranscript(load, options);
    let snapshot = transcript.merge(initial);
    let last = initial;
    const listeners = new Set();
    function publish(next) {
        if (snapshot !== next && !context.abortSignal?.aborted) {
            snapshot = next;
            for (const listener of listeners)
                listener();
        }
        return snapshot;
    }
    // An intervening live advance can overtake the promise continuation of a page.
    // Ask Pi for its current result in that case before publishing anything.
    async function page(request) {
        const before = snapshot;
        const next = await request;
        return publish(snapshot === before ? next : transcript.merge(last));
    }
    context.abortSignal?.addEventListener("abort", () => listeners.clear(), { once: true });
    return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        merge(view) {
            last = view;
            return publish(transcript.merge(view));
        },
        loadEarlier: () => page(transcript.loadEarlier(context)),
        fillGap: gap => page(transcript.fillGap(gap, context)),
    };
}
//# sourceMappingURL=index.js.map