// PLAN.md §§4.4–4.5. Pi MCP supplies JSON-RPC wire types and validation.
// Pi has no listening endpoint. Both servers share this NDJSON stream adapter.
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { McpError, type JsonRpcId } from "@earendil-works/pi-mcp";

export type Fields = Record<string, unknown>;
export function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function invalid(): never {
  throw new McpError(-32602, "invalid_params");
}

export function failure(id: JsonRpcId | null, error: unknown) {
  const { code, message } = error instanceof McpError ? error : new McpError(-32603, "internal_error");
  return { jsonrpc: "2.0" as const, id, error: { code, message } };
}

export interface RpcStreams {
  input: Readable;
  output: Writable;
}

export function ndjson(
  streams: RpcStreams = { input: process.stdin, output: process.stdout },
  receive: (message: unknown) => Promise<unknown>,
  onClose: () => void,
) {
  const { input, output } = streams;
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  let closed = false;
  const done = Promise.withResolvers<void>();
  function close() {
    if (closed) return;
    closed = true;
    lines.close();
    output.off("error", close);
    output.off("close", close);
    onClose();
    done.resolve();
  }
  function send(value: unknown) {
    return new Promise<void>((resolve, reject) => {
      if (closed || !output.writable) return reject(new Error("rpc_closed"));
      output.write(JSON.stringify(value) + "\n", error => error ? reject(error) : resolve());
    });
  }
  lines.on("line", line => {
    if (!line.trim() || closed) return;
    let message;
    try { message = JSON.parse(line); }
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
