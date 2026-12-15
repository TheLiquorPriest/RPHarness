// `archive_search` and `web_search` (§6.8), made for every host. `archive_search` searches the chat's
// earlier sessions, which RPH keeps itself (sessions.ts), and whatever other stores the host has
// (databanks, the chat application's memory, summaries), each hit under its store's name; a hit's
// ref reads it, in full or as much of it as the call asks for (its first line for a gist, a part of
// it by lines; plan 3.2 §7.1). `web_search` asks the host at each call whether a web search provider is on:
// while none is, or the host has no web searcher, it answers so and nothing leaves the machine. A search
// that fails is answered with its cause (`WebSearchCause`, the `cause` of the error the host's searcher
// rejects with; an error with none is `other`, with its message) in the words of `web_failed`, and the
// host's log is told the same cause. For §4.91 calls with authenticated admission only
// structured causes cross the host boundary, never raw failure text.
// One call takes at most the user's `tools.perCall` hits.
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { JsonValue, OutsideRequest, SearchHit, StoreInfo, StoreItem, StoresPort, WebSearchCause, WebSearchPort } from "../../contract";
import { isRecord } from "../../contract/json";
import type { LoopToolResult } from "../../loop/types";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool, text, whole, type Words } from "../kit";
import { firstLine, gistLine, partLine, partWithLine, type Pull, PULL_PROPERTIES, pullOf, type PullSizes } from "../pull";
import { type BaseToolsDeps, heldLimit, inChat, linesAnswer, noticesOf, shown, textsOf, wordsOf } from "./deps";
import { SessionsStore } from "./sessions";
import { outsideCall } from "./outside";

/** A hit of a store or of the web as its line names it: `meaning` where it was found by meaning rather than by its words. */
const HIT = DATA.object({ ref: DATA.string, title: DATA.string, snippet: DATA.string, store: DATA.string, meaning: DATA.boolean }, ["ref", "title", "snippet"]);

/** What `web_search` gives a program: its hits. */
const WEB_DATA = DATA.object({ hits: DATA.list(HIT) }, ["hits"]);

/** What `archive_search` gives a program: its hits, or the thing a ref read, as its answer lays it out (`text`). */
const ARCHIVE_DATA = { oneOf: [DATA.object({ hits: DATA.list(HIT) }, ["hits"]), DATA.object({ item: DATA.object({ ref: DATA.string, store: DATA.string, title: DATA.string, text: DATA.string }, ["ref", "store", "title", "text"]) }, ["item"])] };

/** Hits, one line each by `line`, or the line for none; the hits as a program reads them beside. */
function hitsAnswer(words: Words, line: string, hits: readonly (SearchHit & { store?: string })[]): LoopToolResult {
  const data: JsonValue = { hits: hits.map((hit) => ({ ref: hit.ref, title: hit.title, snippet: hit.snippet, ...(hit.store !== undefined ? { store: hit.store } : {}), ...(hit.how === "meaning" ? { meaning: true } : {}) })) };
  if (hits.length === 0) return { ...answer(words("none_found")), data };
  return {
    ...linesAnswer(
      hits.map((hit) => words(line, { ref: hit.ref, title: hit.title, snippet: hit.snippet, ...(hit.store !== undefined ? { store: hit.store } : {}), ...(hit.how === "meaning" ? { meaning: true } : {}) })),
      "\n",
    ),
    data,
  };
}

/** Lists taken in turn, one hit from each while any has one left, so no store's hits crowd out another's. */
function inTurn<T>(lists: readonly (readonly T[])[], most: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < most && lists.some((list) => i < list.length); i++) {
    for (const list of lists) if (i < list.length && out.length < most) out.push(list[i]!);
  }
  return out;
}

/**
 * A thing read by its ref, under its head: its text in full; a part of it by lines; or, for a gist,
 * its first line, since no store keeps a shorter form of a thing. What is not the whole ends with the
 * line that says how much it is of how much.
 */
