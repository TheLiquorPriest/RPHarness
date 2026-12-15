// `lore_read` and `lore_search` (§6.8, §9.4), over the host's lore: entries by id, in full or as
// much of each as the call asks for (its gist, a part of its text by lines; plan 3.2 §7.1), or read
// by a reader that answers the call's question about them (§7.4), and a search of every source
// attached to the chat, both as the calling agent may read them. The host
// decides what a reader may know (an agent that plays a character is given only what that character
// may know) and renders an entry's secrets in its text (§9.6); these tools mark who may know each
// entry, which is how the lead and the GM see every one. One call takes at most the user's
// `tools.perCall` ids or hits. Chord observes cancellation even for older ports.
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { AgentRef, JsonValue, LoreEntry, LorePort, LoreQuery, Scope } from "../../contract";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool, text, whole, type Words } from "../kit";
import { firstLine, gistLine, lineCount, partLine, partWithLine, type Pull, PULL_PROPERTIES, pullOf, type PullSizes, QUESTION_PROPERTY, questionOf, readerAnswer } from "../pull";
import { type BaseToolsDeps, heldLimit, inChat, linesAnswer, noticesOf, shown, textsOf, wordsOf } from "./deps";

type Refusal = { reason: "oversized" | "stale" | "timeout" | "unavailable" | "overload"; retryable: boolean };

/** Only the validated code and retry flag cross a non-tool boundary. */
export class LoreRefused extends Error {
  constructor(readonly fields: Refusal) {
    super(fields.reason);
    this.name = "ReadRefused";
  }
}

export function checkLoreAbort(signal?: AbortSignal, error?: unknown): void {
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw new DOMException("", "AbortError");
}

// The host owns authorization. Reject a malformed batch before showing or keeping any of it.
function strings(values: string[]): boolean {
  return Array.isArray(values) && values.every((value) => typeof value === "string");
}

function validEntry(entry: LoreEntry): boolean {
  const { knowing, secrets } = entry;
  return typeof entry.text === "string" && strings(entry.keys)
    && (entry.gist === undefined || typeof entry.gist === "string")
    && (entry.revision === undefined || typeof entry.revision === "string")
    && (secrets === undefined || (Array.isArray(secrets) && secrets.every((secret) => typeof secret.id === "string" && strings(secret.heldBy))))
    && (knowing === undefined || knowing.by === "anyone"
      || (knowing.by === "characters" && strings(knowing.names))
      || (knowing.by === "gate" && typeof knowing.open === "boolean" && typeof knowing.gate === "string"));
}

export async function checkedLore<T extends Pick<LoreEntry, "id" | "title" | "source">>(
  signal: AbortSignal | undefined, read: () => Promise<T[]>, valid: (item: T) => boolean,
): Promise<T[] | Refusal> {
  try {
    signal?.throwIfAborted();
    const context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
    const items = structuredClone(await awaitWithContext(read(), context));
    signal?.throwIfAborted();
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item.id !== "string" || !item.id.trim() || typeof item.title !== "string" || typeof item.source !== "string" || !valid(item)) {
          return { reason: "unavailable", retryable: true };
        }
      }
      return items;
    }
  } catch (error) {
    // Neither an exception's message nor an arbitrary cancellation reason belongs in a tool answer.
    checkLoreAbort(signal, error);
    if (error instanceof Error && error.name === "ReadRefused" && "reason" in error) {
      const { reason } = error;
      if (reason === "oversized" || reason === "stale" || reason === "timeout" || reason === "unavailable" || reason === "overload") {
        return { reason, retryable: reason !== "oversized" };
      }
    }
  }
  return { reason: "unavailable", retryable: true };
}

export function readLore(port: LorePort, scope: Scope, ids: readonly string[], reader: AgentRef, signal?: AbortSignal, purpose: "tool" | "activation" = "tool") {
  const asked = new Set(ids);
  return checkedLore(signal, () => port.read(scope, [...asked], reader, signal, purpose), (entry) => asked.has(entry.id) && validEntry(entry));
}

