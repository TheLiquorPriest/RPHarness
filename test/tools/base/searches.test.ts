// `archive_search` and `web_search`: each held only while the host offers a searcher for it; the
// host's other stores searched, and read by a hit's ref in full or as much as the call asks for; the
// web searched under the player's own setting for what acts outside. The stores and the web here are invented.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { Shell } from "@earendil-works/pi-durable/env";
import type { ApprovalsPort, BashPort, JsonValue, Log, StoreItem, StoresPort, ToolAdmission, ToolCtx, WebFetchPort, WebSearchCause, WebSearchPort } from "../../../src/contract";
import { machineEnv } from "../../../src/hosts/disk";
import { DEFAULT_SETTINGS } from "../../../src/harness/settings";
import { request, stage } from "../../harness/support";
import { LEAD_FILE } from "../../lead-file";
import { toolUse } from "../../../src/tools/search";
import { loadGuidance } from "../../../src/files";
import type { Fields } from "../../../src/files/api";
import type { LoopToolResult } from "../../../src/loop/types";
import { type Bench, bench, type Extra, LEAD, SCOPE, SIZES, textOf, turnGate } from "./support";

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

/** Invented checkpoint and grants, independent of the tool arguments. */
function admitted(): ToolCtx & { admission: ToolAdmission } {
  const path = { space: "book", epoch: "version", branch: "one" };
  const grant = { space: "book", kind: "grant", id: "access", rev: "1", digest: "fixture" };
  return {
    agent: LEAD, scope: SCOPE, run: "kit-run", callId: "call", signal: new AbortController().signal, onUpdate: () => { throw new Error(); },
    admission: {
      scope: { ...SCOPE, host: b.host.id, principal: "holder", generation: "gen", path, grant },
      op: "operation", invocation: "call", work: { assignment: "assignment", attempt: "first", run: "kit-run" },
      basis: { scope: path, sources: [], reads: [], contracts: [] }, intents: [], approvals: [], fences: [],
    },
  };
}

const fetchSwitch = { name: "web_fetch", kind: "http-tool", target: "https://pages.example" } as const;
const bashSwitch = { name: "bash", kind: "command-tool", target: "isolated-work" } as const;
const outside = {
  limits: { ...DEFAULT_SETTINGS, answerMax: 8 },
  authorize: async ({ admission, callId }: Parameters<NonNullable<Extra["outside"]>["authorize"]>[0]) => admission.invocation === callId && admission.scope.generation === "gen",
};
const switches = { state: async () => "on" as const };
const url = "https://pages.example/book";
const command = "fixture-input";