function laid(words: Words, notices: Words, item: StoreItem, pull: Pull, sizes: PullSizes): string {
  const head = words("archive_item", { ref: item.ref, store: item.store, title: item.title });
  // A part is held with its line and the item's head to the part's size.
  const fitted = pull.how === "part" ? partWithLine(item.text, pull, sizes, (cut) => partLine(notices, "archive_search", cut, item.text.length, sizes), (head?.length ?? 0) + 1) : undefined;
  const part = fitted !== undefined ? fitted.part : pull.how === "gist" ? firstLine(item.text) : undefined;
  const note = part === undefined ? undefined : fitted !== undefined ? fitted.note : part.lines > 1 ? gistLine(notices, "archive_search", false, part.lines, item.text.length, sizes) : undefined;
  // A part that is the whole text, or a gist of a text of one line, is the text as it is.
  if (part === undefined || note === undefined) return shown([head, item.text]).join("\n");
  return shown([head, part.text, note]).join("\n");
}

export function archiveSearch(deps: BaseToolsDeps, stores: StoresPort | undefined): OwnTool {
  const own = deps.texts.get("archive_search");
  return {
    name: "archive_search",
    family: "stores",
    tier: "read",
    // It searches the host's stores: run again after a crash cut it off, it does so again and changes nothing anyone keeps.
    replay: "safe",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ query: { type: "string" }, stores: { type: "array", items: { type: "string" } }, limit: { type: "integer", minimum: 1 }, ref: { type: "string" }, ...PULL_PROPERTIES }, [], own),
    dataSchema: ARCHIVE_DATA,
    async run(args, ctx) {
      const at = await inChat(deps.guidance, ctx, "archive_search");
      if ("answer" in at) return at.answer;
      const { scope } = at;
      const given = fieldsOf(args);
      const words = await wordsOf(deps.guidance);
      const sessions = new SessionsStore(deps.env.files, words, deps.keptSessions);
      const ref = text(given, "ref")?.trim() || undefined;
      if (ref !== undefined) {
        const item = (await sessions.read(scope, ref)) ?? (await stores?.read(scope, ref));
        if (item === undefined) return answer(words("no_item", { ref }), true);
        const read = laid(words, await noticesOf(deps.guidance), item, pullOf(given), deps.sizes(ctx.agent, "archive_search"));
        return { ...answer(read), data: { item: { ref: item.ref, store: item.store, title: item.title, text: read } } };
      }
      const query = text(given, "query")?.trim() || undefined;
      if (query === undefined) return answer(words("archive_needs"), true);
      const own = sessions.info();
      const theirs: StoreInfo[] = stores === undefined ? [] : (await stores.list(scope)).filter((store) => store.name !== own.name);
      const kept = [...theirs.map((store) => store.name), own.name];
      const named = [...new Set(textsOf(given["stores"]))];
      const unknown = named.find((name) => !kept.includes(name));
      if (unknown !== undefined) return answer(words("no_store", { name: unknown, stores: kept.join(", ") }), true);
      const asked = named.length > 0 ? named : kept;
      const limit = heldLimit(whole(given, "limit"), deps.perCall) ?? deps.perCall;
      // Each store searched apart, so each hit is under its store's name.
      const lists = await Promise.all(
        asked.map(async (name) => {
          const found = name === own.name ? await sessions.search(scope, query, limit) : await stores!.search(scope, { text: query, stores: [name], limit });
          return found.slice(0, limit).map((hit) => ({ ...hit, store: name }));
        }),
      );
      return hitsAnswer(words, "archive_hit", inTurn(lists, limit));
    },
  };
}

/** The cause a failed search names, if its error's `cause` is one of the contract's. */
function namedCause(error: Error): WebSearchCause | undefined {
  const cause: unknown = error.cause;
  if (!isRecord(cause)) return undefined;
  switch (cause.kind) {
    case "status":
      return typeof cause.status === "number" && Number.isInteger(cause.status) && cause.status >= 100 && cause.status <= 599 ? { kind: "status", status: cause.status } : undefined;
    case "late":
      return typeof cause.seconds === "number" && Number.isFinite(cause.seconds) && cause.seconds > 0 ? { kind: "late", seconds: cause.seconds } : undefined;
    case "other":
      return typeof cause.words === "string" && cause.words.trim() !== "" ? { kind: "other", words: cause.words } : undefined;
    case "page":
    case "unreachable":
    case "moved":
      return { kind: cause.kind };
    default:
      return undefined;
  }
}