/** One snapshot per batch, regardless of overlaps in the activation or attachment list. */
export async function loreBatch(port: LorePort, scope: Scope, ids: readonly string[], reader: AgentRef, signal?: AbortSignal) {
  checkLoreAbort(signal);
  if (!ids.length) return new Map<string, LoreEntry[]>();
  const entries = await readLore(port, scope, ids, reader, signal, "activation");
  checkLoreAbort(signal);
  if (!Array.isArray(entries)) throw new LoreRefused(entries);
  return Map.groupBy(entries, (entry) => entry.id);
}

/** A shared cache slot must never stand for one of several readings or a restricted projection. */
export function shareable(entries: readonly LoreEntry[], reader: AgentRef): boolean {
  const [entry] = entries;
  return reader.plays === undefined && entries.length === 1 && !!entry
    && (!entry.knowing || entry.knowing.by === "anyone") && !entry.secrets?.length;
}

export function searchLore(port: LorePort, scope: Scope, query: LoreQuery, reader: AgentRef, signal: AbortSignal) {
  const sources = query.sources?.length ? new Set(query.sources) : undefined;
  return checkedLore(signal, () => port.search(scope, query, reader, signal),
    (hit) => typeof hit.snippet === "string" && (hit.how === "words" || hit.how === "meaning") && (!sources || sources.has(hit.source)));
}

/**
 * An entry as the call asks for it, under its head (its id, title, source and keys, and who may know
 * it where its source says): its text in full; a part of it by lines; or its gist, which is the
 * host's own line for it, and its first line where the host keeps none. What is not the whole ends
 * with the line that says how much it is of how much.
 */
function laid(words: Words, notices: Words, entry: LoreEntry, pull: Pull, sizes: PullSizes): string {
  const knowing = entry.knowing;
  const head = [
    words("lore_entry", { id: entry.id, title: entry.title, source: entry.source, keys: entry.keys.join(", ") }),
    knowing?.by === "characters" ? words("lore_known_by", { names: knowing.names }) : undefined,
    knowing?.by === "gate" ? words("lore_gate", { gate: knowing.gate, ...(knowing.open ? { open: true } : {}) }) : undefined,
  ];
  if (pull.how === "part") {
    // Held with its line and the entry's head to the part's size.
    const { part, note } = partWithLine(entry.text, pull, sizes, (cut) => partLine(notices, "lore_read", cut, entry.text.length, sizes), shown(head).join("\n").length + 1);
    return shown([...head, part.text, note]).join("\n");
  }
  if (pull.how === "gist") {
    const kept = entry.gist !== undefined && entry.gist.trim() !== "";
    const first = firstLine(entry.text);
    // A text of one line with no gist kept: that line is all of it, and nothing more is said.
    if (kept || first.lines > 1) return shown([...head, kept ? entry.gist : first.text, gistLine(notices, "lore_read", kept, lineCount(entry.text), entry.text.length, sizes)]).join("\n");
  }
  return shown([...head, entry.text]).join("\n");
}

