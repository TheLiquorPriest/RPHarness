// An earlier build's work, carried once onto Pi's context of its conversation (release 3.2.2's
// patch, 4.88; its design, section 4 and 10.2). The published build kept an agent's work where it was
// not the entries' own order in records of its own (`rph.view`), and the messages given to it that no
// request carried as data (`rph.queued`); the carry of its databases into a chat's one (4.112,
// `carry.ts`) brings them as they lie: a talk's and a standing session's every entry, a lead's and a
// job's agent's work as inputs, each with its untaken messages. This build lays a request from Pi's
// context alone, which reads neither. So the first run under this build that goes on from such a
// conversation begins, in the commit that starts it, with a head of its own (`pi.reset`), then the
// work those records rebuild (`view.ts`, `rebuilt`) as one entry (`rph.carried-work`), the places of
// the results Pi Durable had ended as cut off marked (`cut`), so that the request hook lays them in
// the runner's words, then each message no request took, in the order given, as an input. The
// request is the same messages as before, so the provider's cache holds; nothing of the earlier
// entries is changed, and from then on the conversation is this build's. Each copied answer's count
// of its request is zeroed: it is the count of a request of the earlier build, which Pi's estimate
// would otherwise start from.
//
// On Pi: the head is Pi's own (`ResetEntry`, `head: "self"`), and everything before it leaves the
// range Pi derives, counts and compacts. A call the earlier build's run was cut in, whose result its
// copy never held, is given its result by Pi's own derivation of the context (a made-up result, which
// the request hook words). The harness's own is only the reading of its earlier records.
import type { AssistantMessage, Message, Usage } from "@earendil-works/pi-ai";
import { type ContextView, type EntryDraft, type EntryRecord, ResetEntry } from "@earendil-works/pi-durable";
import { cutPlaces, INPUT, QUEUED, rebuilt, unplaced, VIEW } from "./view";

/** The work an earlier build's records rebuild, carried as one entry at the head of this build's first context of the conversation. */
export const CARRIED_WORK = "rph.carried-work";

/** No tokens: what a copied answer counts of its request. */
const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function isMessage(message: { role?: unknown }): message is Message {
  return message.role === "user" || message.role === "assistant" || message.role === "toolResult" || message.role === "system";
}

/**
 * Whether a conversation's context is an earlier build's record, to be carried before this build's
 * first run goes on from it: its range holds a record of the work (`rph.view`) or a message given
 * that this build stores no more (`rph.queued`), and no carried work.
 */
export function earlier(view: Pick<ContextView, "entries">): boolean {
  let found = false;
  for (const entry of view.entries) {
    if (entry.kind === CARRIED_WORK) return false;
    if (entry.kind === VIEW || entry.kind === QUEUED) found = true;
  }
  return found;
}

/**
 * What the commit that begins the first run under this build writes before that run's own input
 * when the caller already rebuilt the work it goes on from (a halted lead, a standing session's
 * next stretch): a head, and that work as one `rph.carried-work` entry with copied answers' usage
 * zeroed and cut results marked.
 */
export function carriedViewDrafts(work: readonly Message[]): EntryDraft[] {
  const messages = work.filter(isMessage);
  const cut = cutPlaces(messages);
  const carried = messages.map((message): Message => (message.role === "assistant" ? ({ ...message, usage: NO_USAGE } satisfies AssistantMessage) : message));
  const drafts: EntryDraft[] = [{ kind: ResetEntry.kind, head: "self" }];
  if (carried.length > 0) drafts.push({ kind: CARRIED_WORK, model: carried, ...(cut.length > 0 ? { data: { cut } } : {}) });
  return drafts;
}

/**
 * What the commit that begins the first run under this build writes before that run's own input, from
 * every entry the conversation sees (`entries`, oldest first, as `view.ts`'s `entriesOf` reads them):
 * a head, the rebuilt work where there is any, and each message no request took.
 */
export function carriedDrafts(entries: readonly EntryRecord[]): EntryDraft[] {
  const drafts = carriedViewDrafts(rebuilt(entries));
  const waiting = unplaced(entries).flatMap(({ id, message }) => (isMessage(message) ? [{ id, message }] : []));
  for (const { id, message } of waiting) drafts.push({ kind: INPUT, model: [message], data: { given: id } });
  return drafts;
}
