// Session root index helpers in the host's store (`durable/roots/<chat or _>/<session>`) and the
// legacy `rph.session` entry kind constant kept for reading Build 2/3 carried session pieces and
// cleaning up forgotten sessions (task 4.90: new sessions live in `src/durable/session-record.ts`
// and never append `rph.session` line chunks).
import type { StorePort } from "../contract";
import { chatSegment, idOfSegment, keySegment } from "../keys";

/** Legacy Build 2/3 entry kind for session `.jsonl` line chunks (read-only; never written on this build). */
export const SESSION_LINES = "rph.session";

/** Where the store keeps each session's root, by its chat (`_` for none). */
const ROOTS = "durable/roots";

export function rootKey(chat: string | undefined, session: string): string {
  return `${ROOTS}/${chatSegment(chat)}/${keySegment(session)}`;
}

/** The chat's root sessions, as the host's store names them: those whose records it keeps, and their roots, each once. */
export async function earlierRoots(store: StorePort, user: string, chat: string): Promise<string[]> {
  const out = new Set<string>();
  for (const key of await store.list({ user }, `${ROOTS}/${chatSegment(chat)}/`)) {
    const root = await store.get({ user }, key);
    if (typeof root === "string") out.add(root);
  }
  return [...out].sort();
}

/** Each session of the chat whose record is kept, by its id: its root session, as the host's store names it. */
export async function sessionRoots(store: StorePort, user: string, chat: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const prefix = `${ROOTS}/${chatSegment(chat)}/`;
  for (const key of await store.list({ user }, prefix)) {
    const root = await store.get({ user }, key);
    if (typeof root === "string") out.set(idOfSegment(key.slice(prefix.length)), root);
  }
  return out;
}

/** Takes the roots of `sessions` out of the host's store (a forget of them). With `plan`, only counts them. Answers how many it takes or would take. */
export async function forgetRoots(store: StorePort, user: string, chat: string, sessions: ReadonlySet<string>, plan: boolean): Promise<number> {
  let count = 0;
  for (const session of sessions) {
    const key = rootKey(chat, session);
    if ((await store.get({ user }, key)) === undefined) continue;
    count += 1;
    if (!plan) await store.delete({ user }, key);
  }
  return count;
}
