// PLAN.md §4.4. Pi MCP defines the wire shapes and Pi Schema checks arguments.
// The host owns operations, access control, wording and immutable revisions.
import { compile } from "@earendil-works/pi-schema";
import { McpError, type CallToolResult, type Resource, type Tool } from "@earendil-works/pi-mcp";
import { invalid, object, type Fields } from "../rpc.ts";

export type McpInvocation = { principal?: string; signal: AbortSignal };
type Operation<T> = (args: Fields, context: McpInvocation) => T | Promise<T>;
export type McpDomainAction = Tool & { call: Operation<CallToolResult> };
export type McpResourcePin = { key: string; revision: string };
export type McpResource = Omit<Resource, "uri"> & McpResourcePin;
export interface McpServerBackend {
  bootstrap: Operation<CallToolResult>;
  guidance: Operation<CallToolResult>;
  resume: Operation<CallToolResult>;
  approvalStatus: Operation<CallToolResult>;
  actions?: McpDomainAction[];
  descriptions?: Partial<Record<CanonicalTool, string>>;
  listResources(cursor: string | undefined, context: McpInvocation):
    Promise<{ resources: McpResource[]; nextCursor?: string }>;
  readResource(pin: McpResourcePin, context: McpInvocation):
    Promise<(McpResourcePin & { mimeType?: string } & ({ text: string } | { blob: string })) | undefined>;
}

export function resourceUri({ key, revision }: McpResourcePin) {
  if (!key || !revision) return invalid();
  return "rph://" + Buffer.from(JSON.stringify([key, revision])).toString("base64url");
}

function decode(uri: string): McpResourcePin {
  try {
    const [key, revision] = JSON.parse(Buffer.from(uri.slice(6), "base64url").toString());
    if (typeof key === "string" && typeof revision === "string" && resourceUri({ key, revision }) === uri)
      return { key, revision };
  } catch { /* malformed or unpinned */ }
  return invalid();
}

const canonical = {
  rph_bootstrap: [],
  rph_discover: ["query", "cursor"],
  rph_describe: ["action"],
  rph_guidance: [],
  rph_call: ["action", "arguments"],
  rph_read: ["uri"],
  rph_resume: [],
  rph_approval_status: [],
} as const;
export type CanonicalTool = keyof typeof canonical;

export function mcpResult(data: Fields): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

export class McpActionRegistry {
  readonly #backend: McpServerBackend;
  readonly #actions = new Map<string, Operation<CallToolResult>>();
  readonly #tools: Tool[] = [];
  readonly #byName = new Map<string, Tool>();
  readonly #pageSize: number;

  constructor(backend: McpServerBackend, pageSize = 100) {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1) invalid();
    this.#backend = backend;
    this.#pageSize = pageSize;
    for (const [name, keys] of Object.entries(canonical)) {
      const description = backend.descriptions?.[name as CanonicalTool];
      const properties = Object.fromEntries(keys.map(key => [key, { type: key === "arguments" ? "object" : "string" }]));
      const required = keys.filter(key => key === "action" || key === "uri");
      this.#tools.push({ name, description, inputSchema: { type: "object", properties, required } });
    }
    if (backend.actions) this.registerDomainActions("rph", backend.actions);
  }

  registerDomainActions(namespace: string, actions: readonly McpDomainAction[]) {
    const additions = new Map<string, { tool: Tool; call: Operation<CallToolResult> }>();
    for (const action of actions) {
      const name = namespace + "." + action.name;
      if (!/^[\w-]+$/.test(namespace) || !/^[\w.-]+$/.test(action.name) || name.length > 128 ||
          additions.has(name) || this.#actions.has(name)) throw new Error("invalid_action_name");
      const { call, ...definition } = action;
      const tool = { ...structuredClone(definition), name };
      const validate = compile(tool.inputSchema);
      additions.set(name, { tool, call(args, context) {
        if (!validate.check(args)) invalid();
        return call(args, context);
      } });
    }
    for (const [name, { tool, call }] of additions) {
      this.#actions.set(name, call);
      this.#byName.set(name, tool);
      this.#tools.push(tool);
    }
  }

  #page(cursor: unknown, query?: string) {
    if (cursor !== undefined && typeof cursor !== "string") invalid();
    const offset = cursor === undefined ? 0 : Number(cursor);
    if (!Number.isSafeInteger(offset) || offset < 0 || (cursor !== undefined && String(offset) !== cursor)) invalid();
    const tools: Tool[] = [];
    let i = offset;
    for (; i < this.#tools.length && tools.length < this.#pageSize; i++) {
      const tool = this.#tools[i];
      if (query === undefined || (this.#actions.has(tool.name) && tool.name.toLowerCase().includes(query)))
        tools.push(tool);
    }
    return { tools, ...(i < this.#tools.length ? { nextCursor: String(i) } : {}) };
  }

  inputSchema(name: string) {
    return this.#byName.get(name)?.inputSchema;
  }

  listTools(cursor?: string) {
    return this.#page(cursor);
  }

  async listResources(cursor: string | undefined, context: McpInvocation) {
    const page = await this.#backend.listResources(cursor, context);
    return { ...page, resources: page.resources.map(({ key, revision, ...metadata }) =>
      ({ ...metadata, uri: resourceUri({ key, revision }) })) };
  }

  async readResource(uri: string, context: McpInvocation) {
    const data = await this.#backend.readResource(decode(uri), context);
    if (!data || resourceUri(data) !== uri) throw new McpError(-32002, "resource_missing");
    const { key, revision, ...content } = data;
    return { contents: [{ ...content, uri }] };
  }

  async callTool(name: string, args: Fields, context: McpInvocation): Promise<CallToolResult> {
    switch (name) {
      case "rph_bootstrap": return this.#backend.bootstrap(args, context);
      case "rph_guidance": return this.#backend.guidance(args, context);
      case "rph_resume": return this.#backend.resume(args, context);
      case "rph_approval_status": return this.#backend.approvalStatus(args, context);
      case "rph_read":
        if (typeof args.uri !== "string") invalid();
        return mcpResult(await this.readResource(args.uri, context));
      case "rph_discover": {
        if (args.query !== undefined && typeof args.query !== "string") invalid();
        const { tools, ...rest } = this.#page(args.cursor, args.query?.toLowerCase() ?? "");
        return mcpResult({ actions: tools.map(({ name, description }) => ({ name, description })), ...rest });
      }
      case "rph_describe": {
        const tool = typeof args.action === "string" && this.#byName.get(args.action);
        if (!tool) invalid();
        return mcpResult({ ...tool });
      }
      case "rph_call":
        if (typeof args.action !== "string" || (args.arguments !== undefined && !object(args.arguments))) invalid();
        return this.#action(args.action, args.arguments ?? {}, context);
      default: return this.#action(name, args, context);
    }
  }

  #action(name: string, args: Fields, context: McpInvocation) {
    const call = this.#actions.get(name);
    if (!call) invalid();
    return call(args, context);
  }
}
