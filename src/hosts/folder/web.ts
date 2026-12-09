// The folder host's web searcher (§6.8 `web_search`): off until the host's config names an address
// that answers a search, `host/config.json` `{ "web": { "address": "https://search.example/api" } }`.
// A search asks `<address>?q=<words>&limit=<n>` and reads a JSON list of `{ "url", "title",
// "snippet" }`; nothing else leaves the machine, and no redirect is followed. A search that fails
// rejects with an error whose `cause` names why (`WebSearchCause`).

import { join } from "node:path";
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

/** The error a failed search rejects with: its `cause` is the contract's, which the harness passes on. Its message never holds the address. */
function failure(cause: WebSearchCause): Error {
  return new Error(`The web search failed: ${JSON.stringify(cause)}`, { cause });
}

/** Why a search that got no answer did not: the wait ran out, a redirect was met and not followed, or no server was reached. */
function unanswered(error: unknown, waitMs: number): WebSearchCause {
  if (error instanceof Error && error.name === "TimeoutError") return { kind: "late", seconds: waitMs / 1000 };
  const said = error instanceof Error ? `${error.name} ${error.message} ${"code" in error ? String(error.code) : ""}` : String(error);
  return REDIRECT_REFUSED.test(said) ? { kind: "moved" } : { kind: "unreachable" };
}

export function folderWeb(site: Site, waitMs = WAIT_MS): WebSearchPort {
  return {
    async enabled(scope) {
      site.serves(scope);
      return (await addressOf(site)) !== undefined;
    },

    async search(scope, query) {
      site.serves(scope);
      const address = await addressOf(site);
      if (address === undefined) return [];
      const limit = query.limit ?? (await hostLimits(site)).searchHits;
      let url: URL;
      try {
        url = new URL(address);
      } catch {
        throw failure({ kind: "other", words: "The web search address in the host's configuration is not a web address." });
      }
      url.searchParams.set("q", query.text);
      url.searchParams.set("limit", String(limit));
      let response: Response;
      try {
        response = await fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(waitMs) });
      } catch (error) {
        throw failure(unanswered(error, waitMs));
      }
      if (!response.ok) throw failure({ kind: "status", status: response.status });
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        // An answer that is no JSON is a page; one that stopped coming is one of the others.
        throw failure(error instanceof SyntaxError ? { kind: "page" } : unanswered(error, waitMs));
      }
      const list = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.results) ? body.results : [];
      return list.slice(0, limit).flatMap((r): SearchHit[] => (isRecord(r) && typeof r.url === "string" ? [{ ref: r.url, title: typeof r.title === "string" ? r.title : r.url, snippet: typeof r.snippet === "string" ? r.snippet : "", how: "words" }] : []));
    },
  };
}