/** Why a search failed: the cause its error names, else the error's message as `other`, or its name where it has none. */
function webCause(thrown: unknown): WebSearchCause {
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  return namedCause(error) ?? { kind: "other", words: error.message.trim() || error.name };
}

/** The fields of `web_failed` a cause fills: its own section's, and the number or words that section reads. */
function causeFields(cause: WebSearchCause): Record<string, JsonValue> {
  switch (cause.kind) {
    case "status":
      return { status: cause.status };
    case "late":
      return { late: true, seconds: cause.seconds };
    case "other":
      return { other: cause.words };
    case "page":
      return { page: true };
    case "unreachable":
      return { unreachable: true };
    case "moved":
      return { moved: true };
  }
}

export function webSearch(deps: BaseToolsDeps, web: WebSearchPort | undefined): OwnTool {
  const own = deps.texts.get("web_search");
  return {
    name: "web_search",
    family: "web",
    tier: "external",
    reading: true,
    description: own?.description ?? "",
    parameters: argumentsOf({ query: { type: "string" }, limit: { type: "integer", minimum: 1 } }, ["query"], own),
    dataSchema: WEB_DATA,
    async run(args, ctx) {
      const given = fieldsOf(args);
      const words = await wordsOf(deps.guidance);
      // Asked at each call, so a provider set between two turns of one session holds from the next call, the tool list unchanged.
      if (web === undefined) return answer(words("web_off"), true);
      const limit = heldLimit(whole(given, "limit"), deps.perCall);
      const search = async (request?: OutsideRequest, check?: () => Promise<void>) => {
        const signal = request?.signal ?? ctx.signal;
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        const failed = async () => answer((await noticesOf(deps.guidance))("failed", { tool: "web_search" }), true);
        const most = limit ?? deps.perCall;
        if (!Number.isSafeInteger(most) || most < 1) return failed();
        if (request && (deps.web !== web || typeof given["query"] !== "string" || (given["limit"] !== undefined && limit === undefined))) return failed();
        const count = request ? most : limit;
        const query = { text: text(given, "query") ?? "", ...(count !== undefined ? { limit: count } : {}) };
        // These belong to the operation, never to the serializable query or its cache key.
        Object.defineProperty(query, "signal", { value: signal });
        if (request) Object.defineProperty(query, "maxBytes", { value: request.maxBytes });
        try {
          signal.throwIfAborted();
          if (!await awaitWithContext(web.enabled(ctx.scope), context)) return answer(words("web_off"), true);
        } catch {
          return failed();
        }
        if (check) await check();
        if (request && deps.web !== web) return failed();
        let found: SearchHit[];
        try {
          signal.throwIfAborted();
          found = await awaitWithContext(web.search(ctx.scope, query), context);
        } catch (error) {
          if (signal.aborted) return failed();
          const cause = request ? error instanceof Error ? namedCause(error) : undefined : webCause(error);
          if (!cause || (request && cause.kind === "other")) return failed();
          const { kind, ...detail } = cause;
          deps.env.log.warn("A web search was not answered.", { tool: "web_search", agent: ctx.agent.id, cause: kind, ...detail });
          return answer(words("web_failed", causeFields(cause)), true);
        }
        if (signal.aborted) return failed();
        const hits = found.slice(0, most);
        if (request) {
          let remaining = request.maxBytes;
          for (const hit of hits) {
            for (const value of [hit.ref, hit.title, hit.snippet]) {
              if (typeof value !== "string" || value.length > remaining || (remaining -= Buffer.byteLength(value)) < 0) return failed();
            }
          }
        }
        return hitsAnswer(words, "web_hit", hits);
      };
      return deps.outside || ctx.admission ? outsideCall(deps, ctx, "web_search", args, undefined, search) : search();
    },
  };
}
