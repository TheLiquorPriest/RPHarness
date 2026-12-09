// What a provider receives (the wire), as a record a test holds a request to: each request as its
// server got it (address, method, headers, the body as its exact text), with what a request carries
// of the machine it runs on written as a name in angle brackets, so a record holds across machines
// and no byte of a body is passed over. `wire.test.ts` keeps its own copy of these, made before this
// file; `wire-failures.test.ts` holds the requests of failed calls to records made the same way.
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Records are written again, not read, when this is set: `RPH_WIRE_RECORD=1 bun test <file>`. */
export const RECORD = process.env.RPH_WIRE_RECORD === "1";

/** Pi Durable's own words for a compaction (its summarizer's instructions and transcript, its framing of a summary, its failures), none of which any request may carry (4.86). */
export const PI_WORDS: readonly string[] = [
  "You are a context summarization assistant",
  "Create a structured context checkpoint summary",
  "The conversation history before this point was compacted",
  "<summary>",
  "<conversation>",
  "Additional focus:",
  "[User]:",
  "[Assistant]:",
  "[Assistant tool calls]:",
  "[Tool result]:",
  "more characters truncated",
  "Summarization failed",
  "Summarization hit the token limit",
  "Summarization attempted to call a tool",
  "Summarization produced no text",
  "Compaction failed",
  "Compaction was interrupted",
  "Context overflow",
];

/** That no request carries any of Pi's own words for a compaction. */
export function holdsNoPiWords(requests: readonly Wired[]): void {
  for (const request of requests) for (const words of PI_WORDS) expect(request.body).not.toContain(words);
}

/** One request as its provider received it. */
export interface Wired {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Keeps a request as its server got it, its headers in order of name. */
export async function wired(input: string | URL | Request, init?: RequestInit): Promise<Wired> {
  const sent = new Request(input, init);
  const body = sent.method === "GET" ? "" : await sent.text();
  return { url: sent.url, method: sent.method, headers: Object.fromEntries([...sent.headers].sort(([a], [b]) => a.localeCompare(b))), body };
}

/** What a request may carry of the machine it runs on, by the name the record writes it as. */
const MACHINE: readonly [string, string][] = [
  ["<runtime-version>", process.versions.bun ?? ""],
  ["<node-version>", process.version],
  ["<node-version>", process.version.replace(/^v/, "")],
  ["<platform>", process.platform],
  ["<arch>", process.arch],
];

/** What of the machine a header's value names, written as its name: only within a header known to carry it, so no body byte is touched. */
const MACHINE_HEADERS: Readonly<Record<string, true>> = { "user-agent": true, "x-stainless-os": true, "x-stainless-arch": true, "x-stainless-runtime": true, "x-stainless-runtime-version": true, "x-goog-api-client": true };

/** The OS's name as the Stainless clients write it. */
const STAINLESS_OS: Readonly<Record<string, string>> = { darwin: "MacOS", linux: "Linux", win32: "Windows" };

/** A request as its record writes it. */
export function onRecord(request: Wired): Wired {
  const headers = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => {
      if (!Object.hasOwn(MACHINE_HEADERS, name)) return [name, value];
      let named = name === "x-stainless-os" ? value.replace(STAINLESS_OS[process.platform] ?? process.platform, "<os>") : value;
      for (const [label, actual] of MACHINE) if (actual !== "") named = named.split(actual).join(label);
      return [name, named];
    }),
  );
  return { ...request, headers };
}

/** Holds `requests` to the record `<folder>/<name>.json`, byte for byte; writes it instead where `RECORD` is set. No request may carry any of Pi's own words for a compaction. */
export async function heldToRecord(folder: string, name: string, requests: readonly Wired[]): Promise<void> {
  holdsNoPiWords(requests);
  const file = join(folder, `${name}.json`);
  if (RECORD) {
    await mkdir(folder, { recursive: true });
    await writeFile(file, `${JSON.stringify(requests, null, 2)}\n`, "utf8");
  }
  expect(existsSync(file)).toBe(true);
  const kept = JSON.parse(await readFile(file, "utf8")) as Wired[];
  expect(requests.length).toBe(kept.length);
  for (const [at, request] of requests.entries()) {
    const was = kept[at];
    expect(request.url).toBe(was?.url ?? "");
    expect(request.method).toBe(was?.method ?? "");
    expect(request.headers).toEqual(was?.headers ?? {});
    // The body as text, so that a byte that moved shows as well as one that changed.
    expect(request.body).toBe(was?.body ?? "");
  }
}
