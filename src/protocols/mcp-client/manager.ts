// CONTRACT-SPEC §6.1. Pi MCP owns discovery, OAuth, invocation and framing.
// Bind each Pi Durable deferred tool to the exact catalog that listed it.
import {
  McpClient, McpMessageTooLargeError, PipeTransport, STATELESS_PROTOCOL_VERSION, StdioTransport, StreamableHttpTransport,
  createMcpToolName, isMcpInputSchemaDeclarable, mcpNamespace, mcpServerSummary, normalizeMcpInputSchema, toMcpModelContent,
  type McpFetch, type McpProtocolMode, type McpRequestOptions, type PipeTransportOptions, type Tool,
} from "@earendil-works/pi-mcp";
import {
  completeMcpSignIn, createMcpAuthProvider, startMcpSignIn, type McpAuthorizationResponse,
  type McpOAuthServerStore, type McpOAuthSettings, type OAuthChallenge,
} from "@earendil-works/pi-mcp/oauth";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { OwnerGate } from "./gate.ts";
import { reapGroup } from "./process-group.ts";
export { bindMcpManagerToRegistry } from "./registry-bridge.ts";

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
type Listener = (server: string, tools: "connecting" | "closed" | readonly DeferredMcpTool[]) => void;
type Connection = {
  client: McpClient;
  ready: Promise<void>;
  tools: "connecting" | DeferredMcpTool[];
  catalog?: symbol;
  oversized?: McpMessageTooLargeError;
  close(): Promise<void>;
};

export class McpClientManager {
  readonly #gate: OwnerGate;
  readonly #host: McpHost;
  readonly #configs = new Map<string, McpConnection>();
  readonly #namespaces = new Set<string>();
  readonly #connections = new Map<string, Connection>();
  readonly #listeners = new Set<Listener>();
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
    const namespace = mcpNamespace(snapshot.name);
    if (!this.#configs.has(snapshot.name) && this.#namespaces.has(namespace)) throw new Error("mcp_namespace_collision");
    this.#gate.enabled(snapshot);
    this.#namespaces.add(namespace);
    this.#configs.set(snapshot.name, snapshot);
    void this.#connections.get(snapshot.name)?.close();
  }

  // Subscribe before reading the current connections. A registry can join
  // during discovery, or after another consumer has already opened a server.
  subscribeTools(listener: Listener) {
    if (this.#closed.signal.aborted) throw new Error("manager_closed");
    this.#listeners.add(listener);
    try {
      for (const [name, connection] of this.#connections) listener(name, connection.tools);
    } catch (error) {
      this.#listeners.delete(listener);
      throw error;
    }
    return () => this.#listeners.delete(listener);
  }

  #publish(name: string) {
    for (const listener of this.#listeners) {
      try { listener(name, this.#connections.get(name)?.tools ?? "closed"); }
      catch (error) {
        if (this.#connections.has(name)) throw error;
        this.#host.onError?.(name, error as Error);
      }
    }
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
    let closing: Promise<void> | undefined, group: number | undefined;
    const track = (work: Promise<void>) => {
      this.#closing.add(work);
      void work.catch(error => this.#host.onError?.(name, error)).finally(() => this.#closing.delete(work));
      return work;
    };
    const forget = () => {
      lifetime.removeEventListener("abort", close);
      if (this.#connections.get(name) === connection) {
        this.#connections.delete(name);
        if (connection.tools !== "connecting") {
          for (const tool of connection.tools) this.#names.delete(tool.name);
        }
        if (group) track(reapGroup(group));
        this.#publish(name);
      }
    };
    const close = () => closing ??= track(client.close());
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
    // Subscribe before the first list. A burst during a paged read costs
    // one follow-up read and cannot publish the intervening stale catalog.
    let listing = true, changed = false;
    const refresh = async () => {
      listing = true;
      do {
        changed = false;
        const tools = client.serverCapabilities?.tools ? await client.listTools() : [];
        if (this.#connections.get(name) !== connection) throw new Error("stale_connection");
        if (changed) continue;
        if (new Set(tools.map(t => t.name)).size !== tools.length) throw new Error("duplicate_mcp_tool");
        const catalog = Symbol(name);
        const names = new Map<string, string>();
        const descriptors = tools.map(tool => this.#descriptor(name, connection, tool, catalog, names));
        if (connection.tools !== "connecting") {
          for (const tool of connection.tools) this.#names.delete(tool.name);
        }
        for (const [id, key] of names) this.#names.set(id, key);
        connection.catalog = catalog;
        connection.tools = descriptors;
        this.#publish(name);
      } while (changed);
      listing = false;
    };
    client.onNotification("notifications/tools/list_changed", () => {
      if (listing) { changed = true; return; }
      connection.ready = refresh();
      void connection.ready.catch(error => {
        if (this.#connections.get(name) !== connection) return;
        void close();
        this.#host.onError?.(name, error);
      });
    });
    const connection: Connection = { client, close, tools: "connecting", ready: Promise.resolve().then(async () => {
      lifetime.throwIfAborted();
      if (closing) throw new Error("stale_connection");
      const connected = client.connect(transport);
      if (transport instanceof StdioTransport && process.platform !== "win32") group = transport.pid;
      await connected;
      if (client.protocolVersion === STATELESS_PROTOCOL_VERSION && client.serverCapabilities?.tools?.listChanged) {
        const subscription = await client.listen({ toolsListChanged: true }, { signal: lifetime });
        void subscription.closed.catch(error => {
          if (this.#connections.get(name) === connection) this.#host.onError?.(name, error);
        }).then(() => { void close(); });
        if (!subscription.notifications.toolsListChanged) throw new Error("mcp_subscription_refused");
      }
      await refresh();
    }).catch(async error => {
      await close();
      throw connection.oversized ?? error;
    }) };
    this.#connections.set(name, connection);
    lifetime.addEventListener("abort", close, { once: true });
    try { this.#publish(name); }
    catch (error) {
      void close();
      await connection.ready.catch(() => {});
      throw error;
    }
    await connection.ready;
    return connection;
  }

  #descriptor(server: string, connection: Connection, tool: Tool, catalog: symbol,
    names: Map<string, string>): DeferredMcpTool {
    const key = JSON.stringify([server, tool.name]);
    const taken = (id: string) => names.has(id) || (this.#names.has(id) && this.#names.get(id) !== key);
    const name = createMcpToolName(server, tool.name, taken);
    if (taken(name)) throw new Error("tool_name_collision");
    names.set(name, key);
    return {
      name, server, remoteName: tool.name, deferred: true, replay: "unsafe",
      namespace: { name: mcpNamespace(server), description: mcpServerSummary(undefined, connection.client.instructions) || server,
        instructions: connection.client.instructions, pending: false },
      description: tool.description ?? tool.name, parameters: normalizeMcpInputSchema(tool.inputSchema),
      ...(isMcpInputSchemaDeclarable(tool.inputSchema) ? {} : { callers: ["tools"] }),
      ...(tool.outputSchema ? { structuredOutputSchema: tool.outputSchema } : {}),
      execute: async (args, _api, ctx) => {
        if (this.#connections.get(server) !== connection || connection.catalog !== catalog) throw new Error("stale_tool");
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
    const connection = await this.#connect(name);
    if (this.#connections.get(name) !== connection || connection.tools === "connecting") throw new Error("stale_connection");
    return connection.tools;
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
    this.#listeners.clear();
    await Promise.all(this.#closing);
  }
}
