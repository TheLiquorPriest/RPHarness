// PLAN.md §4.4. Pi MCP owns discovery, OAuth, invocation, framing and process
// shutdown. Bind each Pi Durable deferred tool to the connection that listed it.
import {
  McpClient, McpMessageTooLargeError, PipeTransport, StdioTransport, StreamableHttpTransport,
  createMcpToolName, isMcpInputSchemaDeclarable, mcpNamespace, normalizeMcpInputSchema, toMcpModelContent,
  type McpFetch, type McpProtocolMode, type McpRequestOptions, type PipeTransportOptions, type Tool,
} from "@earendil-works/pi-mcp";
import {
  completeMcpSignIn, createMcpAuthProvider, startMcpSignIn, type McpAuthorizationResponse,
  type McpOAuthServerStore, type McpOAuthSettings, type OAuthChallenge,
} from "@earendil-works/pi-mcp/oauth";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { OwnerGate } from "./gate.ts";

export type McpConnection = {
  name: string;
  protocol?: McpProtocolMode;
  maxMessageBytes?: number;
} & (
  | { transport: "stdio"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { transport: "pipe"; pipeId: string }
  | { transport: "http"; url: string; headers?: Record<string, string>;
      oauth?: Omit<McpOAuthSettings, "clientSecret" | "authServerMetadataUrl"> }
);

export interface McpHost {
  fetch?: McpFetch;
  // Each id identifies one immutable host launch specification.
  openPipe?(id: string, handlers: Parameters<PipeTransportOptions["open"]>[0]): ReturnType<PipeTransportOptions["open"]>;
  oauth?(server: string, url: string): { store: McpOAuthServerStore; clientSecret?: string };
  onChallenge?(server: string, challenge: OAuthChallenge): void;
  onError?(server: string, error: Error): void;
}

export type DeferredMcpTool = ToolRegistration & { server: string; remoteName: string; deferred: true };
type Connection = {
  client: McpClient;
  ready: Promise<DeferredMcpTool[]>;
  oversized?: McpMessageTooLargeError;
  close(): Promise<void>;
};

export class McpClientManager {
  readonly #gate: OwnerGate;
  readonly #host: McpHost;
  readonly #configs = new Map<string, McpConnection>();
  readonly #connections = new Map<string, Connection>();
  readonly #names = new Map<string, string>();
  readonly #closing = new Set<Promise<void>>();
  readonly #closed = new AbortController();

  constructor(gate: OwnerGate, configs: McpConnection[] = [], host: McpHost = {}) {
    this.#gate = gate;
    this.#host = { ...host };
    for (const config of configs) this.configure(config);
  }

  configure(config: McpConnection) {
    const snapshot = structuredClone(config);
    this.#gate.enabled(snapshot);
    this.#configs.set(snapshot.name, snapshot);
    void this.#connections.get(snapshot.name)?.close();
  }

  listServers() {
    return Array.from(this.#configs.values(), config => ({
      name: config.name, transport: config.transport, enabled: this.#gate.enabled(config),
      state: this.#connections.get(config.name)?.client.connectionState ?? "idle",
    }));
  }

  #approved(name: string) {
    if (this.#closed.signal.aborted) throw new Error("manager_closed");
    const config = this.#configs.get(name);
    if (!config) throw new Error("server_missing");
    const lifetime = this.#gate.require(config);
    const fetch: McpFetch = (url, init) => {
      lifetime.throwIfAborted();
      const signal = init?.signal ? AbortSignal.any([lifetime, init.signal]) : lifetime;
      return (this.#host.fetch ?? globalThis.fetch)(url, { ...init, signal });
    };
    return { config, lifetime, fetch };
  }

  #oauth(config: Extract<McpConnection, { transport: "http" }>, fetch: McpFetch) {
    const serverUrl = new URL(config.url).href;
    const credentials = this.#host.oauth?.(config.name, serverUrl);
    if (!config.oauth || !credentials) throw new Error("oauth_unavailable");
    const { store, clientSecret } = credentials;
    return {
      serverUrl, clientName: "rph", fetch,
      settings: { ...config.oauth, clientSecret },
      store: {
        async load() {
          const state = await store.load();
          return state?.serverUrl === serverUrl ? state : undefined;
        },
        save: store.save.bind(store),
        withRefreshLock: store.withRefreshLock.bind(store),
      },
    };
  }

  async signIn(name: string, redirectUrl: string, challenge?: OAuthChallenge) {
    const { config, lifetime, fetch } = this.#approved(name);
    if (config.transport !== "http") throw new Error("oauth_unavailable");
    const signal = AbortSignal.any([lifetime, this.#closed.signal]);
    const options = { ...this.#oauth(config, fetch), redirectUrl, challenge, signal };
    const authorization = await startMcpSignIn(options);
    if (authorization.kind === "authorized") return authorization;
    return { ...authorization, complete: (response: McpAuthorizationResponse) =>
      completeMcpSignIn({ ...options, authorization, response }) };
  }

  #transport(config: McpConnection, fetch: McpFetch) {
    const { maxMessageBytes } = config;
    if (config.transport === "stdio") {
      const { command, args, cwd, env } = config;
      return new StdioTransport({ command, args, cwd, env, inheritEnv: false, maxMessageBytes });
    }
    if (config.transport === "pipe") {
      const open = this.#host.openPipe;
      if (!open) throw new Error("pipe_missing");
      return new PipeTransport({ open: handlers => open(config.pipeId, handlers), maxMessageBytes });
    }
    const oauth = config.oauth && this.#oauth(config, fetch);
    const authProvider = oauth && createMcpAuthProvider({
      ...oauth, settings: () => oauth.settings,
      onChallenge: challenge => this.#host.onChallenge?.(config.name, challenge),
    });
    return new StreamableHttpTransport({ url: config.url, headers: config.headers,
      maxMessageBytes, fetch, authProvider });
  }

  async #connect(name: string) {
    const { config, lifetime, fetch } = this.#approved(name);
    const current = this.#connections.get(name);
    if (current) {
      await current.ready;
      return current;
    }
    const client = new McpClient({ name: "rph", version: "2.1.1", protocol: config.protocol });
    const transport = this.#transport(config, fetch);
    let closing: Promise<void> | undefined;
    const forget = () => {
      lifetime.removeEventListener("abort", close);
      if (this.#connections.get(name) === connection) this.#connections.delete(name);
    };
    const close = () => {
      if (closing) return closing;
      forget();
      closing = client.close().finally(() => this.#closing.delete(closing!));
      this.#closing.add(closing);
      void closing.catch(error => this.#host.onError?.(name, error));
      return closing;
    };
    client.onClose(forget);
    client.onError(error => {
      // No request id survived oversized framing. Reject every outstanding
      // call on this connection rather than retrying a possible side effect.
      if (error instanceof McpMessageTooLargeError) {
        connection.oversized = error;
        void close();
      }
      this.#host.onError?.(name, error);
    });
    const connection: Connection = { client, close, ready: Promise.resolve().then(async () => {
      lifetime.throwIfAborted();
      await client.connect(transport);
      const tools = client.serverCapabilities?.tools ? await client.listTools() : [];
      return tools.map(tool => this.#descriptor(name, connection, tool));
    }).catch(async error => {
      await close();
      throw connection.oversized ?? error;
    }) };
    this.#connections.set(name, connection);
    lifetime.addEventListener("abort", close, { once: true });
    await connection.ready;
    return connection;
  }

  #descriptor(server: string, connection: Connection, tool: Tool): DeferredMcpTool {
    const key = JSON.stringify([server, tool.name]);
    const name = createMcpToolName(server, tool.name, n => this.#names.has(n) && this.#names.get(n) !== key);
    if (this.#names.has(name) && this.#names.get(name) !== key) throw new Error("tool_name_collision");
    this.#names.set(name, key);
    return {
      name, server, remoteName: tool.name, deferred: true, replay: "unsafe",
      namespace: { name: mcpNamespace(server), description: connection.client.instructions ?? server },
      description: tool.description ?? tool.name, parameters: normalizeMcpInputSchema(tool.inputSchema),
      ...(isMcpInputSchemaDeclarable(tool.inputSchema) ? {} : { callers: ["tools"] }),
      ...(tool.outputSchema ? { structuredOutputSchema: tool.outputSchema } : {}),
      execute: async (args, _api, ctx) => {
        if (this.#connections.get(server) !== connection) throw new Error("stale_tool");
        const result = await this.#invoke(server, connection, client =>
          client.callTool(tool.name, args as Record<string, unknown>, { signal: ctx.abortSignal }));
        return { output: await toMcpModelContent(server, result), isError: result.isError ?? false,
          ...(tool.outputSchema && result.structuredContent !== undefined
            ? { structuredOutput: result.structuredContent as JsonValue } : {}) };
      },
    };
  }

  async #invoke<T>(name: string, connection: Connection, run: (client: McpClient) => Promise<T>) {
    this.#approved(name);
    if (this.#connections.get(name) !== connection) throw new Error("stale_connection");
    try { return await run(connection.client); }
    catch (error) { throw connection.oversized ?? error; }
  }

  async discover(name: string) {
    return (await this.#connect(name)).ready;
  }

  async callTool(server: string, name: string, args: Record<string, unknown> = {}, options?: McpRequestOptions) {
    return this.#invoke(server, await this.#connect(server), client => client.callTool(name, args, options));
  }

  async readResource(server: string, uri: string, options?: McpRequestOptions) {
    return this.#invoke(server, await this.#connect(server), client => client.readResource(uri, options));
  }

  async listResources(server: string, cursor?: string, options?: McpRequestOptions) {
    return this.#invoke(server, await this.#connect(server), client => client.listResourcesPage(cursor, options));
  }

  async close() {
    this.#closed.abort();
    for (const connection of this.#connections.values()) void connection.close();
    await Promise.all(this.#closing);
  }
}
