// What the window puts in place, as stored edits of Pi's context of a conversation (release 3.2.2's
// patch, 4.88; its design, section 2.1). The window and the run's own point work on a request as it
// would go: they give spans of its messages with what stands in their place. Here those spans become
// edits of the entries that contributed the messages (Pi Durable's `ContextEdit`: `replace` an
// entry's contribution, `omit` it), so that what a request held is in the record and a restart
// finds it, and anything that stands after every entry of the context (what the window lays after
// the work) becomes messages of a new entry. Pi never changes an entry an edit targets, and the
// newest edit of a target wins, so an edit is made from the entry's contribution as it stands now:
// a thing brought back is a later `replace` holding the original's messages again.
//
// On Pi: the edits are Pi's (`ContextEdit`), read back by Pi's own derivation of a context
// (`Conversation.context`, `ContextView`), which also makes up a result for a call that has none
// and places every result after its answer. What is the harness's own here is only the mapping from a
// position in the request the window was shown to the entry it came from, since Pi names no part of
// a request and the window names its things by where they stand.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { ContextEdit, ContextView, EntryId, ConversationId, Tx } from "@earendil-works/pi-durable";

/**
 * Where a message of a request came from: a message of an entry's contribution as Pi's context holds
 * it; a result Pi made up for a call of an answer, which is in no entry (`of`: the answer's entry); or
 * nothing of the record (the opening laid by the request hook, a prefilled start).
 */
export type Source = { entry: EntryId; message: Message; entries?: readonly EntryId[] } | { of: EntryId } | undefined;

/** A request as the window is shown it, each message with where it came from. */
export interface LaidRequest {
  messages: readonly Message[];
  sources: readonly Source[];
  /** Baseline provenance only. The opening remains outside the window's edit targets. */
  baseline?: Source;
}

/** Messages standing in place of the request's messages from `from` up to but not including `to`. */
export interface Span {
  from: number;
  to: number;
  messages: readonly Message[];
}

/** What the spans come to: edits of earlier entries, and messages to stand after every entry of the context. */
export interface Placed {
  edits: ContextEdit[];
  appended: Message[];
}

/** Where each message of Pi's context (`view.messages`) came from: the entry whose contribution holds it, or the answer a made-up result is for. */
export function sourcesOf(view: Pick<ContextView, "entries" | "contributions" | "messages">): Source[] {
  const owner = new Map<Message, EntryId>();
  view.contributions.forEach((messages, at) => {
    const entry = view.entries[at];
    if (entry !== undefined) for (const message of messages) owner.set(message, entry.id);
  });
  let answer: EntryId | undefined;
  return view.messages.map((message) => {
    const entry = owner.get(message);
    if (message.role === "assistant" && entry !== undefined) answer = entry;
    if (entry !== undefined) return { entry, message };
    return message.role === "toolResult" && answer !== undefined ? { of: answer } : undefined;
  });
}

/** The entry a source stands for: its own, or for a made-up result the answer's. */
function entryOf(source: Source): EntryId | undefined {
  if (source === undefined) return undefined;
  return "entry" in source ? source.entry : source.of;
}

/** The last entry a source covers: the last of a grouped set, or `entryOf(source)`. */
function lastEntryOf(source: Source): EntryId | undefined {
  if (source !== undefined && "entry" in source && source.entries !== undefined && source.entries.length > 0) return source.entries.at(-1);
  return entryOf(source);
}

/** Tool call IDs carried by an assistant message. */
function toolCallIdsOf(message: AssistantMessage): Set<string> {
  const ids = new Set<string>();
  for (const part of message.content) {
    if (part.type === "toolCall") ids.add(part.id);
  }
  return ids;
}

/** Non-thinking content and stop reason of an assistant message, for matching a thinking-stripped copy back to its own `pi.assistant` entry. */
function assistantNonThinking(message: AssistantMessage): string {
  return JSON.stringify([message.content.filter((part) => part.type !== "thinking"), message.stopReason]);
}

