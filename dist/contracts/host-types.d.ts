import type { Context } from "@earendil-works/chord/context";
export type JsonValue = string | number | boolean | null | JsonValue[] | {
    [key: string]: JsonValue;
};
export type JsonObject = {
    [key: string]: JsonValue;
};
export type JsonSchema = JsonObject;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export type SessionKindTag = "chat" | "assistant" | "job" | "session" | "actor" | (string & {});
export type LayerLevel = "shipped" | "global" | "workspace" | "session";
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
export type SettingTakes = {
    readonly type: "whole";
    readonly least: number;
    readonly most?: number;
} | {
    readonly type: "number";
    readonly least?: number;
    readonly most?: number;
} | {
    readonly type: "oneOf";
    readonly values: readonly string[];
} | {
    readonly type: "yesNo";
} | {
    readonly type: "text";
} | {
    readonly type: "texts";
} | {
    readonly type: "choices";
    readonly values: readonly string[];
};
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
    readonly file?: {
        readonly file: "agent.yml" | "config.yml" | "skills.yml" | "context.yml" | "profile";
        readonly key: string;
    };
}
export type MergeLevels = (far: JsonObject, near: JsonObject) => JsonObject;
export interface ToolDef {
    readonly name: string;
    readonly description: string;
    readonly parameters: JsonSchema;
    readonly structuredOutputSchema?: JsonSchema;
    readonly namespace?: {
        readonly name: string;
        readonly description?: string;
    };
    readonly replay?: "safe" | "unsafe";
}
export interface HostToolSpec {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: JsonSchema;
    readonly outputSchema?: JsonSchema;
    readonly namespace?: string;
    readonly deferred?: boolean;
    readonly replay?: "safe" | "unsafe";
    readonly requiresApproval?: boolean;
    readonly approvalPreview?: JsonObject;
    readonly roleProjections?: Readonly<Record<string, {
        readonly description?: string;
        readonly inputSchema: JsonSchema;
    }>>;
}
export interface HostToolCall {
    readonly sessionId: string;
    readonly conversationId: number;
    readonly actorId: string;
    readonly callId: string;
    readonly tool: string;
    readonly args: JsonObject;
    readonly approved?: boolean;
}
export type HostToolContentBlock = {
    readonly type: "text";
    readonly text: string;
} | {
    readonly type: "image";
    readonly data: string;
    readonly mimeType: string;
};
export interface HostToolResult {
    readonly text?: string;
    readonly output?: readonly HostToolContentBlock[];
    readonly details?: JsonObject;
    readonly structuredOutput?: JsonValue;
    readonly receipt?: JsonObject;
    readonly isError?: boolean;
}
export type HoldScopeKind = "actor" | "room" | "session" | "standing_actor";
export interface HostActorHeldEvent {
    readonly sessionId: string;
    readonly actorId: string;
    readonly scope: HoldScopeKind;
}
export interface HostModelResolveAsk {
    readonly sessionId: string;
    readonly provider: string;
    readonly modelId: string;
    readonly scope?: Record<string, string>;
}
export interface HostModelCost {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
}
export interface HostModelAcpConfig {
    readonly connectionId: string;
    readonly binaryPath?: string;
    readonly rootDir?: string;
    readonly maxConcurrentPrompts?: number;
    readonly extraArgs?: readonly string[];
    readonly structuredOutputSchema?: JsonSchema;
}
export interface HostModelInfo {
    readonly provider: string;
    readonly modelId: string;
    readonly targetProvider?: string;
    readonly name?: string;
    readonly connectionName?: string;
    readonly api?: string;
    readonly transport?: "acp" | "pi" | (string & {});
    readonly contextWindow?: number;
    readonly maxTokens?: number;
    readonly supportsImages?: boolean;
    readonly supportsAudio?: boolean;
    readonly supportsVideo?: boolean;
    readonly reasoning?: boolean;
    readonly cost?: HostModelCost;
    readonly thinkingLevel?: string;
    readonly efforts?: readonly Effort[];
    readonly defaultEffort?: Effort;
}
export type HostModelAuth = {
    readonly kind: "api_key";
    readonly apiKey: string;
} | {
    readonly kind: "oauth";
    readonly provider: string;
    readonly accountId?: string;
    readonly accessToken: string;
    readonly refreshToken?: string;
    readonly expiresAt?: number;
    readonly deviceId?: string;
} | {
    readonly kind: "env";
    readonly env: Readonly<Record<string, string>>;
} | {
    readonly kind: "none";
};
export interface HostModelResolved extends HostModelInfo {
    readonly auth?: HostModelAuth;
    readonly authKind?: "oauth" | "api_key" | "none" | "env";
    readonly env?: Record<string, string>;
    readonly baseUrl?: string;
    readonly apiKey?: string;
    readonly headers?: Record<string, string | null>;
    readonly acp?: HostModelAcpConfig;
    readonly fallback?: {
        readonly provider: string;
        readonly modelId: string;
    };
}
export interface HostModelDefaultAsk {
    readonly sessionId: string;
    readonly kind?: SessionKindTag;
    readonly scope?: Record<string, string>;
}
export interface HostModelDefault {
    readonly provider: string;
    readonly modelId: string;
    readonly thinkingLevel?: string;
}
export interface HostGuidanceRoots {
    readonly shipped?: string;
    readonly global?: string;
    readonly workspace?: string;
    readonly session?: string;
    readonly roots?: Readonly<Record<string, string>>;
    readonly unreached?: readonly string[];
    readonly allowedTopDirs?: Readonly<Record<string, readonly string[]>>;
}
export type HostGuidanceOverlayMode = "replace" | "append";
export interface HostGuidanceOverlayFile {
    readonly content: string;
    readonly off?: boolean;
    readonly mode?: HostGuidanceOverlayMode;
}
export type HostGuidanceOverlayResult = {
    readonly unchanged: true;
    readonly revision: string;
} | {
    readonly unchanged: false;
    readonly revision: string;
    readonly files: Readonly<Record<string, HostGuidanceOverlayFile>>;
};
export interface HostGuidanceOverlayAsk {
    readonly sessionId: string;
    readonly scope?: Record<string, string>;
    readonly actorRole?: string;
    readonly knownRevision?: string;
}
export type ActorSampling = {
    temperature?: number;
    topP?: number;
    topK?: number;
    minP?: number;
    maxTokens?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    repetitionPenalty?: number;
    seed?: number;
    stop?: string[];
};
export type ActorLimits = {
    maxTurns?: number;
    maxTokens?: number;
    maxOutputTokens?: number;
    minAnswerTokens?: number;
    timeoutMs?: number;
};
export type ActorToolsSpec = string[] | {
    remove: string[];
} | Record<string, "on" | "off" | "deferred">;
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
    readonly key?: string;
    readonly parent?: string;
    readonly plays?: string;
    readonly role?: string;
    readonly subject?: string;
    readonly group?: string;
}
export interface Moved {
    readonly definitions?: Readonly<Record<string, string>>;
    readonly skills?: Readonly<Record<string, string>>;
    readonly families?: Readonly<Record<string, string>>;
    readonly windows?: Readonly<Record<string, string>>;
    readonly added?: {
        readonly tools?: readonly string[];
        readonly families?: readonly string[];
    };
}
export type GuidanceKind = "agents" | "rules" | "tools" | "skills" | "prompts" | "workflows" | "profiles" | "hooks";
export type FileKind = "notes" | "generated" | "yours" | "shipped" | "turn" | "session" | "note" | "other";
export interface Layer {
    readonly level: LayerLevel;
    readonly mount: string;
    readonly folders?: Readonly<Partial<Record<GuidanceKind, string>>>;
    readonly config?: string;
    readonly write?: boolean;
}
export interface Places {
    readonly notes?: string;
    readonly session: string;
    readonly turn?: string;
    readonly own?: string;
    readonly windows?: string;
    readonly writable: string[];
    readonly reads?: readonly string[];
    readonly writes?: readonly string[];
    readonly outOfReach?: readonly string[];
    readonly unreached?: readonly string[];
    readonly calls?: string;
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
export type RefusalReason = "not_found" | "outside" | "read_only" | "conflict" | "too_large" | "binary" | "invalid" | "forbidden" | "link" | "mounted" | "protected" | "yours" | "generated" | "no-write";
export interface Refused {
    readonly status: "refused";
    readonly reason: RefusalReason;
    readonly path: string;
    readonly writable?: readonly string[];
    readonly message?: string;
}
export type FileRead = FileText | {
    readonly status: "missing";
    readonly path: string;
    readonly folder?: boolean;
} | Refused;
export type FileBytesRead = {
    readonly status: "bytes";
    readonly path: string;
    readonly level: LayerLevel;
    readonly kind: FileKind;
    readonly data: Uint8Array;
    readonly size: number;
    readonly hash: string;
    readonly modified: number;
} | {
    readonly status: "missing";
    readonly path: string;
    readonly folder?: boolean;
} | Refused;
export interface FileHit {
    readonly path: string;
    readonly type?: "file" | "folder";
    readonly level?: LayerLevel;
    readonly kind?: FileKind;
    readonly bytes?: number;
    readonly line?: number;
    readonly text?: string;
    readonly cut?: boolean;
}
export interface FindStopped {
    readonly limit?: {
        readonly max: number;
    };
    readonly late?: boolean;
    readonly time?: {
        readonly ms: number;
    };
    readonly large?: {
        readonly files: number;
        readonly bytes: number;
    } | number;
    readonly cut?: {
        readonly lines: number;
        readonly chars: number;
    } | number;
}
export type Found = {
    readonly status: "found";
    readonly hits: readonly FileHit[];
    readonly stopped?: FindStopped;
} | Refused;
export type FileQuery = {
    readonly by: "list";
    readonly path?: string;
    readonly depth?: number;
    readonly limit?: number;
    readonly after?: string;
} | {
    readonly by: "glob";
    readonly pattern: string;
    readonly path?: string;
    readonly limit?: number;
} | {
    readonly by: "grep";
    readonly pattern: string;
    readonly path?: string;
    readonly glob?: string;
    readonly literal?: boolean;
    readonly ignoreCase?: boolean;
    readonly limit?: number;
};
export type FileOp = {
    readonly op: "write";
    readonly text: string;
} | {
    readonly op: "append";
    readonly text: string;
} | {
    readonly op: "edit";
    readonly old: string;
    readonly new: string;
    readonly all?: boolean;
} | {
    readonly op: "delete";
} | {
    readonly op: "bytes";
    readonly data: Uint8Array;
};
export type Writer = AgentRef | "harness";
export type OwnerWrite = "owner";
export interface Written {
    readonly status: "written";
    readonly path: string;
    readonly kind: FileKind;
    readonly op: FileOp["op"];
    readonly bytes: number;
    readonly hash: string | null;
    readonly before: string | null;
    readonly level?: LayerLevel;
}
export interface Unapplied {
    readonly status: "unapplied";
    readonly reason: string;
    readonly path: string;
    readonly matches?: number;
}
export type FileWriteResult = Written | Unapplied | Refused;
export interface CarriedKey {
    readonly key: readonly string[];
    readonly level: LayerLevel;
    readonly value: JsonValue;
    readonly at?: string;
}
export interface WatchTarget {
    readonly path: string;
    readonly level?: LayerLevel;
    readonly recursive?: boolean;
    readonly exclude?: {
        readonly hidden?: boolean;
        readonly names?: readonly string[];
    };
}
export type FileChange = {
    readonly kind: "paths";
    readonly paths: readonly string[];
} | {
    readonly kind: "overflow";
} | {
    readonly kind: "failed";
    readonly error: unknown;
} | {
    readonly path: string;
    readonly level?: LayerLevel;
    readonly kind?: "write" | "delete" | "change";
};
export interface FileWatcher {
    readonly mode?: "native" | "polling" | string;
    stop?(ctx: Context): Promise<unknown>;
    close?(): void;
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
    find(scope: Scope | UserScope, query: FileQuery, signal?: AbortSignal): Promise<Found | Refused>;
    write(scope: Scope | RunScope | UserScope, path: string, op: FileOp, by: Writer | OwnerWrite): Promise<FileWriteResult>;
    update?(scope: Scope, path: string, change: (old: string | null) => string): Promise<Written | Refused>;
    watch?(scope: Scope | UserScope, targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher | Refused>;
    turnDisk?(scope: Scope): Promise<string | null>;
    sessionDisk?(scope: RunScope): Promise<string | null>;
}
export interface ModelsPort {
    connections(user: string): Promise<JsonObject>;
    saveConnections(user: string, doc: JsonObject): Promise<void>;
    secrets(user: string): Promise<JsonObject>;
    saveSecrets(user: string, doc: JsonObject): Promise<void>;
}
//# sourceMappingURL=host-types.d.ts.map