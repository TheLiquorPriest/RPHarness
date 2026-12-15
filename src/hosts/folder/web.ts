// The folder host's web searcher (§6.8 `web_search`): off until the host's config names an address
// that answers a search, `host/config.json` `{ "web": { "address": "https://search.example/api" } }`.
// A search asks `<address>?q=<words>&limit=<n>` and reads a JSON list of `{ "url", "title",
// "snippet" }`; nothing else leaves the machine, and no redirect is followed. A search that fails
// rejects with an error whose `cause` names why (`WebSearchCause`).

import { join } from "node:path";
import { sleep } from "@earendil-works/chord";
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal, withCancel } from "@earendil-works/chord/context";
import type { SearchHit, WebSearchCause, WebSearchPort } from "../../contract/index";
import { isRecord } from "../../contract/json";
import { REDIRECT_REFUSED } from "../../model/words";
import { hostLimits } from "./config";
import { readJson } from "./disk";
import type { Site } from "./site";

/** How long the searcher is waited for before the search is `late`. */
const WAIT_MS = 30_000;

/** The address the host's config names for web searches, if it names one. */
async function addressOf(site: Site): Promise<string | undefined> {
  const raw: unknown = await readJson(site.disk, join(site.host, "config.json")).catch(() => undefined);
  const web = isRecord(raw) && isRecord(raw.web) ? raw.web : undefined;
  return typeof web?.address === "string" && web.address.trim() !== "" ? web.address.trim() : undefined;
}

/** Only the adapter's own failures pass through. A transport's cause may contain private fields. */
class WebFailure extends Error {
  constructor(cause: WebSearchCause) {
    super(`The web search failed: ${JSON.stringify(cause)}`, { cause });
  }
}

/** Why a search that got no answer did not: the wait ran out, a redirect was met and not followed, or no server was reached. */
function unanswered(error: unknown, waitMs: number): WebSearchCause {
  if (error instanceof Error && error.name === "TimeoutError") return { kind: "late", seconds: waitMs / 1000 };
  const said = error instanceof Error ? `${error.name} ${error.message} ${"code" in error ? String(error.code) : ""}` : String(error);
  return REDIRECT_REFUSED.test(said) ? { kind: "moved" } : { kind: "unreachable" };
}

/** Cancelling fetch alone need not interrupt a pending read on a host-provided stream.
 * Cancel the reader itself, without forwarding the caller's reason or waiting on the source. */
async function readResults(body: ReadableStream<Uint8Array>, signal: AbortSignal, remaining: number): Promise<unknown> {
  const reader = body.getReader();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const decoder = new TextDecoder();
    let text = "";
    // Empty chunks can occur between bytes. Bound those reads separately so a source
    // cannot keep the reader busy indefinitely without using any of its byte budget.
    let emptyReads = remaining;
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(text + decoder.decode());
      if (value.byteLength === 0) emptyReads--;
      if (emptyReads < 0 || value.byteLength > remaining) {
        stop();
        throw new SyntaxError();
      }
      remaining -= value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", stop);
    reader.releaseLock();
  }
}

function discard(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

export function folderWeb(site: Site, waitMs = WAIT_MS): WebSearchPort {
  return {
    async enabled(scope) {
      site.check(scope);
      const address = await addressOf(site);
      return address !== undefined && webAddress(address) !== undefined;
    },

    async search(scope, { text, limit: asked, signal: stop, maxBytes: budget }) {
      site.check(scope);
      if (stop?.aborted) throw new WebFailure({ kind: "unreachable" });
      if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < 1)) throw new WebFailure({ kind: "page" });
      const limits = await hostLimits(site);
      const address = await addressOf(site);
      if (stop?.aborted) throw new WebFailure({ kind: "unreachable" });
      if (address === undefined) return [];
      const maxBytes = Math.min(budget ?? limits.answerMax, limits.answerMax);
      const limit = asked ?? limits.searchHits;
      const url = webAddress(address);
      if (!url) {
        throw new WebFailure({ kind: "other", words: "The web search address in the host's configuration is not a web address." });
      }
      url.searchParams.set("q", text);
      url.searchParams.set("limit", String(limit));
      const timer = withCancel(BACKGROUND_CONTEXT);
      const deadline = new AbortController();
      void sleep(waitMs, timer.context).then(() => deadline.abort(), () => {});
      const caller = stop ? withAbortSignal(stop, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
      const context = withAbortSignal(deadline.signal, caller);
      const signal = context.abortSignal!;
      try {
        const pending = fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal });
        const response = await awaitWithContext(pending, context).catch((error) => {
          // A transport can finish handing off the response after its caller stopped.
          if (signal.aborted) void pending.then(discard, () => {});
          throw error;
        });
        if (signal.aborted || response.redirected || !response.ok) {
          discard(response);
          signal.throwIfAborted();
          const { status } = response;
          if (response.redirected || (status >= 300 && status < 400)) throw new WebFailure({ kind: "moved" });
          if (!Number.isInteger(status) || status < 100 || status > 599) throw new WebFailure({ kind: "unreachable" });
          throw new WebFailure({ kind: "status", status });
        }
        if (!response.body) throw new SyntaxError();
        const body = await readResults(response.body, signal, maxBytes);
        signal.throwIfAborted();
        const list = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.results) ? body.results : [];
        return list.slice(0, limit).flatMap((r): SearchHit[] => (isRecord(r) && typeof r.url === "string" ? [{ ref: r.url, title: typeof r.title === "string" ? r.title : r.url, snippet: typeof r.snippet === "string" ? r.snippet : "", how: "words" }] : []));
      } catch (error) {
        if (stop?.aborted) throw new WebFailure({ kind: "unreachable" });
        if (deadline.signal.aborted) throw new WebFailure({ kind: "late", seconds: waitMs / 1000 });
        if (error instanceof SyntaxError) throw new WebFailure({ kind: "page" });
        if (error instanceof WebFailure) throw error;
        throw new WebFailure(unanswered(error, waitMs));
      } finally {
        timer.cancel();
      }
    },
  };
}

function webAddress(address: string): URL | undefined {
  const url = URL.parse(address);
  if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url;
  return;
}