/** Whether a replacement message `wantMsg` belongs to the same `pi.assistant` or `pi.tool-result` source message `hadMsg`. */
function matchesSourceMessage(hadMsg: Message, wantMsg: Message): boolean {
  if (wantMsg.role === "toolResult") {
    return hadMsg.role === "toolResult" && hadMsg.toolCallId === wantMsg.toolCallId;
  }
  if (wantMsg.role === "assistant") {
    if (hadMsg.role !== "assistant") return false;
    const wantIds = toolCallIdsOf(wantMsg);
    const hadIds = toolCallIdsOf(hadMsg);
    if (wantIds.size > 0 || hadIds.size > 0) {
      if (wantIds.size === 0) return false;
      for (const id of wantIds) if (hadIds.has(id)) return true;
      return false;
    }
    return assistantNonThinking(hadMsg) === assistantNonThinking(wantMsg);
  }
  return false;
}

/**
 * Splits a multi-entry replacement span so `assistant` and `toolResult` messages stay on their own
 * covered source entries and 1-to-1 replacements split whenever `entryOf(laid.sources[at])` changes,
 * never merging an `assistant` message into an earlier `user`/`rph.said` entry or a `toolResult`
 * into a `pi.assistant` entry.
 */
function splitSpan(laid: LaidRequest, span: Span): Span[] {
  const n = span.to - span.from;
  const m = span.messages.length;
  if (n <= 1 || m === 0) return [span];
  const firstEntry = entryOf(laid.sources[span.from]);
  let multiEntry = false;
  for (let at = span.from + 1; at < span.to; at += 1) {
    if (entryOf(laid.sources[at]) !== firstEntry) {
      multiEntry = true;
      break;
    }
  }
  if (!multiEntry) return [span];

  // Maximum-cardinality monotonic anchor match between covered positions `[span.from, span.to)` and `span.messages`, preferring rightmost source positions on ties.
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    const hadMsg = laid.messages[span.from + i]!;
    for (let j = m - 1; j >= 0; j -= 1) {
      const skipI = dp[(i + 1) * width + j]!;
      const skipJ = dp[i * width + (j + 1)]!;
      let best = skipI >= skipJ ? skipI : skipJ;
      if (matchesSourceMessage(hadMsg, span.messages[j]!)) {
        const take = 1 + dp[(i + 1) * width + (j + 1)]!;
        if (take > best) best = take;
      }
      dp[i * width + j] = best;
    }
  }
  const anchors: { at: number; j: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const cur = dp[i * width + j]!;
    if (cur === 0) break;
    if (dp[(i + 1) * width + j] === cur) {
      i += 1;
      continue;
    }
    if (matchesSourceMessage(laid.messages[span.from + i]!, span.messages[j]!) && 1 + dp[(i + 1) * width + (j + 1)]! === cur) {
      anchors.push({ at: span.from + i, j });
      i += 1;
      j += 1;
      continue;
    }
    j += 1;
  }

  const out: Span[] = [];
  const emitGap = (fromAt: number, toAt: number, msgs: readonly Message[]): void => {
    if (fromAt === toAt && msgs.length === 0) return;
    if (msgs.length === toAt - fromAt && msgs.length > 1) {
      let runStart = 0;
      while (runStart < msgs.length) {
        const entry = entryOf(laid.sources[fromAt + runStart]);
        let runEnd = runStart + 1;
        while (runEnd < msgs.length && entryOf(laid.sources[fromAt + runEnd]) === entry) runEnd += 1;
        out.push({ from: fromAt + runStart, to: fromAt + runEnd, messages: msgs.slice(runStart, runEnd) });
        runStart = runEnd;
      }
      return;
    }
    out.push({ from: fromAt, to: toAt, messages: msgs });
  };

  let curAt = span.from;
  let curJ = 0;
  for (const anchor of anchors) {
    emitGap(curAt, anchor.at, span.messages.slice(curJ, anchor.j));
    out.push({ from: anchor.at, to: anchor.at + 1, messages: [span.messages[anchor.j]!] });
    curAt = anchor.at + 1;
    curJ = anchor.j + 1;
  }
  emitGap(curAt, span.to, span.messages.slice(curJ));
  return out;
}

