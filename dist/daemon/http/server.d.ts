import { type Host } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import { type Authenticator } from "@earendil-works/chord/http";
import { type HostActorHeldEvent, type HostGuidanceOverlayAsk, type HostGuidanceOverlayResult, type HostGuidanceRoots, type HostModelDefault, type HostModelDefaultAsk, type HostModelInfo, type HostModelResolveAsk, type HostModelResolved, type HostToolCall, type HostToolResult, type HostToolSpec, type MigrationReport } from "rp-harness/contracts";
import { type McpDomainAction, type McpServerBackend } from "../../protocols/index.ts";
import { type SessionCatalog } from "../catalog/index.ts";
import type { ReadPlane } from "../read-plane/index.ts";
import { Cell, type WorkerSupervisor } from "../workers/supervisor.ts";
export type HostToolsProvider = {
    definitions(ask: {
        sessionId: string;
        scope?: Record<string, string>;
    }, ctx: Context): Promise<HostToolSpec[]>;
    invoke(call: HostToolCall, ctx: Context): Promise<HostToolResult>;
    onActorHeld?(event: HostActorHeldEvent, ctx: Context): Promise<void>;
};
export type HostModelsProvider = {
    resolve(ask: HostModelResolveAsk, ctx: Context): Promise<HostModelResolved | null>;
    listProviders?(ask: {
        sessionId: string;
    }, ctx: Context): Promise<string[]>;
    listModels?(ask: {
        sessionId?: string;
        scope?: Record<string, string>;
    }, ctx: Context): Promise<HostModelInfo[]>;
    defaultModel?(ask: HostModelDefaultAsk, ctx: Context): Promise<HostModelDefault | null>;
};
export type HostGuidanceProvider = {
    roots(ask: {
        sessionId: string;
        scope?: Record<string, string>;
    }, ctx: Context): Promise<HostGuidanceRoots>;
    overlay?(ask: HostGuidanceOverlayAsk, ctx: Context): Promise<HostGuidanceOverlayResult | null>;
};
type Services = {
    host: Host;
    catalog: SessionCatalog;
    readPlane: ReadPlane;
    workers: WorkerSupervisor;
    ready: Cell<boolean>;
    status(): {
        ok: boolean;
    };
    migrateLegacy(): Promise<MigrationReport>;
    remove(id: string): Promise<boolean>;
    retry(id: string): Promise<boolean>;
    providers: string[];
    guidanceLayers: string[];
    authenticator?: Authenticator;
    hostTools?: HostToolsProvider;
    hostModels?: HostModelsProvider;
    hostGuidance?: HostGuidanceProvider;
    mcp?: {
        backend?: McpServerBackend;
        namespace?: string;
        actions?: readonly McpDomainAction[];
    };
    uiBundlePath?: string;
    onError(error: unknown): void;
};
export declare function serve(services: Services, listen: {
    host: string;
    port: number;
} | false): Promise<{
    host: string;
    port: number;
    mcpHttp: ((request: Request, principal?: string) => Promise<Response>) & {
        node: import("node:http").RequestListener;
        chord: (identity: (principal: import("@earendil-works/chord").Principal) => string) => {
            "POST /mcp": import("@earendil-works/chord/http").HttpRoute;
            "GET /mcp": import("@earendil-works/chord/http").HttpRoute;
            "DELETE /mcp": import("@earendil-works/chord/http").HttpRoute;
        };
        close(): void;
    };
    close: () => Promise<void>;
}>;
export {};
//# sourceMappingURL=server.d.ts.map