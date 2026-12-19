// PLAN.md §4.4. Pi MCP provides JSON-RPC, revision constants and message types.
// Its client has no dispatcher. Keep legacy handshake state per transport only.
import { isJsonRpcNotification, isJsonRpcRequest, LATEST_PROTOCOL_VERSION as legacy, McpError, STATELESS_PROTOCOL_VERSION as stateless, } from "@earendil-works/pi-mcp";
import { failure, invalid, object } from "../rpc.js";
const capabilities = { tools: {}, resources: {} };
const serverInfo = { name: "rph", version: "2.1.1" };
const prefix = "io.modelcontextprotocol/";
export class McpSession {
    phase = "new";
    pending = new Map();
    close() {
        for (const controller of this.pending.values())
            controller.abort();
        this.pending.clear();
    }
}
export function requestVersion(input) {
    if (!object(input) || !object(input.params) || !object(input.params._meta))
        return;
    return input.params._meta[prefix + "protocolVersion"];
}
export class McpDispatcher {
    #registry;
    constructor(registry) {
        this.#registry = registry;
    }
    inputSchema(name) {
        return this.#registry.inputSchema(name);
    }
    async dispatch(input, session, principal, signal) {
        const revision = requestVersion(input);
        if (isJsonRpcNotification(input)) {
            if (session && revision === undefined) {
                if (input.method === "notifications/initialized" && session.phase === "initializing")
                    session.phase = "ready";
                if (input.method === "notifications/cancelled" && object(input.params))
                    session.pending.get(input.params.requestId)?.abort();
            }
            return;
        }
        if (!isJsonRpcRequest(input) || "result" in input || "error" in input)
            return failure(null, new McpError(-32600, "invalid_request"));
        const { id, method } = input;
        const params = input.params === undefined ? {} : input.params;
        const control = new AbortController();
        try {
            if (!object(params))
                invalid();
            if (revision !== undefined) {
                if (revision !== stateless)
                    throw new McpError(-32022, "unsupported_version");
                const meta = params._meta;
                if (!object(meta) || !object(meta[prefix + "clientInfo"]) ||
                    !object(meta[prefix + "clientCapabilities"]))
                    invalid();
                if (method === "server/discover") {
                    return { jsonrpc: "2.0", id, result: { supportedVersions: [stateless, legacy], capabilities,
                            _meta: { [prefix + "serverInfo"]: serverInfo } } };
                }
            }
            else {
                if (!session)
                    throw new McpError(-32002, "session_required");
                if (method === "initialize") {
                    if (session.phase !== "new" || typeof params.protocolVersion !== "string" ||
                        !object(params.clientInfo) || !object(params.capabilities))
                        invalid();
                    session.phase = "initializing";
                    return { jsonrpc: "2.0", id, result: { protocolVersion: legacy, capabilities, serverInfo } };
                }
                if (method === "ping")
                    return { jsonrpc: "2.0", id, result: {} };
                if (session.phase !== "ready")
                    throw new McpError(-32002, "not_initialized");
                if (session.pending.has(id))
                    invalid();
                session.pending.set(id, control);
            }
            const active = signal ? AbortSignal.any([signal, control.signal]) : control.signal;
            active.throwIfAborted();
            const result = await this.#run(method, params, { principal, signal: active });
            return { jsonrpc: "2.0", id, result };
        }
        catch (error) {
            return failure(id, error);
        }
        finally {
            if (session?.pending.get(id) === control)
                session.pending.delete(id);
        }
    }
    #run(method, params, context) {
        const { cursor, name, uri } = params;
        if (cursor !== undefined && typeof cursor !== "string")
            invalid();
        switch (method) {
            case "tools/list": return this.#registry.listTools(cursor);
            case "tools/call":
                if (typeof name !== "string" || (params.arguments !== undefined && !object(params.arguments)))
                    invalid();
                return this.#registry.callTool(name, params.arguments ?? {}, context);
            case "resources/list": return this.#registry.listResources(cursor, context);
            case "resources/read":
                if (typeof uri !== "string")
                    invalid();
                return this.#registry.readResource(uri, context);
            default: throw new McpError(-32601, "method_missing");
        }
    }
}
//# sourceMappingURL=protocol.js.map