describe("outside tools", () => {
  test("active search requires both admission and current permission, including after the provider check", async () => {
    let calls = 0;
    let allowed = true;
    let revoke = false;
    const web: WebSearchPort = {
      async enabled() {
        if (revoke) allowed = false;
        return true;
      },
      async search(scope, query) {
        calls++;
        expect(scope).toEqual(SCOPE);
        expect(query).toEqual({ text: "page", limit: 1 });
        expect(query.signal?.aborted).toBe(false);
        expect(query.maxBytes).toBe(outside.limits.answerMax);
        expect(JSON.stringify(query)).toBe(JSON.stringify({ text: "page", limit: 1 }));
        return [{ ref: "a", title: "b", snippet: "c", how: "words" }, { ref: "d", title: "e", snippet: "f", how: "words" }];
      },
    };
    const approvals: ApprovalsPort = { ...b.host.approvals!, permission: async (_scope, lane) => allowed && lane === "external" ? "auto" : "never" };
    const env = { ...b.host, approvals };
    const run = (extra: Extra, ctx: ToolCtx) => b.tools({ env, web, perCall: 1, ...extra }).find((t) => t.name === "web_search")!.run({ query: "page" }, ctx);
    const ctx = admitted();
    expect((await run({}, ctx)).error).toBe(true);
    expect((await run({ outside }, { ...ctx, signal: AbortSignal.abort() })).error).toBe(true);
    expect((await run({ outside }, { ...ctx, admission: undefined })).error).toBe(true);
    expect((await run({ outside: { ...outside, authorize: async () => false } }, ctx)).error).toBe(true);
    revoke = true;
    expect((await run({ outside }, ctx)).error).toBe(true);
    expect(calls).toBe(0);
    revoke = false;
    allowed = true;
    expect((await run({ outside }, ctx)).data).toEqual({ hits: [{ ref: "a", title: "b", snippet: "c" }] });
    expect(calls).toBe(1);
  });

  test("admitted web_search rejects invalid causes and counts mixed Unicode without logging query data", async () => {
    const warnings: unknown[] = [];
    const log: Log = { ...b.host.log, warn: (...args) => { warnings.push(args); } };
    const run = (search: WebSearchPort["search"]) => b.tools({ outside, env: { ...b.host, log }, web: { enabled: async () => true, search } })
      .find((t) => t.name === "web_search")!.run({ query: "fixture-query", maxBytes: 1000, signal: "fixture-control" }, admitted());
    for (const cause of [
      ...[0, 99, 600, 404.1, Infinity, NaN].map((status) => ({ kind: "status", status })),
      ...[-1, 0, NaN, Infinity].map((seconds) => ({ kind: "late", seconds })),
      { kind: "other", words: "fixture-control" },
    ]) {
      const answer = await run(async () => { throw new Error("fixture-query", { cause }); });
      expect(answer.error).toBe(true);
      expect(JSON.stringify(answer)).not.toContain("fixture-");
    }
    expect(warnings).toEqual([]);
    const answer = await run(async () => { throw new Error("fixture-query", { cause: { kind: "status", status: 503, details: "fixture-control" } }); });
    expect(textOf(answer)).toContain("503");
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify([answer, warnings])).not.toContain("fixture-");
    const item = { ref: "a", title: "€", snippet: "🗺", how: "words" as const };
    expect((await run(async () => [item])).error).toBeUndefined();
    expect((await run(async () => [{ ...item, ref: "aa" }])).error).toBe(true);
  });

  test("web_search passes its own deadline and byte ceiling to the folder reader", async () => {
    const web = b.host.web!;
    const file = b.host.dir + "/host/config.json";
    const sent: string[] = [];
    let observed: AbortSignal | null | undefined;
    const cancelled = Promise.withResolvers<void>();
    const stub = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
      observed = init?.signal;
      sent.push(String(input));
      if (sent.length === 1) return Response.json([{ url: "a" }]);
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(Uint8Array.of(91)); },
        cancel() { cancelled.resolve(); },
      }));
    }, { preconnect: fetch.preconnect }));
    try {
      await Bun.write(file, JSON.stringify({ web: { address: url } }));
      const tool = b.tools({ web, perCall: 2, outside: { ...outside, limits: { ...outside.limits, httpTimeout: 100 } } }).find((t) => t.name === "web_search")!;
      const args = { query: "page", signal: "fixture", maxBytes: 1024 };
      // The returned hit would fit, but the wire JSON exceeds the operation's eight bytes.
      expect((await tool.run(args, admitted())).error).toBe(true);
      const answer = await tool.run(args, admitted());
      expect(answer.error).toBe(true);
      expect(answer.data).toBeUndefined();
      expect(JSON.stringify(answer)).not.toContain("fixture");
      expect(observed?.aborted).toBe(true);
      await cancelled.promise;
      expect(sent).toEqual([url + "?q=page&limit=2", url + "?q=page&limit=2"]);
    } finally {
      stub.mockRestore();
      await Bun.write(file, "{}");
    }
  });

  test("no implicit capability or grant, stale calls and rejected results reveal no input or host fields", async () => {
    let calls = 0;
    const webFetch: WebFetchPort = { switchable: fetchSwitch, fetch: async () => {
      calls++;
      throw new Error("fixture-attribute");
    } };
    const env = { ...b.host, webFetch, switches };
    const offered = (extra: Extra) => b.tools(extra).map((tool) => tool.name);
    expect(offered({ env })).not.toContain("web_fetch");
    expect(offered({ outside })).not.toContain("bash");
    expect(offered({ outside, env: { ...env, switches: undefined } })).not.toContain("web_fetch");
    expect(offered({ outside, env: { ...env, approvals: undefined } })).not.toContain("web_fetch");
    const ctx = admitted();
    const run = (extra: Extra, context: ToolCtx = ctx) => b.tools({ env, outside, ...extra }).find((t) => t.name === "web_fetch")!.run({ url }, context);
    for (const refusal of [
      await run({}, { ...ctx, admission: undefined }),
      await run({}, { ...ctx, admission: { ...ctx.admission, scope: { ...ctx.admission.scope, user: "other" } } }),
      await run({}, { ...ctx, callId: "other" }),
      await run({}, { ...ctx, agent: { ...LEAD, definition: "missing" } }),
      await run({ env: { ...env, switches: { state: async () => "waiting" } } }),
      await run({ env: { ...env, approvals: { ...b.host.approvals!, permission: async () => "never" } } }),
      await run({ env: { ...env, approvals: { ...b.host.approvals!, permission: async () => "confirm" } } }),
      await run({}, { ...ctx, signal: AbortSignal.abort() }),
    ]) expect(refusal.error).toBe(true);
    expect(calls).toBe(0);
    const failed = await run({});
    expect(calls).toBe(1);
    expect(failed.error).toBe(true);
    expect(JSON.stringify(failed)).not.toMatch(/pages\.example|fixture-attribute/);
  });

  test("only the approved destination runs, with the bound identity, byte limit and no redirect or unlisted output", async () => {
    const ctx = admitted();
    const seen: string[] = [];
    let status = 200;
    let text = "eight";
    const webFetch: WebFetchPort = { switchable: { ...fetchSwitch }, fetch: async (request, address) => {
      seen.push(address, request.op, request.scope.generation, request.agent.id, String(request.maxBytes), String(request.timeoutMs));
      return { status, text, truncated: true, attributes: "private" };
    } };
    const tool = b.tools({ outside, env: { ...b.host, webFetch, switches } }).find((t) => t.name === "web_fetch")!;
    expect(tool.switchable).toEqual(fetchSwitch);
    expect(tool.tier).toBe("external");
    expect(tool.replay).toBeUndefined();
    for (const bad of ["file:///book", "https://pages.example.other.example", "https://label@pages.example/book", "/relative"]) {
      expect((await tool.run({ url: bad }, ctx)).error).toBe(true);
    }
    expect(seen).toEqual([]);
    const result = await tool.run({ url }, ctx);
    expect(result.data).toEqual({ status, text, truncated: true });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(seen).toEqual([url, "operation", "gen", "lead", "8", String(DEFAULT_SETTINGS.httpTimeout)]);
    status = 302;
    expect((await tool.run({ url }, ctx)).error).toBe(true);
    expect(seen.length).toBe(12);
    status = 200;
    text = "€€€";
    expect((await tool.run({ url }, ctx)).error).toBe(true);
    webFetch.switchable.target += "/changed";
    expect((await tool.run({ url }, ctx)).error).toBe(true);
    expect(seen.length).toBe(18);
  });

  test("nested tool_use rechecks permission after discovery and stops a pending transport", async () => {
    let calls = 0;
    let permit = true;
    const stop = new AbortController();
    let observed: AbortSignal | undefined;
    const webFetch: WebFetchPort = { switchable: fetchSwitch, fetch: async (request) => {
      observed = request.signal;
      calls++;
      stop.abort(new Error("fixture-attribute"));
      return { status: 200, text: "late", truncated: false };
    } };
    const tools = b.tools({ outside: { ...outside, authorize: async (call) => permit && call.admission.parent === "parent" }, env: { ...b.host, webFetch, switches } });
    const ctx = admitted();
    const use = toolUse({
      reach: {
        of: async () => ({ tools, fixed: [], outOfReach: [] }),
        run: (tool, args, call) => tool.run(args, { ...call, admission: { ...ctx.admission, parent: "parent" } }),
      },
      switches, guidance: b.guidance, notices: () => undefined, texts: new Map(),
      hits: DEFAULT_SETTINGS.searchHits, perCall: DEFAULT_SETTINGS.perCall, schemaShown: DEFAULT_SETTINGS.schemaShown,
    });
    const ask = () => use.run({ name: "web_fetch", args: { url } }, { ...ctx, signal: stop.signal });
    permit = false;
    expect((await ask()).error).toBe(true);
    expect(calls).toBe(0);
    permit = true;
    const stopped = await ask();
    expect(stopped.error).toBe(true);
    expect(JSON.stringify(stopped)).not.toMatch(/late|fixture-attribute/);
    expect(observed?.aborted).toBe(true);
    expect(calls).toBe(1);
  });

  test("Pi bash receives only the approved root and a bounded isolated shell, also in a chatless job", async () => {
    const ctx = admitted();
    const scope = { user: SCOPE.user, session: "job-session", chat: undefined, turn: undefined };
    const work = { ...ctx.admission.work, job: "job", session: scope.session };
    const job = { ...ctx, scope, agent: { ...ctx.agent, job: work.job }, admission: { ...ctx.admission, work, scope: { ...ctx.admission.scope, ...scope } } };
    const seen: unknown[] = [];
    const shell: Shell = {
      async exec(script, options, context) {
        seen.push(script, options?.cwd, options?.env, options?.inheritEnv, options?.spill, options?.timeout, options?.window?.maxBytes, context.abortSignal?.aborted);
        options?.onOutput?.("older€12345", context, { stream: "stdout" });
        return { ok: true, value: { exitCode: 0, spillPath: "fixture-attribute" } };
      },
      async cleanup() { throw new Error(); },
    };
    const bash: BashPort = { switchable: bashSwitch, restricted: async (request) => {
      seen.push(request.agent.job, request.scope.chat, request.timeoutMs, request.maxBytes);
      return { root: "/fixture", shell };
    } };
    const tool = b.tools({ outside, env: { ...b.host, bash, switches } }).find((t) => t.name === "bash")!;
    expect(tool.switchable).toEqual(bashSwitch);
    expect(tool.tier).toBe("external");
    expect(tool.replay).toBeUndefined();
    const invalid: JsonValue[] = [{ command, cwd: "/other" }, { command, env: {} }, { command, timeout: -1 }];
    for (const args of invalid) expect((await tool.run(args, job)).error).toBe(true);
    expect((await tool.run({ command }, { ...job, agent: LEAD })).error).toBe(true);
    expect(seen).toEqual([]);
    const result = await tool.run({ command, timeout: 1 }, job);
    expect(seen).toEqual(["job", undefined, 1000, 8, command, "/fixture", {}, false, undefined, 1, 8, false]);
    expect(result.data).toEqual({ output: "€12345", truncated: true, exitCode: 0 });
    expect(JSON.stringify(result)).not.toMatch(/fixture|spill|command/);
  });

  test("never falls back, checks again after restricted and strips failed command output", async () => {
    let runs = 0;
    let on = true;
    const shell: Shell = {
      async exec(_script, options, context) {
        runs++;
        options?.onOutput?.(command, context, { stream: "stderr" });
        return { ok: true, value: { exitCode: 7 } };
      },
      async cleanup() {},
    };
    const run = (restricted: BashPort["restricted"]) => {
      const bash = { switchable: bashSwitch, restricted };
      const tool = b.tools({ outside, env: { ...b.host, bash, switches: { state: async () => on ? "on" : "off" } } }).find((t) => t.name === "bash")!;
      return tool.run({ command }, admitted());
    };
    expect((await run(async () => undefined)).error).toBe(true);
    expect((await run(async () => ({ shell, root: "" }))).error).toBe(true);
    expect((await run(async () => ({ shell, root: "../other" }))).error).toBe(true);
    const machine = machineEnv();
    machine.exec = shell.exec;
    expect((await run(async () => ({ shell: machine, root: "/fixture" }))).error).toBe(true);
    expect((await run(async () => { on = false; return { shell, root: "/fixture" }; })).error).toBe(true);
    expect(runs).toBe(0);
    on = true;
    const result = await run(async () => ({ shell, root: "/fixture" }));
    expect(runs).toBe(1);
    expect(result.error).toBe(true);
    expect(JSON.stringify(result)).not.toContain(command);
    expect(result.data).toBeUndefined();
  });

  test("a stop reaches the Pi executor and discards partial output", async () => {
    const stop = new AbortController();
    let observed: AbortSignal | undefined;
    const shell: Shell = {
      async exec(_script, options, context) {
        observed = context.abortSignal;
        options?.onOutput?.(command, context, { stream: "stdout" });
        stop.abort(new Error("fixture-attribute"));
        return { ok: true, value: { exitCode: 0 } };
      },
      async cleanup() {},
    };
    const bash: BashPort = { switchable: bashSwitch, restricted: async () => ({ shell, root: "/fixture" }) };
    const tool = b.tools({ outside, env: { ...b.host, bash, switches } }).find((t) => t.name === "bash")!;
    const result = await tool.run({ command }, { ...admitted(), signal: stop.signal });
    expect(observed?.aborted).toBe(true);
    expect(result.error).toBe(true);
    expect(result.data).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/fixture-input|fixture-attribute/);
  });
});

