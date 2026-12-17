// PLAN §4. Pi Durable owns ordering, gap detection and coalescing competing page loads.
// Keep the same transcript across Chord rebindings so a short new window never erases history.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { ConversationTranscript, type ConversationView, type EntryLoader, type TranscriptView } from "@earendil-works/pi-durable";
import type { RphTranscriptHandle } from "rp-harness/contracts";

export function createTranscriptHandle(load: EntryLoader, initial: ConversationView,
  options?: { pageSize?: number }, context: Context = BACKGROUND_CONTEXT) {
  const transcript = new ConversationTranscript(load, options);
  let snapshot = transcript.merge(initial);
  let last = initial;
  const listeners = new Set<() => void>();

  function publish(next: TranscriptView) {
    if (snapshot !== next && !context.abortSignal?.aborted) {
      snapshot = next;
      for (const listener of listeners) listener();
    }
    return snapshot;
  }

  // An intervening live advance can overtake the promise continuation of a page.
  // Ask Pi for its current result in that case before publishing anything.
  async function page(request: Promise<TranscriptView>) {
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
  } satisfies RphTranscriptHandle & { merge(view: ConversationView): TranscriptView };
}
