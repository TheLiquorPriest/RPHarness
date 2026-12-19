export const RPH_SPAN_NAMES = {
    MODEL_CALL: "rph.model.call",
    PROMPT_ZONES: "rph.prompt.zones",
    TOOL_CALL: "rph.tool.call",
    CODEMODE_RUN: "rph.codemode.run",
    WORKER_LEASE: "rph.worker.lease",
    MULTIPLEX_BARRIER: "rph.multiplex.barrier",
    ACP_TURN: "rph.acp.turn",
};
// Every string in this vocabulary is an identifier, digest or short code.
function code(value) {
    return typeof value === "string" && /^[\w.:/@+~-]+$/.test(value) &&
        !/^(?:sk-|Bearer\b|https?:\/\/|eyJ[\w-]+\.)/i.test(value) ? value : "redacted";
}
async function record(context, name, attributes, result) {
    if (!context)
        return;
    const start = performance.now();
    await context.startSpan({ name, attributes }, async (span) => {
        if (result) {
            let fields;
            if ("pending" in result) {
                // Await the actual Pi result directly. A second promise chain leaves
                // terminal attributes missing when the stream consumer resumes.
                let usage;
                let stopReason;
                try {
                    const reply = await result.pending;
                    usage = reply?.usage;
                    stopReason = reply?.stopReason ?? "stop";
                }
                catch (error) {
                    stopReason = result.signal?.aborted || (error instanceof Error && error.name === "AbortError") ? "aborted" : "error";
                }
                fields = { stopReason, durationMs: performance.now() - start,
                    inputTokens: usage?.input ?? 0, outputTokens: usage?.output ?? 0,
                    cacheReadTokens: usage?.cacheRead ?? 0, cacheWriteTokens: usage?.cacheWrite ?? 0,
                    costUsd: usage?.cost.total ?? 0 };
            }
            else
                fields = result;
            const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, stopReason, durationMs } = fields;
            span.setAttributes({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd,
                stopReason: code(stopReason), durationMs });
            if (stopReason === "error")
                span.setStatus({ status: "error" });
        }
        else if (attributes.isError === true)
            span.setStatus({ status: "error" });
        span.metrics?.counter(name + ".count").add(1);
    });
}
export function recordModelCallSpan(context, a, result) {
    return record(context, RPH_SPAN_NAMES.MODEL_CALL, {
        sessionId: code(a.sessionId), seatId: code(a.seatId), provider: code(a.provider),
        modelId: code(a.modelId), effort: code(a.effort),
    }, "stopReason" in a ? a : result);
}
export function recordPromptZonesSpan(context, a) {
    return record(context, RPH_SPAN_NAMES.PROMPT_ZONES, {
        sessionId: code(a.sessionId), seatId: code(a.seatId), zone0Tokens: a.zone0Tokens, zone1Tokens: a.zone1Tokens,
        zone2Tokens: a.zone2Tokens, zone3Tokens: a.zone3Tokens, zoneHashes: a.zoneHashes.map(code), cacheHitRatio: a.cacheHitRatio,
    });
}
function tool(a) {
    return { sessionId: code(a.sessionId), seatId: code(a.seatId), tool: code(a.tool),
        durationMs: a.durationMs, isError: a.isError, replayedSteps: a.replayedSteps };
}
export function recordToolCallSpan(context, a) {
    return record(context, RPH_SPAN_NAMES.TOOL_CALL, tool(a));
}
export function recordCodemodeRunSpan(context, a) {
    return record(context, RPH_SPAN_NAMES.CODEMODE_RUN, tool(a));
}
export function recordWorkerLeaseSpan(context, a) {
    return record(context, RPH_SPAN_NAMES.WORKER_LEASE, {
        sessionId: code(a.sessionId), pid: a.pid, rssMiB: a.rssMiB, activeChannels: a.activeChannels,
        lifecycleState: code(a.lifecycleState),
    });
}
function barrier(a) {
    return { sessionId: code(a.sessionId), barrierId: code(a.barrierId), waitMs: a.waitMs, outcome: code(a.outcome) };
}
export function recordMultiplexBarrierSpan(context, a) {
    return record(context, RPH_SPAN_NAMES.MULTIPLEX_BARRIER, barrier(a));
}
export function recordAcpTurnSpan(context, a) {
    return record(context, RPH_SPAN_NAMES.ACP_TURN, barrier(a));
}
//# sourceMappingURL=index.js.map