test("the folder searcher takes a bounded body only from the configured HTTP address and refuses redirects", async () => {
  const web = b.host.web!;
  const config = (address: string, maxAnswerBytes: number) => Bun.write(b.host.dir + "/host/config.json", JSON.stringify({ web: { address }, tools: { maxAnswerBytes } }));
  const calls: string[] = [];
  let moved = false;
  const stub = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
    calls.push(String(input), String(init?.redirect));
    return moved ? new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }) : Response.json([{ url, title: "book", snippet: "ink" }]);
  }, { preconnect: fetch.preconnect }));
  try {
    await config("file:///invalid", 100);
    expect(await web.enabled(SCOPE)).toBe(false);
    expect(calls).toEqual([]);
    await config(url, 100);
    expect(await web.search(SCOPE, { text: "page", limit: 1 })).toEqual([{ ref: url, title: "book", snippet: "ink", how: "words" }]);
    expect(calls).toEqual([url + "?q=page&limit=1", "error"]);
    await config(url, 8);
    await expect(web.search(SCOPE, { text: "page" })).rejects.toMatchObject({ cause: { kind: "page" } });
    moved = true;
    await expect(web.search(SCOPE, { text: "page" })).rejects.toMatchObject({ cause: { kind: "moved" } });
    expect(calls).toHaveLength(6);
  } finally {
    stub.mockRestore();
    await Bun.write(b.host.dir + "/host/config.json", "{}");
  }
});

