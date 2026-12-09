// `archive_search` and `web_search`: each held only while the host offers a searcher for it; the
// host's other stores searched, and read by a hit's ref in full or as much as the call asks for; the
// web searched under the player's own setting for what acts outside. The stores and the web here are invented.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ApprovalsPort, JsonValue, Log, StoreItem, StoresPort, WebSearchCause, WebSearchPort } from "../../../src/contract";
import type { Fields } from "../../../src/files/api";
import type { LoopToolResult } from "../../../src/loop/types";
import { type Bench, bench, type Extra, LEAD, SIZES, textOf, turnGate } from "./support";

let b: Bench;
beforeAll(async () => {
  b = await bench();
});
afterAll(() => b.close());

const ITEMS: StoreItem[] = [
  { ref: "databank/tides", store: "databank", title: "Tide tables of Vell", text: "High water comes at the sixth bell; low water six hours on." },
  { ref: "memory/arc-3", store: "memory", title: "The bell arc", text: "Tamsin swore to raise the drowned bell before the harbor freezes." },
];

const STORES: StoresPort = {
  list: async () => [
    { name: "databank", line: "Fixture: files the player attached." },
    { name: "memory", line: "Fixture: what the chat application remembers." },
  ],
  search: async (_scope, query) =>
    ITEMS.filter((item) => (query.stores === undefined || query.stores.includes(item.store)) && item.text.toLowerCase().includes(query.text.toLowerCase()))
      .slice(0, query.limit)
      .map((item) => ({ ref: item.ref, title: item.title, snippet: item.text.slice(0, 40), how: "words" as const })),
  read: async (_scope, ref) => ITEMS.find((item) => item.ref === ref),
};

const WEB: WebSearchPort = {
  enabled: async () => true,
  search: async (_scope, query) => [{ ref: "https://example.org/bronze-bells", title: `Bronze bells and the sea (${query.text})`, snippet: "Bronze keeps for centuries under salt water.", how: "words" }],
};

describe("which of the two an agent can hold", () => {
  test("both are held whatever the host offers", () => {
    for (const tools of [b.tools(), b.tools({ env: { ...b.host, stores: STORES }, web: WEB })]) {
      const names = tools.map((tool) => tool.name);
      expect(names).toContain("web_search");
      expect(names).toContain("archive_search");
    }
  });

  test("off: the line and no search; switched on: the next call searches", async () => {
    let on = false;
    const asked: string[] = [];
    const web: WebSearchPort = { enabled: async () => on, search: async (scope, query) => (asked.push(query.text), WEB.search(scope, query)) };
    const off = await b.call("web_search", { query: "bells" }, { extra: { web } });
    const none = await b.call("web_search", { query: "bells" }, { extra: {} });
    on = true;
    const searched = textOf(await b.call("web_search", { query: "bells" }, { extra: { web } }));
    expect([off.error, none.error]).toEqual([true, true]);
    expect(textOf(off)).toContain("Web search is off");
    expect(asked).toEqual(["bells"]);
    expect(searched).toContain("https://example.org/bronze-bells");
  });
});

