// PLAN §§2–3,5 C1,7 W4. Pi Codemode owns QuickJS, the source grammar,
// value-depth guard and discovery. Pi Durable owns nested calls. Its stock
// renderer embeds English, so render results through the active guidance.
import { withAbortSignal } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import {
  CodemodeSandbox, CodemodeSourceError, parseCodemodeSource, type CodemodeResult,
  type CodemodeSandboxOptions, type CodemodeStoreWrites, type CodemodeTool,
} from "@earendil-works/pi-codemode";
import { searchCatalog } from "@earendil-works/pi-codemode/discovery";
import { defineDoc, defineExtension, defineTool, type JsonObject, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { DEFAULT_TOOL_SEARCH_LIMIT } from "@earendil-works/pi-durable/tool-search";
import { obj, str } from "@earendil-works/pi-schema";
import { guidanceText, type Fields, type TextProvider } from "../files/guidance-text.ts";
import { catalogOf } from "../files/search.ts";

export interface CodemodeOptions {
  text?: TextProvider;
  sandbox?: Omit<CodemodeSandboxOptions, "tools" | "globals">;
  maxOutputChars?: number;
  maxOutputTokens?: number;
  charsPerToken?: number;
  maxStoreValueChars?: number;
  maxStoreTotalChars?: number;
  failureFirst?: boolean;
  searchLimit?: number;
}

const Store = defineDoc<{ values: Record<string, JsonValue> }>({
  kind: "rph.codemode.store", version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
  checkpointWhen: () => true, initial: () => ({ values: {} }),
});
type Words = (line: string, fields?: Fields) => string;

function sourceError(error: CodemodeSourceError, words: Words) {
  const code = error.code ?? "badJson";
  const line = "source_" + code.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase());
  const number = error.message.match(/\d+$/)?.[0] ?? "";
  return words(line, {
    field: error.message.split(String.fromCharCode(96))[1] ?? "",
    line: number, most: number, error: code,
  });
}

function problem(run: Extract<CodemodeResult, { ok: false }>, words: Words) {
  const { message, kind } = run.error;
  let detail: string;
  switch (kind) {
    case "script": {
      // Pi C1 enforces MAX_VALUE_DEPTH in the prelude before serialization.
      const depth = /Value nested deeper than (\d+) levels/.exec(message);
      detail = words("script_error", { error: depth ? words("script_value_too_deep", { most: depth[1] }) : message });
      break;
    }
    case "timeout": detail = words("timed_out"); break;
    case "aborted": detail = words("aborted"); break;
    case "sandbox": detail = words("sandbox_failed"); break;
  }
  const calls = run.calls.map(c => c.name).join(", ");
  return detail + "\n" + (calls ? words("calls_before", { calls }) : words("no_calls"));
}

function mergeStore(values: Record<string, JsonValue>, writes: CodemodeStoreWrites, options: CodemodeOptions, words: Words) {
  const next = { ...values };
  for (const key of writes.delete) delete next[key];
  const hint = words("script_store_hint");
  for (const [key, value] of Object.entries(writes.set)) {
    const chars = JSON.stringify(value).length;
    const most = options.maxStoreValueChars;
    if (most !== undefined && chars > most)
      return words("script_store_value_too_large", { key, chars, most, hint });
    Object.defineProperty(next, key, { value: copyJson(value), enumerable: true, configurable: true, writable: true });
  }
  const most = options.maxStoreTotalChars;
  if (most !== undefined && JSON.stringify(next).length > most)
    return words("script_store_full", { most, hint });
  return next;
}

