// PLAN.md §4.5. Pi MCP has no ACP listener. Adapt the host's session backend
// to ACP over the same JSON-RPC types and NDJSON framing as the MCP server.
import { isAbsolute } from "node:path";
import { McpError } from "@earendil-works/pi-mcp";
import { invalid, ndjson, object } from "../rpc.js";
import { AcpPeer, cancelled, decision, } from "../acp-client/protocol.js";
export function createAcpServer(backend, streams) {
    const sessions = new Set();
    const running = new Map();
    let phase = "new";
    async function handle(method, params, notification) {
        if (notification !== (method === "session/cancel"))
            invalid();
        if (method === "initialize") {
            if (phase !== "new" || typeof params.protocolVersion !== "number")
                invalid();
            phase = "starting";
            try {
                const info = await backend.initialize?.(params);
                phase = "ready";
                return { protocolVersion: 1, agentInfo: { name: "rph", version: "2.1.1" },
                    agentCapabilities: { ...info, loadSession: true } };
            }
            catch (error) {
                phase = "new";
                throw error;
            }
        }
        if (phase !== "ready")
            throw new McpError(-32002, "not_initialized");
        if (method === "session/new" || method === "session/load") {
            if (typeof params.cwd !== "string" || !isAbsolute(params.cwd) ||
                !Array.isArray(params.mcpServers) || !params.mcpServers.every(object))
                invalid();
            // The backend may inspect proposed servers. This endpoint never enables them.
            if (method === "session/new") {
                const result = await backend.newSession(params);
                sessions.add(result.sessionId);
                return result;
            }
        }
        if (!["session/load", "session/prompt", "session/cancel"].includes(method))
            throw new McpError(-32601, "method_missing");
        const { sessionId } = params;
        if (typeof sessionId !== "string" || (method !== "session/load" && !sessions.has(sessionId)))
            invalid();
        const current = running.get(sessionId);
        if (method === "session/cancel") {
            if (current && !current.controller.signal.aborted) {
                current.controller.abort();
                // A delayed host stop for this prompt must finish before the same
                // session can accept another one.
                current.cancelling = Promise.resolve().then(() => backend.cancel?.(sessionId));
                await current.cancelling;
            }
            return;
        }
        if (current)
            throw new McpError(-32003, "session_busy");
        const controller = new AbortController();
        running.set(sessionId, { controller });
        const { signal } = controller;
        const run = {
            signal,
            async update(update) {
                if (!signal.aborted)
                    await peer.notify("session/update", { sessionId, update });
            },
            async requestPermission(args) {
                const request = { ...args, sessionId };
                try {
                    const reply = await peer.request("session/request_permission", request, signal);
                    return signal.aborted ? cancelled() : decision(request, reply);
                }
                catch (error) {
                    if (signal.aborted)
                        return cancelled();
                    throw error;
                }
            },
        };
        try {
            if (method === "session/load") {
                const result = await backend.loadSession(params, run);
                sessions.add(sessionId);
                return result;
            }
            if (!Array.isArray(params.prompt) || !params.prompt.every(part => object(part) && typeof part.type === "string" && (part.type !== "text" || typeof part.text === "string")))
                invalid();
            const result = await backend.prompt(params, run);
            return signal.aborted ? { stopReason: "cancelled" } : result;
        }
        catch (error) {
            if (signal.aborted && method === "session/prompt")
                return { stopReason: "cancelled" };
            throw error;
        }
        finally {
            controller.abort();
            try {
                await running.get(sessionId)?.cancelling;
            }
            finally {
                running.delete(sessionId);
            }
        }
    }
    const peer = new AcpPeer(message => wire.send(message), handle);
    const wire = ndjson(streams, input => peer.receive(input), () => {
        for (const { controller } of running.values())
            controller.abort();
        peer.close();
    });
    return wire;
}
//# sourceMappingURL=server.js.map