describe("archive_search", () => {
  const extra = (): Extra => ({ env: { ...b.host, stores: STORES } });

  test("finds what the host's other stores hold by its words, and a hit's ref reads it in full", async () => {
    const found = textOf(await b.call("archive_search", { query: "drowned bell" }, { extra: extra() }));
    const read = textOf(await b.call("archive_search", { ref: "memory/arc-3" }, { extra: extra() }));

    expect(found).toContain("memory/arc-3");
    expect(found).not.toContain("databank/tides");
    expect(read).toContain(ITEMS[1]!.text);
    expect(read).toContain(ITEMS[1]!.title);
  });

  test("searches only the stores named, and a store the host does not have is said with the ones it has", async () => {
    const only = textOf(await b.call("archive_search", { query: "bell", stores: ["databank"] }, { extra: extra() }));
    const unknown = await b.call("archive_search", { query: "bell", stores: ["diary"] }, { extra: extra() });

    expect(only).toContain("databank/tides");
    expect(only).not.toContain("memory/arc-3");
    expect(unknown.error).toBe(true);
    expect(textOf(unknown)).toContain("diary");
    expect(textOf(unknown)).toContain("databank, memory");
  });

  test("a ref with nothing behind it is said, not thrown", async () => {
    const result = await b.call("archive_search", { ref: "memory/arc-99" }, { extra: extra() });

    expect(result.error).toBe(true);
    expect(textOf(result)).toContain("memory/arc-99");
  });

  test("a ref reads as much as the call asks for: the whole when it asks for nothing, a part by lines, or the first line for a gist, each said with how much it is of how much", async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `Ledger line ${i + 1}: a barrel of salt cod goes to the winter store.`);
    const ledger: StoreItem = { ref: "databank/ledger", store: "databank", title: "The harbor ledger", text: lines.join("\n") };
    const stores: StoresPort = { ...STORES, read: async (scope, ref) => (ref === ledger.ref ? ledger : STORES.read(scope, ref)) };
    const read = async (ref: string, how: Record<string, string | number> = {}): Promise<string> => textOf(await b.call("archive_search", { ref, ...how }, { extra: { env: { ...b.host, stores } } }));
    const notices = await b.guidance.part("tool-notices");
    const worded = (name: string, fields: Fields): string => {
      const said = notices?.format === "lines" ? notices.line(name, fields) : undefined;
      if (said === undefined || said === "") throw new Error(`The tool answers' file has no line ${name}.`);
      return said;
    };
    const size = Math.ceil(ledger.text.length / SIZES.charsPerToken);
    const head = "The harbor ledger (databank, databank/ledger)";

    expect(await read(ledger.ref)).toBe(`${head}\n${ledger.text}`);
    expect(await read(ledger.ref, { how: "whole" })).toBe(`${head}\n${ledger.text}`);
    expect(await read(ledger.ref, { how: "gist" })).toBe([head, lines[0], worded("pull_no_gist", { tool: "archive_search", lines: 12, tokens: size })].join("\n"));
    const shown = lines.slice(2, 5).join("\n");
    expect(await read(ledger.ref, { how: "part", start: 3, end: 5 })).toBe([head, shown, worded("pull_part", { tool: "archive_search", from: 3, to: 5, lines: 12, shown: Math.ceil(shown.length / SIZES.charsPerToken), tokens: size })].join("\n"));
    // A part that is all of it is it; lines past its end are none, and the line says how long it is.
    expect(await read(ledger.ref, { how: "part", start: 1, end: 12 })).toBe(`${head}\n${ledger.text}`);
    expect(await read(ledger.ref, { how: "part", start: 40 })).toBe([head, worded("pull_past", { tool: "archive_search", lines: 12, tokens: size })].join("\n"));
    // A thing of one line has no shorter form: its gist is the thing.
    expect(await read(ITEMS[1]!.ref, { how: "gist" })).toBe(await read(ITEMS[1]!.ref));
  });
});