export function loreRead(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get("lore_read");
  return {
    name: "lore_read",
    family: "lore",
    tier: "read",
    // It reads the lore: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ ids: { type: "array", items: { type: "string" } }, ...PULL_PROPERTIES, ...QUESTION_PROPERTY }, ["ids"], own),
    async run(args, ctx) {
      const at = await inChat(deps.guidance, ctx, "lore_read");
      if ("answer" in at) return at.answer;
      const given = fieldsOf(args);
      const pull = pullOf(given);
      const named = [...new Set(textsOf(given["ids"]))];
      // One read takes the first ids up to the bound; the rest are named, to be asked for again.
      const ids = named.slice(0, deps.perCall);
      const unread = named.slice(deps.perCall);
      const [words, notices, entries] = await Promise.all([wordsOf(deps.guidance), noticesOf(deps.guidance), ids.length === 0 ? [] : readLore(deps.env.lore, at.scope, ids, ctx.agent, ctx.signal)]);
      checkLoreAbort(ctx.signal);
      if (!Array.isArray(entries)) return answer(words("lore_refused", entries), true);
      const left = unread.length > 0 ? words("lore_unread", { most: deps.perCall, ids: unread }) : undefined;
      if (entries.length === 0) return ids.length === 0 ? answer(words("none_found"), true) : linesAnswer([...ids.map((id) => words("no_entry", { id })), left], "\n", true);
      const byId = Map.groupBy(entries, (entry) => entry.id);
      const question = questionOf(given);
      const sizes = deps.sizes(ctx.agent, "lore_read");
      if (question !== undefined) {
        // Reserve real ids before naming variants, including names as normalized for kept files.
        const key = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_").toLowerCase();
        const reserved = new Set(named.map(key));
        const used = new Set<string>();
        let next = 0;
        const sources = ids.flatMap((id) => (byId.get(id) ?? []).map((entry) => {
          let name = id;
          if (used.has(key(id))) {
            do name = `lore-${++next}`; while (reserved.has(name));
          }
          used.add(key(name));
          return { name, text: laid(words, notices, entry, {}, sizes) };
        }));
        return readerAnswer(ctx, notices, "lore_read", question, sources, [...ids.filter((id) => !byId.has(id)).map((id) => words("no_entry", { id })), left]);
      }
      const lines = ids.flatMap((id) => {
        const variants = byId.get(id);
        if (!variants) return [words("no_entry", { id })];
        // The shared session cache has just one slot per id and no reader or visibility field.
        if ((pull.how === undefined || pull.how === "whole") && shareable(variants, ctx.agent)) deps.keepLore?.(ctx, variants[0]!);
        return variants.map((variant) => laid(words, notices, variant, pull, sizes));
      });
      return linesAnswer([...lines, left], "\n\n");
    },
  };
}

/** What `lore_search` gives a program: its hits as their lines name them (`meaning` found by meaning). */
const LORE_SEARCH_DATA = DATA.object({ hits: DATA.list(DATA.object({ id: DATA.string, title: DATA.string, source: DATA.string, snippet: DATA.string, meaning: DATA.boolean }, ["id", "title", "source", "snippet"])) }, ["hits"]);

export function loreSearch(deps: BaseToolsDeps): OwnTool {
  const own = deps.texts.get("lore_search");
  return {
    name: "lore_search",
    family: "lore",
    tier: "read",
    // It searches the lore: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ query: { type: "string" }, sources: { type: "array", items: { type: "string" } }, limit: { type: "integer", minimum: 1 } }, ["query"], own),
    dataSchema: LORE_SEARCH_DATA,
    async run(args, ctx) {
      const at = await inChat(deps.guidance, ctx, "lore_search");
      if ("answer" in at) return at.answer;
      const given = fieldsOf(args);
      const sources = textsOf(given["sources"]);
      const limit = heldLimit(whole(given, "limit"), deps.perCall);
      const query = { text: text(given, "query") ?? "", ...(sources.length > 0 ? { sources: [...sources] } : {}), ...(limit !== undefined ? { limit } : {}) };
      const [words, found] = await Promise.all([wordsOf(deps.guidance), searchLore(deps.env.lore, at.scope, query, ctx.agent, ctx.signal)]);
      checkLoreAbort(ctx.signal);
      if (!Array.isArray(found)) return answer(words("lore_refused", found), true);
      const hits = found.slice(0, limit ?? deps.perCall);
      const fields = hits.map((hit) => ({ id: hit.id, title: hit.title, source: hit.source, snippet: hit.snippet, ...(hit.how === "meaning" ? { meaning: true as const } : {}) }));
      const data: JsonValue = { hits: fields };
      if (hits.length === 0) return { ...answer(words("none_found")), data };
      return { ...linesAnswer(fields.map((hit) => words("lore_hit", hit)), "\n"), data };
    },
  };
}