/**
 * The spans put in place on `laid` as edits of the entries of `view` they cover, and what is laid
 * after every entry. Each span's messages go to the first entry it covers, at its place among that
 * entry's messages; every other entry it covers keeps what of it lies outside the span, or is
 * omitted. A span that covers no message stands after the message before it, in that message's
 * entry, or, where nothing of the record follows it, after every entry. A span may not cover a
 * message that is no part of the record (the opening), nor overlap another.
 */
export function editsOf(view: Pick<ContextView, "entries" | "contributions">, laid: LaidRequest, spans: readonly Span[]): Placed {
  const validated = [...spans].sort((a, b) => a.from - b.from || a.to - b.to);
  let end = 0;
  for (const span of validated) {
    if (!Number.isInteger(span.from) || !Number.isInteger(span.to) || span.from < end || span.to < span.from || span.to > laid.messages.length) throw new Error(`A span of the request is outside it or over another: ${span.from} to ${span.to}.`);
    for (let at = span.from; at < span.to; at += 1) if (laid.sources[at] === undefined) throw new Error(`A span of the request covers a message that is no part of the record, at ${at}.`);
    end = span.to;
  }
  const ordered = validated.flatMap((span) => splitSpan(laid, span));
  // The position in the request of each message of the record that it lays (including secondary entries of a grouped `rph.said` message).
  const position = new Map<Message, number>();
  const contribById = new Map<EntryId, readonly Message[]>();
  view.entries.forEach((entry, index) => contribById.set(entry.id, view.contributions[index] ?? []));
  laid.sources.forEach((source, at) => {
    if (source === undefined || !("entry" in source)) return;
    position.set(source.message, at);
    if (source.entries !== undefined) {
      for (const id of source.entries) {
        for (const msg of contribById.get(id) ?? []) position.set(msg, at);
      }
    }
  });
  const lastSourced = laid.sources.findLastIndex((source) => source !== undefined);
  // For each span, the entry its messages go to; none: after every entry.
  const owners = new Map<Span, EntryId | undefined>();
  const touched = new Set<EntryId>();
  const appended: Message[] = [];
  for (const span of ordered) {
    let owner: EntryId | undefined;
    for (let at = span.from; at < span.to && owner === undefined; at += 1) owner = entryOf(laid.sources[at]);
    if (owner === undefined) {
      // An insertion: after the message of the record before it, where one follows it; else after every entry.
      if (span.from > lastSourced) {
        appended.push(...span.messages);
        continue;
      }
      for (let at = span.from - 1; at >= 0 && owner === undefined; at -= 1) owner = lastEntryOf(laid.sources[at]);
      owner ??= entryOf(laid.sources[span.from]);
    }
    owners.set(span, owner);
    if (owner !== undefined) touched.add(owner);
    for (let at = span.from; at < span.to; at += 1) {
      const src = laid.sources[at];
      const entry = entryOf(src);
      if (entry !== undefined) touched.add(entry);
      if (src !== undefined && "entry" in src && src.entries !== undefined) {
        for (const id of src.entries) touched.add(id);
      }
    }
  }
  const edits: ContextEdit[] = [];
  view.entries.forEach((entry, index) => {
    if (!touched.has(entry.id)) return;
    const before = view.contributions[index] ?? [];
    const mine = ordered.filter((span) => owners.get(span) === entry.id);
    const placed = new Set<Span>();
    const after: Message[] = [];
    const place = (span: Span): void => {
      placed.add(span);
      after.push(...span.messages);
    };
    for (const message of before) {
      const at = position.get(message);
      // The spans this entry owns that stand before this message, not yet placed, go in first.
      for (const span of mine) if (!placed.has(span) && at !== undefined && at >= span.to) place(span);
      const inside = at === undefined ? undefined : ordered.find((span) => at >= span.from && at < span.to);
      if (inside === undefined) {
        after.push(message);
        continue;
      }
      if (owners.get(inside) === entry.id && !placed.has(inside)) place(inside);
    }
    for (const span of mine) if (!placed.has(span)) place(span);
    if (after.length === before.length && after.every((message, at) =>
      message === before[at] || JSON.stringify(message) === JSON.stringify(before[at]))) return;
    edits.push(after.length === 0 ? { target: entry.id, action: "omit" } : { target: entry.id, action: "replace", messages: after });
  });
  return { edits, appended };
}

