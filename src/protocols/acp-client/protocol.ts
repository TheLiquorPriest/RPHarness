// PLAN.md §4.5. Pi MCP supplies NDJSON transport and JSON-RPC envelopes.
// ACP has a different bidirectional method set, including agent-originated calls.
import {
  isJsonRpcNotification, isJsonRpcRequest, isJsonRpcResponse, McpError,
  type JsonRpcId, type JsonRpcMessage,
} from "@earendil-works/pi-mcp";
import { failure, invalid, object, type Fields } from "../rpc.ts";

export type AcpInitialize = { protocolVersion: number; clientCapabilities?: Fields; clientInfo?: Fields };
export type AcpAgentCapabilities = Fields & {
  mcpCapabilities?: Fields & { http?: boolean };
  sessionCapabilities?: Fields & { load?: Fields; fork?: Fields; resume?: Fields; close?: Fields; list?: Fields };
};
export type AcpAgent = { protocolVersion: number; agentCapabilities: AcpAgentCapabilities; agentInfo?: Fields };
export type AcpNew = { cwd: string; mcpServers: Fields[] };
export type AcpLoad = AcpNew & { sessionId: string };
export type AcpFork = AcpLoad;
export type AcpSetModel = { sessionId: string; modelId: string };
export type AcpSetConfigOption = { sessionId: string; configId: string; value: string };
export type AcpContent = { type: "text"; text: string } | ({ type: string } & Fields);
export type AcpPrompt = { sessionId: string; prompt: AcpContent[] };
export type AcpStop = { stopReason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";
  model?: string; effort?: string; _meta?: Fields };
export type AcpUpdate = { sessionId: string; update: Fields & { sessionUpdate: string } };
export type AcpOption = { optionId: string; name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" };
export type AcpPermission = { sessionId: string; toolCall: Fields & { toolCallId: string }; options: AcpOption[] };
export type AcpDecision = { outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } };

export interface AcpMethods {
  initialize: [AcpInitialize, AcpAgent];
  "session/new": [AcpNew, { sessionId: string } & Fields];
  "session/load": [AcpLoad, Fields];
  "session/fork": [AcpFork, { sessionId: string } & Fields];
  "session/set_model": [AcpSetModel, Fields];
  "session/set_config_option": [AcpSetConfigOption, Fields];
  "session/prompt": [AcpPrompt, AcpStop];
  "session/request_permission": [AcpPermission, AcpDecision];
}
export interface AcpNotifications {
  "session/cancel": { sessionId: string };
  "session/update": AcpUpdate;
}

export function cancelled(): AcpDecision {
  return { outcome: { outcome: "cancelled" } };
}

export function decision(request: AcpPermission, value: unknown): AcpDecision {
  if (!object(value) || !object(value.outcome)) return cancelled();
  const { outcome, optionId } = value.outcome;
  if (outcome !== "selected" || typeof optionId !== "string" ||
      !request.options.some(item => item.optionId === optionId)) return cancelled();
  return { outcome: { outcome, optionId } };
}

type Handler = (method: string, params: Fields, notification: boolean) => Promise<unknown>;
export class AcpPeer {
  readonly #pending = new Map<JsonRpcId, { resolve(value: unknown): void; reject(error: unknown): void }>();
  readonly #send: (message: JsonRpcMessage) => Promise<void>;
  readonly #handler: Handler;
  #next = 0;
  #closed = false;

  constructor(send: (message: JsonRpcMessage) => Promise<void>, handler: Handler) {
    this.#send = send;
    this.#handler = handler;
  }

  async receive(input: unknown) {
    if (this.#closed) return;
    if (isJsonRpcResponse(input) && !("method" in input)) {
      const call = this.#pending.get(input.id);
      // A response to an already cancelled permission can arrive late.
      if (!call && this.#pending.size && (typeof input.id !== "number" || input.id < 1 || input.id > this.#next))
        throw new Error("acp_protocol_error");
      this.#pending.delete(input.id);
      if ("error" in input) call?.reject(new McpError(input.error.code, input.error.message, input.error.data));
      else call?.resolve(input.result);
      return;
    }
    if ((!isJsonRpcRequest(input) && !isJsonRpcNotification(input)) || "result" in input || "error" in input)
      return failure(null, new McpError(-32600, "invalid_request"));
    try {
      if (!object(input.params)) invalid();
      const result = await this.#handler(input.method, input.params, !isJsonRpcRequest(input));
      if (isJsonRpcRequest(input)) return { jsonrpc: "2.0" as const, id: input.id, result: result ?? {} };
    } catch (error) {
      if (isJsonRpcRequest(input)) return failure(input.id, error);
      if (input.method === "session/update") throw error;
    }
  }

  async request<K extends keyof AcpMethods>(method: K, params: AcpMethods[K][0], signal?: AbortSignal):
      Promise<AcpMethods[K][1]> {
    if (this.#closed) throw new Error("acp_closed");
    signal?.throwIfAborted();
    const id = ++this.#next;
    const call = Promise.withResolvers<unknown>();
    const abort = () => call.reject(signal?.reason);
    this.#pending.set(id, call);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      void this.#send({ jsonrpc: "2.0", id, method, params }).catch(call.reject);
      const result = await call.promise;
      if (result === null && (method === "session/set_model" || method === "session/load"))
        return {} as AcpMethods[K][1];
      if (!object(result)) invalid();
      return result as AcpMethods[K][1];
    } finally {
      signal?.removeEventListener("abort", abort);
      this.#pending.delete(id);
    }
  }

  notify<K extends keyof AcpNotifications>(method: K, params: AcpNotifications[K]) {
    if (this.#closed) return Promise.reject(new Error("acp_closed"));
    return this.#send({ jsonrpc: "2.0", method, params });
  }

  close(error = new Error("acp_closed")) {
    this.#closed = true;
    for (const call of this.#pending.values()) call.reject(error);
    this.#pending.clear();
  }
}