test("a deadline aborts the pending port and an admitted search rejects unstructured failure attributes", async () => {
  let signal: AbortSignal | undefined;
  const webFetch: WebFetchPort = { switchable: fetchSwitch, async fetch(request) {
    signal = request.signal;
    await new Promise<void>((resolve) => signal!.addEventListener("abort", () => resolve(), { once: true }));
    return { status: 200, text: "late", truncated: false };
  } };
  const env = { ...b.host, webFetch, switches };
  const tools = b.tools({ outside: { ...outside, limits: { ...outside.limits, httpTimeout: 100 } }, env });
  const stopped = await tools.find((t) => t.name === "web_fetch")!.run({ url }, admitted());
  expect(stopped.error).toBe(true);
  expect(signal?.aborted).toBe(true);
  expect(stopped.data).toBeUndefined();
  const web = { ...WEB, search: async () => { throw new Error("fixture-attribute"); } };
  const result = await b.tools({ env, web, outside }).find((t) => t.name === "web_search")!.run({ query: "page" }, admitted());
  expect(result.error).toBe(true);
  expect(JSON.stringify(result)).not.toContain("fixture-attribute");
});

for (const durable of [true, false]) {
  test(`Pi Code Mode rechecks the external switch on each nested fetch (${durable ? "SQLite" : "memory"})`, async () => {
    let calls = 0;
    let enabled = true;
    const webFetch: WebFetchPort = { switchable: fetchSwitch, async fetch() {
      calls++;
      enabled = false;
      return { status: 200, text: "ink", truncated: false };
    } };
    const registry = { state: async (_user: string, thing: { kind: string }) => thing.kind === "code-mode" || enabled ? "on" as const : "off" as const };
    // Supply the run checkpoint at the fixture's tool boundary until the shared runner supplies it.
    const code = 'const read = () => tools.web_fetch({url: "https://pages.example/book"}); text((await read()).text); await read();';
    const s = await stage({
      durable, switches: registry,
      files: { ".agents/lead.md": LEAD_FILE.replace("web_search,", "codemode, web_fetch,") },
      around: (env) => ({ ...env, tools: { async all(scope) {
        const guidance = loadGuidance(env.files, scope);
        const tool = b.tools({ outside, guidance, env: { ...env, webFetch } }).find((t) => t.name === "web_fetch")!;
        return [{ ...tool, run: (args: JsonValue, ctx: ToolCtx) => {
          const base = admitted().admission;
          const admission = { ...base, invocation: ctx.callId, parent: "script", op: ctx.callId, scope: { ...base.scope, ...ctx.scope }, work: { ...base.work, run: ctx.run } };
          return tool.run(args, { ...ctx, admission });
        } }];
      } } }),
      answers: [
        { pieces: [{ call: "codemode", args: { code }, id: "script" }] }, { pieces: [{ text: "<reply>1</reply>" }] },
        { pieces: [{ call: "codemode", args: { code }, id: "second" }] }, { pieces: [{ text: "<reply>2</reply>" }] },
      ],
    });
    try {
      await s.turn(request("t1", { lead: "lead" }));
      expect(calls).toBe(1);
      const nested = s.trace.of("tool_ended").filter((record) => record.event.tool === "web_fetch");
      expect(nested.map((record) => record.event.result.error === true)).toEqual([false, true]);
      if (durable) await s.restart(true);
      await s.turn(request("t2", { lead: "lead" }));
      const attempts = s.trace.of("tool_ended").filter((record) => record.event.tool === "codemode");
      expect(attempts.length).toBe(2);
      expect(calls).toBe(1);
    } finally {
      await s.close();
    }
  }, 30_000);
}
