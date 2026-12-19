// CONTRACT §5.1. pi-durable/codemode exports its store, but its private
// journal retains only delivery IDs for tools. RPH also needs the canonical
// intent, result, receipt and guidance-rendered errors. Use Pi's task docs,
// keyed nested calls and deterministic QuickJS start/idle/deliver protocol.
import { createHash, randomBytes } from "node:crypto";
import { copyJson } from "@earendil-works/chord/json";
import { toCodemodeIdentifier } from "@earendil-works/pi-codemode";
import { DISCOVERY_GLOBALS, discover, searchCatalog } from "@earendil-works/pi-codemode/discovery";
import { defineDoc } from "@earendil-works/pi-durable";
import { CODEMODE_MODULE_VERSION, CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode";
import { DEFAULT_TOOL_SEARCH_LIMIT } from "@earendil-works/pi-durable/tool-search";
import { TOOL_FORBIDDEN } from "../files/search.js";
import { approvalDigest } from "../room/gates.js";
import { workerSandbox } from "./sandbox.js";
const task = { version: 1, scope: "task", checkpointWhen: () => false };
export const CodemodeRunDoc = defineDoc({
    ...task, kind: "rph.codemode.run", initial: () => ({}),
});
export const CodemodeJournalDoc = defineDoc({
    ...task, kind: "rph.codemode.journal", initial: () => ({ issued: [], requests: [], entries: [] }),
});
// Import a pre-journal conversation's store once, including on an older fork.
// Retirement and the first Pi store snapshot share the start transaction.
const previousStore = defineDoc({
    kind: "rph.codemode.store", version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
    checkpointWhen: () => true, initial: () => ({ values: {} }),
});
export async function begin(api, ctx, code, catalog, timeout) {
    const codeHash = createHash("sha256").update(code).digest("hex");
    const { taskId, conversationId } = api;
    const previous = await api.snapshot(CodemodeStoreDoc, conversationId, ctx) ? undefined
        : await api.snapshot(previousStore, conversationId, ctx);
    const saved = await api.commit(async (tx) => {
        const run = await tx.doc(CodemodeRunDoc, taskId);
        if (!run.start) {
            const store = await tx.doc(CodemodeStoreDoc, conversationId);
            if (previous) {
                store.values = copyJson(previous.values);
                await tx.retireDoc(previousStore, conversationId);
            }
            const startedAt = api.now();
            const initial = {
                runId: taskId, codeHash, startedAt, status: "running",
                start: {
                    version: CODEMODE_MODULE_VERSION, seed: randomBytes(4).readUInt32LE(),
                    ...(Number.isFinite(timeout) ? { deadline: startedAt + timeout } : {}),
                    tools: catalog.tools.map(({ name, description }) => ({ name, jsName: toCodemodeIdentifier(name), description: description ?? "" })),
                    store: copyJson(store.values),
                },
            };
            Object.assign(run, initial);
        }
        const journal = await tx.doc(CodemodeJournalDoc, taskId);
        return { run: copyJson(run), journal: copyJson(journal) };
    }, ctx);
    return { ...saved, codeHash };
}
function lookup(call, catalog, words, searchLimit) {
    const args = Array.isArray(call.args) ? call.args : [];
    if (call.name !== "searchTools")
        return discover(catalog, call.name, args);
    const [query, options] = args;
    const limit = (typeof options === "object" ? options?.limit : options) ?? searchLimit ?? DEFAULT_TOOL_SEARCH_LIMIT;
    if (typeof query !== "string")
        throw new Error(words("search_expects_query"));
    if (!Number.isSafeInteger(limit) || limit < 1)
        throw new Error(words("search_bad_limit"));
    const namespace = options?.namespace;
    if (namespace !== undefined && typeof namespace !== "string")
        throw new Error(words("search_bad_namespace"));
    return searchCatalog(catalog, query, limit, namespace ? catalog.namespaces.filter(n => n.name === namespace) : undefined);
}
function answer(step, words) {
    const value = step.structuredOutput;
    if (!step.isError || (step.structured && value !== undefined))
        return { ok: true, value };
    const text = typeof value === "string" ? value : Array.isArray(value)
        ? value.flatMap(v => v && typeof v === "object" && "text" in v ? [v.text] : []).join("\n") : "";
    const errors = step.diagnostics.filter(d => d.severity === "error");
    const message = text || (errors.length ? errors : step.diagnostics).map(d => d.message).join("\n");
    return { ok: false, message: message || words("tool_failed", { tool: step.toolName }),
        ...(errors[0]?.code ? { properties: { code: errors[0].code } } : {}) };
}
function same(a, b) {
    return a.callSeq === b.callSeq && a.target === b.target && a.toolName === b.toolName && a.argsDigest === b.argsDigest;
}
export async function executeScript(saved, input) {
    const { api, ctx, words, catalog, allowed } = input;
    const { run, journal } = saved;
    const { start } = run;
    const receipts = [];
    let replayedSteps = 0;
    const failure = (code, message, prior) => ({
        result: { ok: false, error: { kind: "script", message },
            calls: prior?.calls ?? [], output: prior?.output ?? [] },
        code, receipts, replayedSteps,
    });
    if (run.codeHash !== saved.codeHash || run.runId !== api.taskId)
        return failure("replay_diverged", words("diverged", { detail: words("diverged_other", { id: api.taskId, call: saved.codeHash, was: run.codeHash }) }));
    if (start.version !== CODEMODE_MODULE_VERSION)
        return failure("replay_version", words("cannot_resume_version", { was: start.version, now: CODEMODE_MODULE_VERSION }));
    if (start.tools.some(t => !allowed(t.name)))
        return failure(TOOL_FORBIDDEN, TOOL_FORBIDDEN);
    const timeoutMs = start.deadline === undefined ? undefined : start.deadline - api.now();
    if (timeoutMs !== undefined && timeoutMs <= 0)
        return failure("timeout", start.fingerprint ? words("deadline_passed") : words("timed_out"));
    const worker = workerSandbox(input.sandbox);
    const controller = new AbortController();
    const signal = ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, controller.signal]) : controller.signal;
    const waiting = new Map();
    let batch = [];
    let fingerprint;
    let vm;
    let problem;
    let error;
    let delivery = journal.entries.length;
    let queue = Promise.resolve();
    const structuredErrors = new Set();
    // Keep commits and VM deliveries in the same order while allowing live
    // calls in a Promise.all to run concurrently.
    function serialize(action) {
        queue = queue.then(() => {
            if (!vm.finished && !signal.aborted)
                return action();
        }).catch(cause => { error = cause; controller.abort(); });
    }
    function diverge(line, fields) {
        problem = { code: "replay_diverged", message: words("diverged", { detail: words(line, fields) }) };
        controller.abort();
    }
    function deliver(seq, step) {
        if (step.receipt !== undefined)
            receipts.push(step.receipt);
        if (step.isError && step.structured && step.structuredOutput !== undefined)
            structuredErrors.add(step.callSeq);
        vm.deliver(seq, step.at, step.callSeq, answer(step, words));
    }
    async function live(call, intent) {
        const failed = (message) => ({ ...intent, at: api.now(), isError: true,
            structured: false, diagnostics: [{ severity: "error", message }] });
        if (call.target === "global") {
            try {
                const value = lookup(call, catalog, words, input.searchLimit);
                return { ...intent, at: api.now(), isError: false, structured: true, diagnostics: [],
                    ...(value === undefined ? {} : { structuredOutput: copyJson(value, { omitUndefinedProperties: true }) }) };
            }
            catch (cause) {
                return failed(cause instanceof Error ? cause.message : String(cause));
            }
        }
        if (!allowed(call.name))
            return failed(TOOL_FORBIDDEN);
        if (call.args !== undefined && (!call.args || typeof call.args !== "object" || Array.isArray(call.args)))
            return failed(words("tool_failed", { tool: call.name }));
        const nested = await api.executeTool(call.name, (call.args ?? {}), ctx, { key: "c" + call.id });
        const { details, structuredOutput } = nested;
        const receipt = details && typeof details === "object" && !Array.isArray(details) ? details.receipt : undefined;
        return { ...intent, at: api.now(), isError: nested.isError, structured: nested.structured === true,
            diagnostics: [...nested.diagnostics], ...(structuredOutput === undefined ? {} : { structuredOutput }),
            ...(receipt === undefined ? {} : { receipt }) };
    }
    function launch(call, intent) {
        void live(call, intent).then(step => serialize(async () => {
            await api.commit(async (tx) => {
                const doc = await tx.doc(CodemodeJournalDoc, api.taskId);
                doc.entries.push(step);
            }, ctx);
            if (!vm.finished)
                deliver(++delivery, step);
        }), cause => {
            if (!vm.finished) {
                error = cause;
                controller.abort();
            }
        });
    }
    async function idle(seq, issued, calls) {
        const count = journal.issued[seq];
        if (count !== undefined && count !== issued)
            return diverge(seq ? "diverged_count" : "diverged_first_count", { seq, made: issued, had: count });
        const requests = calls.map(call => ({
            callSeq: call.id, target: call.target, toolName: call.name,
            argsDigest: approvalDigest(call.name, call.args === undefined ? {} : call.args),
        }));
        for (const request of requests) {
            const prior = journal.requests[request.callSeq - 1];
            if (prior && !same(prior, request))
                return diverge("diverged_other", { id: request.callSeq, call: request.toolName + "/" + request.argsDigest,
                    was: prior.toolName + "/" + prior.argsDigest });
        }
        // Persist each drain's admissions before launching any of them. A key
        // without a delivered result can already own a running Pi nested task.
        if (count === undefined) {
            await api.commit(async (tx) => {
                if (seq === 0) {
                    const state = await tx.doc(CodemodeRunDoc, api.taskId);
                    if (state.start)
                        state.start.fingerprint = fingerprint;
                }
                const doc = await tx.doc(CodemodeJournalDoc, api.taskId);
                doc.issued.push(issued);
                for (const request of requests)
                    doc.requests.push(request);
            }, ctx);
            if (vm.finished || signal.aborted)
                return;
            for (const request of requests)
                journal.requests.push(request);
        }
        for (const call of calls)
            waiting.set(call.id, call);
        const recorded = journal.entries[seq];
        if (recorded) {
            const id = recorded.callSeq;
            if (!waiting.delete(id))
                return diverge("diverged_waits", { id });
            const request = journal.requests[id - 1];
            if (!same(request, recorded))
                return diverge("diverged_other", {
                    id, call: request.toolName + "/" + request.argsDigest, was: recorded.toolName + "/" + recorded.argsDigest,
                });
            if (recorded.target === "tool")
                replayedSteps++;
            deliver(seq + 1, recorded);
            return;
        }
        for (const call of waiting.values())
            launch(call, journal.requests[call.id - 1]);
        waiting.clear();
    }
    try {
        vm = worker.sandbox.start(input.code, {
            seed: start.seed, startedAt: run.startedAt, store: start.store, tools: start.tools, signal, timeoutMs,
            globals: DISCOVERY_GLOBALS.map(name => ({ name, spread: true })),
            onStarted(value) {
                fingerprint = value;
                if (input.sandbox?.maxInterruptOps !== undefined && value.endsWith("budget none")) {
                    problem = { code: "codemode_limits", message: words("sandbox_failed", { message: "maxInterruptOps" }) };
                    controller.abort();
                }
                else if (start.fingerprint && start.fingerprint !== value) {
                    problem = { code: "replay_sandbox", message: words("cannot_resume_sandbox", { was: start.fingerprint, now: value }) };
                    controller.abort();
                }
            },
            onCall(call) { batch.push(call); },
            onIdle(seq, issued) {
                const calls = batch;
                batch = [];
                serialize(() => idle(seq, issued, calls));
            },
        });
        const result = await vm.result;
        await queue;
        ctx.abortSignal?.throwIfAborted();
        if (error)
            throw error;
        // A structured error resolves to data in the script, while its trace
        // still reports the nested tool's actual status.
        if (structuredErrors.size) {
            let index = 0;
            for (const request of journal.requests) {
                if (request.target !== "tool")
                    continue;
                if (structuredErrors.has(request.callSeq))
                    result.calls[index].status = "error";
                index++;
            }
        }
        if (result.during && result.during.seq < journal.issued.length)
            diverge("diverged_ended_early", { seq: result.during.seq });
        if (problem !== undefined)
            return failure(problem.code, problem.message, result);
        // An omitted binding fails in Pi's frozen tools proxy before onCall.
        if (!result.ok && result.error.kind === "script") {
            const missing = /^tools\.(.+?) does not exist\./.exec(result.error.message)?.[1];
            if (result.error.message === TOOL_FORBIDDEN || (missing && input.forbiddenBinding(missing)))
                return failure(TOOL_FORBIDDEN, TOOL_FORBIDDEN, result);
        }
        return { result, code: undefined, receipts, replayedSteps };
    }
    finally {
        controller.abort();
        await worker.close();
    }
}
//# sourceMappingURL=replay.js.map