describe("web_search", () => {
  test("gives the pages the host's web searcher found, each with its address", async () => {
    const answer = textOf(await b.call("web_search", { query: "bronze bell salt water" }, { extra: { web: WEB } }));

    expect(answer).toContain("https://example.org/bronze-bells");
    expect(answer).toContain("Bronze bells and the sea (bronze bell salt water)");
  });

  test("it acts outside, so a player who allows nothing outside gets it refused before it runs", async () => {
    const lanes: string[] = [];
    const approvals: ApprovalsPort = {
      permission: async (_scope, lane) => {
        lanes.push(lane);
        return lane === "external" ? "never" : "auto";
      },
      asked: async () => ({ go: true }),
      settled: async () => undefined,
    };
    const gate = await turnGate(b, { approvals, tools: b.tools({ web: WEB }) });

    const before = await gate.before({ agent: LEAD, callId: "call-web", tool: "web_search", args: { query: "bells" } }, new AbortController().signal);

    expect(lanes).toEqual(["external"]);
    expect(before.refuse?.error).toBe(true);
  });

  describe("when the search fails", () => {
    // The line `web_failed` as shipped, around the words of each cause.
    const FAILED = (cause: string): string => `The web search found nothing, because the provider did not answer it: ${cause}. This is not for you to mend, and asking again will not change it: go on with what you have, and say in your answer that the web could not be searched and why, so that the user can set the provider right.`;

    /** A call of `web_search` over a searcher that fails with `thrown`, with what the host's log was told. */
    async function failing(thrown: unknown): Promise<{ answer: LoopToolResult; told: { level: string; message: string; fields?: Record<string, JsonValue> }[] }> {
      const told: { level: string; message: string; fields?: Record<string, JsonValue> }[] = [];
      const tell = (level: string) => (message: string, fields?: Record<string, JsonValue>) => void told.push({ level, message, ...(fields !== undefined ? { fields } : {}) });
      const log: Log = { debug: tell("debug"), info: tell("info"), warn: tell("warn"), error: tell("error") };
      const web: WebSearchPort = {
        enabled: async () => true,
        search: async () => {
          throw thrown;
        },
      };
      return { answer: await b.call("web_search", { query: "bells" }, { extra: { web, env: { ...b.host, log } } }), told };
    }

    const named = (cause: WebSearchCause): Error => new Error("The searcher failed.", { cause });

    test("each cause the host names is answered in its own words of the line, as an error, and told to the host's log at warn with its numbers and words", async () => {
      const cases: [WebSearchCause, string, Record<string, JsonValue>][] = [
        [{ kind: "status", status: 503 }, "it answered 503", { cause: "status", status: 503 }],
        [{ kind: "page" }, "it answered with a web page where results were asked for", { cause: "page" }],
        [{ kind: "late", seconds: 30 }, "it gave no answer within 30 seconds", { cause: "late", seconds: 30 }],
        [{ kind: "unreachable" }, "it could not be reached", { cause: "unreachable" }],
        [{ kind: "moved" }, "it sent the search to another address, which is not followed", { cause: "moved" }],
        [{ kind: "other", words: "the search service has closed its doors" }, "the search service has closed its doors", { cause: "other", words: "the search service has closed its doors" }],
      ];
      for (const [cause, said, logged] of cases) {
        const { answer, told } = await failing(named(cause));

        expect(textOf(answer), cause.kind).toBe(FAILED(said));
        expect(answer.error, cause.kind).toBe(true);
        expect(told, cause.kind).toEqual([{ level: "warn", message: "A web search was not answered.", fields: { tool: "web_search", agent: "lead", ...logged } }]);
      }
    });

    test("an error with no cause, one whose cause is no cause of the contract's, and a thing thrown that is no error are all `other`, in the error's own message, or its name where it has none", async () => {
      const cases: [unknown, string][] = [
        [new Error("The search service answered nonsense."), "The search service answered nonsense."],
        [new Error("The searcher failed.", { cause: { kind: "status" } }), "The searcher failed."],
        [new Error("The searcher failed.", { cause: { kind: "tomorrow", words: "never" } }), "The searcher failed."],
        [new Error("The searcher failed.", { cause: "late" }), "The searcher failed."],
        [new Error("  "), "Error"],
        [new RangeError(""), "RangeError"],
        ["The searcher was thrown out.", "The searcher was thrown out."],
      ];
      for (const [thrown, words] of cases) {
        const { answer, told } = await failing(thrown);

        expect(textOf(answer), words).toBe(FAILED(words));
        expect(answer.error, words).toBe(true);
        expect(told, words).toEqual([{ level: "warn", message: "A web search was not answered.", fields: { tool: "web_search", agent: "lead", cause: "other", words } }]);
      }
    });

    test("a search that is answered tells the log nothing", async () => {
      const told: string[] = [];
      const log: Log = { debug: (m) => void told.push(m), info: (m) => void told.push(m), warn: (m) => void told.push(m), error: (m) => void told.push(m) };
      const answer = textOf(await b.call("web_search", { query: "bells" }, { extra: { web: WEB, env: { ...b.host, log } } }));

      expect(answer).toContain("https://example.org/bronze-bells");
      expect(told).toEqual([]);
    });
  });
});