/** The entry kind of what a gate writes into the record of a request it put changes in place in: the edits, and the window's state where it changed (`rph.window`). */
export const WINDOW = "rph.window";

/** What of a message a request sends and a model reads, by which the record's copy and the runner's are the same message: never when it was made, what it cost or the details beside it. */
export function sentOf(message: Message): string {
  switch (message.role) {
    case "user":
      return JSON.stringify(["user", message.content]);
    case "assistant":
      return JSON.stringify(["assistant", message.content, message.stopReason]);
    case "toolResult":
      return JSON.stringify(["toolResult", message.toolCallId, message.toolName, message.content, message.isError]);
    case "system":
      return JSON.stringify(["system", message.content, message.toolsAdded ?? null, (message.toolsRemoved ?? []).map((tool) => tool.name)]);
  }
}

/**
 * The spans of `had` (the record's request, as laid) that `wanted` (the runner's) puts other
 * messages in place of: the fewest messages of `had` replaced, by the longest run of messages both
 * hold alike, in order (`sentOf`). None where they are the same.
 */
export function spansBetween(had: readonly Message[], wanted: readonly Message[]): Span[] {
  const a = had.map(sentOf);
  const b = wanted.map(sentOf);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  if (start === endA && start === endB) return [];
  const n = endA - start;
  const m = endB - start;
  const width = m + 1;
  // The longest run alike from each pair of places on, over what differs between the two.
  const longest = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      longest[i * width + j] = a[start + i] === b[start + j] ? (longest[(i + 1) * width + j + 1] ?? 0) + 1 : Math.max(longest[(i + 1) * width + j] ?? 0, longest[i * width + j + 1] ?? 0);
    }
  }
  const spans: Span[] = [];
  let open: { from: number; to: number; messages: Message[] } | undefined;
  const close = (): void => {
    if (open !== undefined) spans.push(open);
    open = undefined;
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      close();
      i += 1;
      j += 1;
      continue;
    }
    open ??= { from: start + i, to: start + i, messages: [] };
    if (j < m && (i === n || (longest[i * width + j + 1] ?? 0) >= (longest[(i + 1) * width + j] ?? 0))) {
      const message = wanted[start + j];
      if (message !== undefined) open.messages.push(message);
      j += 1;
    } else {
      i += 1;
      open.to = start + i;
    }
  }
  close();
  return spans;
}

/** §4.88. Apply an intentional change only against its original Pi head and entry
 * contributions. A concurrent steer or compaction requires a fresh projection. */
export async function checkView(tx: Tx, conversation: ConversationId, view: ContextView) {
  const head = await tx.latestHeadMarker(conversation);
  const tail = await tx.latestEntryId(conversation);
  const newest = view.entries.reduce<EntryId | undefined>((last, entry) =>
    last === undefined || entry.id > last ? entry.id : last, undefined);
  if (head?.id !== view.head?.id || tail !== newest) throw new Error("stale");
}

export async function replaceAtView(tx: Tx, conversation: ConversationId, view: ContextView,
  laid: LaidRequest, spans: readonly Span[]) {
  await checkView(tx, conversation, view);
  const entries = new Map(view.entries.map((entry, index) => [entry.id, view.contributions[index]]));
  for (const span of spans) {
    for (let at = span.from; at < span.to; at++) {
      const source = laid.sources[at];
      const valid = source && ("entry" in source ? entries.get(source.entry)?.includes(source.message) :
        entries.get(source.of)?.some((message) => message.role === "assistant" && message.content.some((part) => {
          const result = laid.messages[at];
          return part.type === "toolCall" && result?.role === "toolResult" && part.id === result.toolCallId;
        })));
      if (!valid) {
        throw new Error("unknown");
      }
    }
  }
  const placed = editsOf(view, laid, spans);
  if (placed.edits.length) await tx.appendEntry(conversation, { kind: WINDOW, edits: placed.edits, data: {} });
  if (placed.appended.length) await tx.appendEntry(conversation, { kind: "rph.input", model: placed.appended });
  return placed;
}
