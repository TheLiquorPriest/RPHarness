// CONTRACT §§5.1–5.2. Pi Durable owns the nested tasks and rewindable
// store. Its stock renderer writes fixed prose and spills to disk, so the
// harness applies its own output and store budgets with layered guidance.
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import { CodemodeSourceError, parseCodemodeSource, type CodemodeResult,
  type CodemodeStoreWrites } from "@earendil-works/pi-codemode";
import { defineExtension, defineTool, type JsonObject, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { CodemodeStoreDoc, discoveryCatalog } from "@earendil-works/pi-durable/codemode";
import { obj, str } from "@earendil-works/pi-schema";
import { guidanceText, type TextProvider } from "../files/guidance-text.ts";
import { createToolAllowlistGuardExtension, seatTools } from "../files/search.ts";
import { begin, CodemodeRunDoc, executeScript, type Words } from "./replay.ts";
import type { SandboxOptions } from "./sandbox.ts";

export interface CodemodeOptions {
  text?: TextProvider;
  sandbox?: SandboxOptions;
  maxOutputChars?: number;
  maxOutputTokens?: number;
  charsPerToken?: number;
  maxStoreValueChars?: number;
  maxStoreTotalChars?: number;
  failureFirst?: boolean;
  searchLimit?: number;
}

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
  tokens: number | undefined, storeError: string | undefined, receipts: JsonValue[], replayedSteps: number, code?: string): ToolExecutionResult {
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
      truncated, replayedSteps, ...(code ? { code } : {}),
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
    replay: "safe",
    async execute({ code }, api, ctx) {
      let source;
      try { source = parseCodemodeSource(code); }
      catch (error) {
        if (!(error instanceof CodemodeSourceError)) throw error;
        return { isError: true, details: { code: error.code ?? "source" },
          output: [{ type: "text", text: sourceError(error, words) }] };
      }
      const { agent, allowed, forbiddenBinding } = await seatTools(api, ctx);
      const catalog = discoveryCatalog(agent);
      const visible = new Set(catalog.tools.map(t => t.namespace));
      const timeout = Math.min(options.sandbox?.timeoutMs ?? 30_000, source.options.timeoutMs ?? Infinity);
      const saved = await begin(api, ctx, code, catalog, timeout);
      if (saved.run.result) return saved.run.result;
      const { result: run, code: errorCode, receipts, replayedSteps } = await executeScript(saved, {
        api, ctx, words, code: source.code, allowed, forbiddenBinding,
        sandbox: options.sandbox, searchLimit: options.searchLimit,
        catalog: { ...catalog, namespaces: catalog.namespaces.filter(ns => visible.has(ns.name)) },
      });
      // A restart after this commit must return exactly this result, even
      // when the script read and changed the same store key.
      return api.commit(async tx => {
        const state = await tx.doc(CodemodeRunDoc, api.taskId);
        if (state.result) return copyJson(state.result) as JsonObject;
        let storeError: string | undefined;
        if (run.ok && (run.storeWrites.delete.length || Object.keys(run.storeWrites.set).length)) {
          const doc = await tx.doc(CodemodeStoreDoc, api.conversationId);
          const next = mergeStore(doc.values, run.storeWrites, options, words);
          if (typeof next === "string") storeError = next;
          else doc.values = next;
        }
        const result = render(run, options, words, api.now() - saved.run.startedAt,
          source.options.maxOutputTokens, storeError, receipts, replayedSteps, errorCode);
        state.result = copyJson(result, { omitUndefinedProperties: true }) as JsonObject;
        state.status = result.isError ? "failed" : "completed";
        return result;
      }, ctx);
    },
  });
  // Installed before workflow and approval hooks on the default worker.
  return defineExtension({ name: "rph.codemode", tools: [tool], hooks: createToolAllowlistGuardExtension().hooks });
}