function render(run: CodemodeResult, options: CodemodeOptions, words: Words, elapsed: number,
  tokens?: number, storeError?: string, receipts?: readonly JsonValue[]): ToolExecutionResult {
  const error = run.ok ? storeError : problem(run, words);
  const header = words("header", { ok: error === undefined, seconds: elapsed / 1000 });
  const lines = run.output.flatMap(item => item.type === "text" ? [item.text] : []);
  if (run.ok && run.value !== undefined)
    lines.push(typeof run.value === "string" ? run.value : JSON.stringify(run.value));
  const body = header + lines.join("\n");
  const full = error === undefined ? body : options.failureFirst === false
    ? body + "\n" + error : error + "\n" + body;
  const factor = options.charsPerToken ?? 4;
  const budget = Math.max(0, Math.floor(Math.min(options.maxOutputChars ?? Infinity,
    Math.min(tokens ?? Infinity, options.maxOutputTokens ?? Infinity) * factor)));
  const truncated = full.length > budget;
  let text = full;
  if (truncated) {
    const notice = words("truncated", {
      head: "", tail: "", tokens: Math.ceil(full.length / factor), lines: full.split("\n").length,
      removed: Math.ceil((full.length - budget) / factor),
    });
    const suffix = notice.length < budget && (!error || error.length + notice.length <= budget) ? "\n" + notice : "";
    text = full.slice(0, budget - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
  }
  return {
    isError: error !== undefined,
    output: [{ type: "text", text }, ...run.output.filter(item => item.type === "image")],
    details: {
      truncated,
      calls: run.calls.map(call => ({ name: call.name, status: call.status })),
      ...(receipts?.length ? { receipts: [...receipts] } : {}),
    },
  };
}

export function createCodemodeExtension(options: CodemodeOptions = {}) {
  const text = options.text ?? guidanceText();
  const words: Words = (line, fields) => text.prompt("codemode-answers", fields, line);
  const tool = defineTool({
    name: "codemode", description: text.tool("codemode"), callers: ["model"],
    parameters: obj({ code: str() }), executionMode: "sequential",
    // execute() is not a deterministic replay loop. Never repeat an interrupted script.
    replay: "unsafe",
    async execute({ code }, api, ctx) {
      let source;
      try { source = parseCodemodeSource(code); }
      catch (error) {
        if (!(error instanceof CodemodeSourceError)) throw error;
        return { isError: true, details: { code: error.code ?? "source" },
          output: [{ type: "text", text: sourceError(error, words) }] };
      }
      const started = await api.memo("rph.codemode.started", api.now(), ctx);
      const agent = await api.agent(ctx);
      const catalog = catalogOf(agent.callable);
      const store = await api.snapshot(Store, api.conversationId, ctx);
      const search: CodemodeTool = {
        name: "searchTools", spread: true,
        execute(args) {
          const [query, limit = options.searchLimit ?? DEFAULT_TOOL_SEARCH_LIMIT] = args as unknown[];
          if (typeof query !== "string") throw new Error(words("search_expects_query"));
          if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
            throw new Error(words("search_bad_limit"));
          return searchCatalog(catalog, query, limit);
        },
      };
      let sequence = 0;
      const receipts: JsonValue[] = [];
      const tools: CodemodeTool[] = catalog.tools.map(descriptor => ({
        ...descriptor,
        async execute(args, { signal }) {
          if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args)))
            throw new Error(words("tool_failed", { tool: descriptor.name }));
          const nested = await api.executeTool(descriptor.name, (args ?? {}) as JsonObject,
            withAbortSignal(signal, ctx), { key: "call-" + ++sequence });
          if (nested.details && typeof nested.details === "object" && !Array.isArray(nested.details) && "receipt" in nested.details && nested.details.receipt !== undefined) {
            receipts.push(nested.details.receipt);
          }
          if (nested.isError && (!nested.structured || nested.structuredOutput === undefined)) {
            const detail = nested.diagnostics
              .filter(d => d.severity === "error")
              .map(d => d.message.trim())
              .filter(Boolean)
              .join("\n")
              || nested.diagnostics.map(d => d.message.trim()).filter(Boolean).join("\n");
            throw new Error(detail || words("tool_failed", { tool: descriptor.name }));
          }
          return nested.structuredOutput;
        },
      }));
      const sandbox = new CodemodeSandbox({
        timeoutMs: Infinity, ...options.sandbox, tools, globals: [search],
      });
      try {
        const run = await sandbox.execute(source.code, {
          store: store?.values, signal: ctx.abortSignal, timeoutMs: source.options.timeoutMs,
        });
        let storeError: string | undefined;
        if (run.ok && (run.storeWrites.delete.length || Object.keys(run.storeWrites.set).length)) {
          storeError = await api.commit(async tx => {
            const doc = await tx.doc(Store, api.conversationId);
            const next = mergeStore(doc.values, run.storeWrites, options, words);
            if (typeof next === "string") return next;
            doc.values = next;
          }, ctx);
        }
        return render(run, options, words, api.now() - started, source.options.maxOutputTokens, storeError, receipts);
      } finally { await sandbox.close(); }
    },
  });
  return defineExtension({ name: "rph.codemode", tools: [tool] });
}
