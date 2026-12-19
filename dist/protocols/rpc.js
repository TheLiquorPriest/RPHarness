// PLAN.md §§4.4–4.5. Pi MCP supplies JSON-RPC wire types and validation.
// Pi has no listening endpoint. Both servers share this NDJSON stream adapter.
import { createInterface } from "node:readline";
import { McpError } from "@earendil-works/pi-mcp";
export function object(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function invalid() {
    throw new McpError(-32602, "invalid_params");
}
export function failure(id, error) {
    const { code, message } = error instanceof McpError ? error : new McpError(-32603, "internal_error");
    return { jsonrpc: "2.0", id, error: { code, message } };
}
export function ndjson(streams = { input: process.stdin, output: process.stdout }, receive, onClose) {
    const { input, output } = streams;
    const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
    let closed = false;
    const done = Promise.withResolvers();
    function close() {
        if (closed)
            return;
        closed = true;
        lines.close();
        output.off("error", close);
        output.off("close", close);
        onClose();
        done.resolve();
    }
    function send(value) {
        return new Promise((resolve, reject) => {
            if (closed || !output.writable)
                return reject(new Error("rpc_closed"));
            output.write(JSON.stringify(value) + "\n", error => error ? reject(error) : resolve());
        });
    }
    lines.on("line", line => {
        if (!line.trim() || closed)
            return;
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            void send(failure(null, new McpError(-32700, "parse_error"))).catch(close);
            return;
        }
        // A prompt may await a permission response or cancellation on this input.
        void receive(message).then(value => value === undefined ? undefined : send(value)).catch(close);
    });
    lines.once("close", close);
    lines.once("error", close);
    output.once("error", close);
    output.once("close", close);
    return { send, close, done: done.promise };
}
//# sourceMappingURL=rpc.js.map