// PLAN.md §4.5. Pi MCP supplies NDJSON transport and JSON-RPC envelopes.
// ACP has a different bidirectional method set, including agent-originated calls.
import { isJsonRpcNotification, isJsonRpcRequest, isJsonRpcResponse, McpError, } from "@earendil-works/pi-mcp";
import { failure, invalid, object } from "../rpc.js";
export function cancelled() {
    return { outcome: { outcome: "cancelled" } };
}
export function decision(request, value) {
    if (!object(value) || !object(value.outcome))
        return cancelled();
    const { outcome, optionId } = value.outcome;
    if (outcome !== "selected" || typeof optionId !== "string" ||
        !request.options.some(item => item.optionId === optionId))
        return cancelled();
    return { outcome: { outcome, optionId } };
}
export class AcpPeer {
    #pending = new Map();
    #send;
    #handler;
    #next = 0;
    #closed = false;
    constructor(send, handler) {
        this.#send = send;
        this.#handler = handler;
    }
    async receive(input) {
        if (this.#closed)
            return;
        if (isJsonRpcResponse(input) && !("method" in input)) {
            const call = this.#pending.get(input.id);
            // A response to an already cancelled permission can arrive late.
            if (!call && this.#pending.size && (typeof input.id !== "number" || input.id < 1 || input.id > this.#next))
                throw new Error("acp_protocol_error");
            this.#pending.delete(input.id);
            if ("error" in input)
                call?.reject(new McpError(input.error.code, input.error.message, input.error.data));
            else
                call?.resolve(input.result);
            return;
        }
        if ((!isJsonRpcRequest(input) && !isJsonRpcNotification(input)) || "result" in input || "error" in input)
            return failure(null, new McpError(-32600, "invalid_request"));
        try {
            if (!object(input.params))
                invalid();
            const result = await this.#handler(input.method, input.params, !isJsonRpcRequest(input));
            if (isJsonRpcRequest(input))
                return { jsonrpc: "2.0", id: input.id, result: result ?? {} };
        }
        catch (error) {
            if (isJsonRpcRequest(input))
                return failure(input.id, error);
            if (input.method === "session/update")
                throw error;
        }
    }
    async request(method, params, signal) {
        if (this.#closed)
            throw new Error("acp_closed");
        signal?.throwIfAborted();
        const id = ++this.#next;
        const call = Promise.withResolvers();
        const abort = () => call.reject(signal?.reason);
        this.#pending.set(id, call);
        signal?.addEventListener("abort", abort, { once: true });
        try {
            void this.#send({ jsonrpc: "2.0", id, method, params }).catch(call.reject);
            const result = await call.promise;
            if (result === null && (method === "session/set_model" || method === "session/load"))
                return {};
            if (!object(result))
                invalid();
            return result;
        }
        finally {
            signal?.removeEventListener("abort", abort);
            this.#pending.delete(id);
        }
    }
    notify(method, params) {
        if (this.#closed)
            return Promise.reject(new Error("acp_closed"));
        return this.#send({ jsonrpc: "2.0", method, params });
    }
    close(error = new Error("acp_closed")) {
        this.#closed = true;
        for (const call of this.#pending.values())
            call.reject(error);
        this.#pending.clear();
    }
}
//# sourceMappingURL=protocol.js.map