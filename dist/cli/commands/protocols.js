// PLAN §§4.4–4.5. W7 owns Pi MCP dispatch, ACP negotiation and stdio.
// Adapt catalog state and the same Pi submission used by the headless runner.
import { createHost, webSocketLink } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { ConfigContract, createCatalogClient, RPH_EXEC_EXIT } from "rp-harness/client";
import { createAcpServer, createMcpStdioServer, McpActionRegistry, McpDispatcher, mcpResult } from "../../protocols/index.js";
import { followTurn } from "./exec.js";
import { entryText } from "./view.js";
function mcp(catalog, host) {
    const status = () => {
        const { status, workers, ready } = catalog.getSnapshot();
        return { status, workers, ready };
    };
    return new McpDispatcher(new McpActionRegistry({
        bootstrap: async () => mcpResult({ version: "2.1.1", status: status(), sessions: await catalog.listSessions({}) }),
        async guidance(_, { signal }) {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
            const config = await host.get(ConfigContract, {}, ctx);
            try {
                return mcpResult({ layers: await config.listGuidance({}, ctx) });
            }
            finally {
                config.release();
            }
        },
        resume: () => mcpResult({ status: status() }),
        approvalStatus: () => mcpResult({ workers: catalog.getSnapshot().workers }),
        listResources: async () => ({ resources: [] }),
        readResource: async () => undefined,
    }));
}
function acp(catalog) {
    return {
        async newSession() {
            return { sessionId: (await catalog.createSession({})).id };
        },
        async loadSession({ sessionId }, run) {
            if (!await catalog.getSession({ id: sessionId }))
                throw Error("session_missing");
            const client = await catalog.openSession(sessionId);
            try {
                for (const item of client.transcript.getSnapshot().items) {
                    if (run.signal.aborted || item.kind !== "entry")
                        continue;
                    const { entry } = item;
                    if (entry.kind !== "pi.user" && entry.kind !== "pi.assistant")
                        continue;
                    await run.update({ sessionUpdate: entry.kind === "pi.user" ? "user_message_chunk" : "agent_message_chunk",
                        content: { type: "text", text: entryText(entry) } });
                }
                return {};
            }
            finally {
                await client.close();
            }
        },
        async prompt({ sessionId, prompt }, run) {
            const client = await catalog.openSession(sessionId);
            try {
                const text = prompt.map(part => {
                    if (part.type !== "text")
                        throw Error("unsupported_content");
                    return part.text;
                }).join("\n");
                let writeFailure;
                let lastWrite = Promise.resolve();
                const code = await followTurn(client, text, event => {
                    if (event.type === "delta")
                        lastWrite = run.update({
                            sessionUpdate: "agent_message_chunk", content: { type: "text", text: event.text },
                        }).catch(error => { writeFailure = error; });
                }, run.signal, async (approval) => {
                    const { outcome } = await run.requestPermission({
                        toolCall: { toolCallId: String(approval.taskId), title: approval.tool, rawInput: approval.args },
                        options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" },
                            { optionId: "deny", name: "Deny", kind: "reject_once" }],
                    });
                    return outcome.outcome === "selected" && outcome.optionId === "allow";
                });
                await lastWrite;
                if (writeFailure)
                    throw writeFailure;
                return { stopReason: code === RPH_EXEC_EXIT.DONE ? "end_turn" : "refusal" };
            }
            finally {
                await client.close();
            }
        },
    };
}
// CatalogClient exposes no config reference. Own one Chord connection for
// both facets, preserving an explicit proxy path exactly as the SDK does.
export async function serveMcp(endpoint, streams, signal) {
    signal.throwIfAborted();
    const url = new URL(endpoint);
    if (url.protocol === "http:")
        url.protocol = "ws:";
    if (url.protocol === "https:")
        url.protocol = "wss:";
    if (url.protocol !== "ws:" && url.protocol !== "wss:")
        throw new Error("invalid_daemon_protocol");
    if (!url.pathname.replace(/\/+$/, ""))
        url.pathname = "/chord";
    url.hash = "";
    const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
    const host = createHost({ compression: nodeCompression, onError: error => console.error("mcp_connection_failed", error instanceof Error ? error.name : "unknown") });
    const lost = new AbortController();
    const lifetime = AbortSignal.any([signal, lost.signal]);
    let closing;
    const close = () => { closing ??= host.close(BACKGROUND_CONTEXT); };
    lifetime.addEventListener("abort", close, { once: true });
    try {
        await host.load([], ctx);
        const socket = new WebSocket(url);
        socket.addEventListener("close", () => lost.abort(), { once: true });
        host.connect(webSocketLink(socket), { principal: { kind: "server" } }, ctx);
        const catalog = await createCatalogClient(host);
        try {
            const result = await serveWire(createMcpStdioServer(mcp(catalog, host), streams), lifetime);
            if (lost.signal.aborted && !signal.aborted)
                throw new Error("daemon_disconnected");
            return result;
        }
        finally {
            await catalog.close();
        }
    }
    finally {
        lifetime.removeEventListener("abort", close);
        close();
        await closing;
    }
}
export function serveAcp(catalog, streams, signal) {
    return serveWire(createAcpServer(acp(catalog), streams), signal);
}
async function serveWire(wire, signal) {
    signal.addEventListener("abort", wire.close, { once: true });
    try {
        if (signal.aborted)
            wire.close();
        await wire.done;
        return 0;
    }
    finally {
        signal.removeEventListener("abort", wire.close);
        wire.close();
    }
}
//# sourceMappingURL=protocols.js.map