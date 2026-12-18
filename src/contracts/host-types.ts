// PLAN §1, 2.1.1.2. Pure host data types shared across RPE and RPH boundaries.
// Zero Node builtins, zero Pi runtime imports — safe for browser, worker, and CLI bundles.

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type JsonSchema = JsonObject;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type LayerLevel = "shipped" | "global" | "character" | "chat";
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Clock {
  now(): number;
  setTimeout?(fn: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
}

export interface Log {
  debug?(message: string, fields?: JsonObject): void;
  info(message: string, fields?: JsonObject): void;
  warn(message: string, fields?: JsonObject): void;
  error(message: string, fields?: JsonObject): void;
}

export type SettingTakes =
  | { readonly type: "whole"; readonly least: number; readonly most?: number }
  | { readonly type: "number"; readonly least?: number; readonly most?: number }
  | { readonly type: "oneOf"; readonly values: readonly string[] }
  | { readonly type: "yesNo" }
  | { readonly type: "text" }
  | { readonly type: "texts" }
  | { readonly type: "choices"; readonly values: readonly string[] };

export interface SettingAdvice {
  readonly below?: number;
  readonly above?: number;
  readonly says: string;
}

export interface SettingDef {
  readonly key: string;
  readonly takes: SettingTakes;
  readonly advice?: readonly SettingAdvice[];
  readonly default: JsonValue;
  readonly defaults?: Readonly<Record<string, JsonValue>>;
  readonly none?: string;
  readonly unset?: string;
  readonly orNone?: true;
  readonly perConnection: boolean;
  readonly short?: true;
  readonly levels?: readonly LayerLevel[];
  readonly name?: string;
  readonly about?: string;
  readonly values?: Readonly<Record<string, string>>;
  readonly file?: { readonly file: "agent.yml" | "config.yml" | "skills.yml" | "context.yml" | "profile"; readonly key: string };
}

export type MergeLevels = (far: JsonObject, near: JsonObject) => JsonObject;

export interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  readonly structuredOutputSchema?: JsonSchema;
  readonly namespace?: { readonly name: string; readonly description?: string };
  readonly replay?: "safe" | "unsafe";
}

export interface HostToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly outputSchema?: JsonSchema;
  readonly namespace?: string;
  readonly replay?: "safe" | "unsafe";
}

export interface HostToolCall {
  readonly sessionId: string;
  readonly conversationId: number;
  readonly actorId: string;
  readonly callId: string;
  readonly tool: string;
  readonly args: JsonObject;
}

export type HostToolContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

export interface HostToolResult {
  readonly text?: string;
  readonly output?: readonly HostToolContentBlock[];
  readonly details?: JsonObject;
  readonly structuredOutput?: JsonValue;
  readonly receipt?: JsonObject;
  readonly isError?: boolean;
}

export interface HostModelResolveAsk {
  readonly sessionId: string;
  readonly provider: string;
  readonly modelId: string;
  readonly scope?: Record<string, string>;
}

export interface HostModelResolved {
  readonly provider: string;
  readonly modelId: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly headers?: Record<string, string>;
  readonly fallback?: { readonly provider: string; readonly modelId: string };
}

export interface HostGuidanceRoots {
  readonly shipped?: string;
  readonly user?: string;
  readonly world?: string;
  readonly chat?: string;
  readonly unreached?: readonly string[];
}

export interface UserScope {
  readonly user: string;
}

export interface Scope extends UserScope {
  readonly chat: string;
  readonly session: string;
  readonly turn?: string;
}

export interface RunScope extends UserScope {
  readonly chat?: string;
  readonly session: string;
  readonly turn?: string;
}

export interface AgentRef {
  readonly id: string;
  readonly definition: string;
  readonly role?: string;
  readonly character?: string;
  readonly ensemble?: string;
}

export interface Moved {
  readonly definitions?: Readonly<Record<string, string>>;
  readonly skills?: Readonly<Record<string, string>>;
  readonly families?: Readonly<Record<string, string>>;
  readonly windows?: Readonly<Record<string, string>>;
  readonly added?: { readonly tools?: readonly string[]; readonly families?: readonly string[] };
}

export type GuidanceKind = "agents" | "rules" | "tools" | "skills" | "prompts" | "workflows" | "profiles";
export type FileKind = "shipped" | "yours" | "turn" | "session" | "note" | "other";

export interface Layer {
  readonly level: LayerLevel;
  readonly mount: string;
  readonly config?: string;
  readonly write: boolean;
}

export interface Places {
  readonly turn?: string;
  readonly own?: string;
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  readonly outOfReach?: readonly string[];
}

export interface Range {
  readonly start: number;
  readonly end?: number;
}

export interface ByteSpan {
  readonly offset: number;
  readonly length: number;
}

export interface FileText {
  readonly status: "read";
  readonly path: string;
  readonly level: LayerLevel;
  readonly kind: FileKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly lines: number;
  readonly bytes: number;
  readonly hash: string;
  readonly modified: number;
}

export type RefusalReason = "not_found" | "outside" | "read_only" | "conflict" | "too_large" | "binary" | "invalid" | "forbidden";

export interface Refused {
  readonly status: "refused";
  readonly reason: RefusalReason;
  readonly path?: string;
  readonly message?: string;
}

export type FileRead =
  | FileText
  | { readonly status: "missing"; readonly path: string; readonly folder?: boolean }
  | Refused;

export type FileBytesRead =
  | { readonly status: "read"; readonly path: string; readonly bytes: Uint8Array; readonly total: number; readonly hash: string; readonly modified: number }
  | { readonly status: "missing"; readonly path: string }
  | Refused;

export interface FileHit {
  readonly path: string;
  readonly level?: LayerLevel;
  readonly bytes?: number;
  readonly line?: number;
  readonly text?: string;
  readonly cut?: boolean;
}

export interface FindStopped {
  readonly limit?: { readonly max: number };
  readonly late?: boolean;
}

export type Found =
  | { readonly status: "found"; readonly hits: readonly FileHit[]; readonly stopped?: FindStopped }
  | Refused;

export interface FileQuery {
  readonly by: "glob" | "grep";
  readonly pattern: string;
  readonly path?: string;
  readonly limit?: number;
  readonly ignoreCase?: boolean;
}

export interface FileOp {
  readonly op: "write" | "append" | "delete" | "edit";
  readonly text?: string;
  readonly oldText?: string;
  readonly newText?: string;
  readonly expect?: string;
  readonly level?: LayerLevel;
}

export interface Writer {
  readonly kind: "owner" | "agent" | "system";
  readonly id?: string;
  readonly definition?: string;
}

export interface Written {
  readonly status: "written";
  readonly path: string;
  readonly level: LayerLevel;
  readonly hash: string;
  readonly bytes: number;
}

export interface Unapplied {
  readonly status: "unapplied";
  readonly reason: string;
  readonly path: string;
}

export type OwnerWrite = Written | Unapplied | Refused;

export interface CarriedKey {
  readonly key: string;
  readonly level: LayerLevel;
  readonly at?: string;
}

export interface WatchTarget {
  readonly path: string;
  readonly level?: LayerLevel;
}

export interface FileChange {
  readonly path: string;
  readonly level?: LayerLevel;
  readonly kind?: "write" | "delete" | "change";
}

export interface FileWatcher {
  close(): void;
}

export interface ToolCall {
  readonly id?: string;
  readonly name: string;
  readonly args: JsonObject;
}

export interface ToolContext {
  readonly scope: RunScope;
  readonly agent?: AgentRef;
  readonly signal?: AbortSignal;
}

export interface ToolResult {
  readonly text?: string;
  readonly output?: readonly HostToolContentBlock[];
  readonly details?: JsonObject;
  readonly structuredOutput?: JsonValue;
  readonly isError?: boolean;
}

export interface HostTool extends ToolDef {
  readonly lane?: string;
  readonly right?: string;
  readonly rightStates?: readonly string[];
  execute(args: JsonObject, ctx?: ToolContext): Promise<ToolResult | string | JsonValue>;
}

export interface ContextBlock {
  readonly kind?: string;
  readonly name?: string;
  readonly text: string;
  readonly role?: string;
}

export interface PromptMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string | readonly JsonObject[];
  readonly name?: string;
}

export interface FilesPort {
  layers(scope: Scope | RunScope | UserScope): Promise<readonly Layer[]>;
  places(scope: RunScope, agent?: AgentRef): Promise<Places>;
  moved?(scope: Scope | RunScope | UserScope): Promise<Moved>;
  carried?(scope: Scope | RunScope | UserScope): Promise<readonly CarriedKey[]>;
  read(scope: Scope | RunScope | UserScope, path: string, range?: Range): Promise<FileRead>;
  readBytes?(scope: Scope | RunScope | UserScope, path: string, span?: ByteSpan): Promise<FileBytesRead>;
  find(scope: Scope | RunScope | UserScope, query: FileQuery): Promise<Found>;
  write(scope: Scope | RunScope | UserScope, path: string, op: FileOp, by?: Writer): Promise<OwnerWrite>;
  update?(scope: Scope | RunScope | UserScope, path: string, change: FileOp): Promise<OwnerWrite>;
  watch?(scope: Scope | RunScope | UserScope, targets: readonly (string | WatchTarget)[], onChange: (change?: FileChange) => void): Promise<FileWatcher>;
  turnDisk?(scope: Scope): Promise<string | undefined>;
  sessionDisk?(scope: Scope | RunScope | UserScope): Promise<string | undefined>;
}

export interface ModelsPort {
  connections(user: string): Promise<JsonObject>;
  saveConnections(user: string, doc: JsonObject): Promise<void>;
  secrets(user: string): Promise<JsonObject>;
  saveSecrets(user: string, doc: JsonObject): Promise<void>;
}
