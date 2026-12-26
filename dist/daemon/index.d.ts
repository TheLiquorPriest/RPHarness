import { type Link, type Principal } from "@earendil-works/chord";
import type { Authenticator } from "@earendil-works/chord/http";
import { type MigrationReport } from "rp-harness/contracts";
import type { McpDomainAction, McpServerBackend } from "../protocols/index.ts";
import { SessionCatalog } from "./catalog/index.ts";
import { type HostGuidanceProvider, type HostModelsProvider, type HostToolsProvider } from "./http/server.ts";
import { migrateSqliteTreeToPostgres } from "./migrate/pg-migrator.ts";
import { openLegacyReader, readLegacyDoc } from "./migrate/sqlite-migrator.ts";
import { createPostgresPool, ensurePostgresConnection, resolvePostgresBinaries, type PostgresHandle, type PostgresProgress, type PostgresStorageStatus } from "./postgres/index.ts";
import { createReadPlane, type ReadPlane } from "./read-plane/index.ts";
import { formatChordError, type Start, type WorkerSupervisor } from "./workers/supervisor.ts";
export type RphDaemonOptions = {
    dataDir: string;
    databaseUrl?: string;
    pg?: PostgresHandle;
    pgBinDir?: string;
    pgCacheDir?: string;
    onPostgresProgress?: (progress: PostgresProgress) => void;
    host?: string;
    port?: number;
    listen?: boolean;
    workerMode?: "plugins" | "prebuilt";
    workerBundlePath?: string;
    workerEntry?: string;
    uiBundlePath?: string;
    pluginRoots?: string[];
    idleMs?: number;
    faux?: Start["faux"];
    model?: Start["model"];
    providers?: string[];
    guidanceLayers?: string[];
    authenticator?: Authenticator;
    hostTools?: HostToolsProvider;
    hostModels?: HostModelsProvider;
    hostGuidance?: HostGuidanceProvider;
    mcp?: {
        backend?: McpServerBackend;
        namespace?: string;
        actions?: readonly McpDomainAction[];
    };
    onError?(error: unknown): void;
};
export type RphDaemonHandle = Awaited<ReturnType<typeof createRphDaemon>>;
export { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
export { SessionCatalog, createPostgresPool, createReadPlane, ensurePostgresConnection, migrateSqliteTreeToPostgres, openLegacyReader, readLegacyDoc, resolvePostgresBinaries, };
export { formatChordError };
export type { HostGuidanceProvider, HostModelsProvider, HostToolsProvider } from "./http/server.ts";
export type { PostgresHandle, PostgresProgress, PostgresStorageStatus, ReadPlane };
export type { FauxStep, WorkerSupervisor } from "./workers/supervisor.ts";
export declare function createRphDaemon(options: RphDaemonOptions): Promise<{
    url: string;
    host: string;
    port: number;
    wsUrl: string;
    pg: PostgresHandle;
    catalog: SessionCatalog;
    readPlane: {
        readConversation: (args: {
            id: string;
            conversationId?: number;
            limit?: number;
            minEntryId?: number;
            maxEntryId?: number;
            order?: "ascending" | "descending";
        }, ctx: import("@earendil-works/chord/context").Context) => Promise<import("rp-harness/contracts").ReadConversationResult | null>;
        idleActorEvents(id: string, afterEventSeq: number): Promise<{
            events: never[];
            headEventSeq: number;
            gapDetected: boolean;
        }>;
        readContextInventory: (args: {
            id: string;
            conversationId?: number;
        }, ctx: import("@earendil-works/chord/context").Context) => Promise<import("rp-harness/contracts").ContextInventory | null>;
        readActors: (id: string) => Promise<import("rp-harness/contracts").ActorSummary[]>;
        readRooms: (args: {
            id: string;
            actorId?: string;
            roomId?: string;
            before?: number;
            limit?: number;
        }, projection?: ReturnType<(args: import("../multiplex/adapter/views.ts").ViewQuery) => Promise<{
            view: {
                seats: {
                    id: string;
                    name: string;
                    kind: "external" | "human" | "pi_agent";
                    conversationId?: number | undefined;
                    toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
                    lastFault?: {
                        seatId: string;
                        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                        message: string;
                        retryable: boolean;
                        at: number;
                    } | undefined;
                    capabilities: string[];
                    status: "faulted" | "idle" | "parked" | "running";
                }[];
                visibleChannels: {
                    id: string;
                    archetype: "backstage" | "private" | "public" | "ruling";
                    members: string[];
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    capabilitiesRequired: string[];
                    headMsgSeq: number;
                    createdAt: number;
                }[];
                messages: {
                    channelId: string;
                    fromSeatId: string;
                    toSeatIds?: string[] | undefined;
                    delivery: "passive" | "staged" | "steer" | "wake";
                    stage?: string | undefined;
                    payload: string | number | boolean | import("pi-multiplex").JsonValue[] | {
                        [key: string]: import("pi-multiplex").JsonValue;
                    } | null;
                    tags?: string[] | undefined;
                    seq: number;
                    createdAt: number;
                }[];
                activeBarriers: {
                    waitingSeatId: string;
                    targetSeatIds: string[];
                    mode: {
                        kind: "any";
                    } | {
                        kind: "all";
                    } | {
                        kind: "quorum";
                        count: number;
                    };
                    satisfiedBy: string[];
                    faults: Record<string, {
                        seatId: string;
                        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                        message: string;
                        retryable: boolean;
                        at: number;
                    }>;
                    status: "cancelled" | "faulted" | "satisfied" | "timed_out" | "waiting";
                    deadlineAt?: number | undefined;
                    channelId?: string | undefined;
                    createdAt?: number | undefined;
                }[];
                artifacts: {
                    lockedBy?: string | undefined;
                    signOffs: string[];
                    releasedThroughPart?: string | undefined;
                    membrane: {
                        allowSeats?: string[] | undefined;
                        denySeats?: string[] | undefined;
                        requireCapabilities?: string[] | undefined;
                        archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                    };
                    updatedAt: number;
                    id: string;
                    kind: string;
                    revision: number;
                    locked: boolean;
                    lockState?: import("rp-harness/contracts").MuxArtifactLockState;
                    lockedRevision?: number;
                    draftRevision?: number;
                    partReadiness?: Record<string, import("rp-harness/contracts").MuxPartReadiness>;
                    partOrder: string[];
                    parts: {
                        artifactId: string;
                        partId: string;
                        revision: number;
                        content: string;
                        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                        authorSeatId: string;
                        updatedAt: number;
                        basedOnArtifactRevision?: number | undefined;
                        feedsFromSectionIds?: string[] | undefined;
                        readiness: "anchored" | "drafting" | "released" | "superseded";
                    }[];
                }[];
                coordinationSummary: string[];
            };
            summary: {
                seats: number;
                channels: number;
                activeBarriers: number;
                lockedArtifacts: number;
                disposition: "discarded" | "live" | "promoted" | "rehearsal";
                parentSessionId?: string | undefined;
                label?: string | undefined;
                coordinationSummary: string[];
            };
        } | null>>) => Promise<import("rp-harness/contracts").RoomReadResult>;
        readMultiplexView(args: import("../multiplex/adapter/views.ts").ViewQuery): Promise<{
            seats: {
                id: string;
                name: string;
                kind: "external" | "human" | "pi_agent";
                conversationId?: number | undefined;
                toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
                lastFault?: {
                    seatId: string;
                    code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                    message: string;
                    retryable: boolean;
                    at: number;
                } | undefined;
                capabilities: string[];
                status: "faulted" | "idle" | "parked" | "running";
            }[];
            visibleChannels: {
                id: string;
                archetype: "backstage" | "private" | "public" | "ruling";
                members: string[];
                metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                capabilitiesRequired: string[];
                headMsgSeq: number;
                createdAt: number;
            }[];
            messages: {
                channelId: string;
                fromSeatId: string;
                toSeatIds?: string[] | undefined;
                delivery: "passive" | "staged" | "steer" | "wake";
                stage?: string | undefined;
                payload: string | number | boolean | import("pi-multiplex").JsonValue[] | {
                    [key: string]: import("pi-multiplex").JsonValue;
                } | null;
                tags?: string[] | undefined;
                seq: number;
                createdAt: number;
            }[];
            activeBarriers: {
                waitingSeatId: string;
                targetSeatIds: string[];
                mode: {
                    kind: "any";
                } | {
                    kind: "all";
                } | {
                    kind: "quorum";
                    count: number;
                };
                satisfiedBy: string[];
                faults: Record<string, {
                    seatId: string;
                    code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                    message: string;
                    retryable: boolean;
                    at: number;
                }>;
                status: "cancelled" | "faulted" | "satisfied" | "timed_out" | "waiting";
                deadlineAt?: number | undefined;
                channelId?: string | undefined;
                createdAt?: number | undefined;
            }[];
            artifacts: {
                lockedBy?: string | undefined;
                signOffs: string[];
                releasedThroughPart?: string | undefined;
                membrane: {
                    allowSeats?: string[] | undefined;
                    denySeats?: string[] | undefined;
                    requireCapabilities?: string[] | undefined;
                    archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                };
                updatedAt: number;
                id: string;
                kind: string;
                revision: number;
                locked: boolean;
                lockState?: import("rp-harness/contracts").MuxArtifactLockState;
                lockedRevision?: number;
                draftRevision?: number;
                partReadiness?: Record<string, import("rp-harness/contracts").MuxPartReadiness>;
                partOrder: string[];
                parts: {
                    artifactId: string;
                    partId: string;
                    revision: number;
                    content: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    authorSeatId: string;
                    updatedAt: number;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    readiness: "anchored" | "drafting" | "released" | "superseded";
                }[];
            }[];
            coordinationSummary: string[];
        } | null>;
        readStandingSummary: (args: {
            id: string;
            conversationId?: number;
        }, ctx: import("@earendil-works/chord/context").Context) => Promise<import("rp-harness/contracts").StandingSummaryRead | null>;
        listCompactions: (args: {
            id: string;
            conversationId?: number;
            limit?: number;
        }) => Promise<import("rp-harness/contracts").CompactionSummaryItem[]>;
        readUsageWindow: (args: {
            id: string;
            conversationId?: number;
        }, ctx: import("@earendil-works/chord/context").Context) => Promise<import("rp-harness/contracts").UsageWindowRead | null>;
        curateWindowDirect(input: import("rp-harness/contracts").CurateWindowDirectInput, ctx: import("@earendil-works/chord/context").Context): Promise<import("rp-harness/contracts").CurateWindowDirectResult>;
        invalidateInventories: (id: string) => void;
        readDocumentSlice(input: import("rp-harness/contracts").ReadDocumentSliceInput, ctx: import("@earendil-works/chord/context").Context): Promise<import("rp-harness/contracts").ReadDocumentSliceResult | null>;
    };
    workers: WorkerSupervisor;
    hostInstance: import("@earendil-works/chord").Host<Principal, import("pi-multiplex").JsonValue>;
    acceptLink: (link: Link, principal?: Principal) => void;
    handleMcp: (request: Request, principal?: string) => Promise<Response>;
    stopSession: (id: string) => Promise<void>;
    status: () => {
        ok: boolean;
        ready: boolean;
        version: string;
        pid: number;
        workerMode: "plugins" | "prebuilt";
        uptimeMs: number;
        storage: {
            mode: "local" | "external";
            status: "starting" | "healthy" | "degraded" | "closed";
            pgVersion?: string;
            transport: "unix-socket" | "tcp";
            socketDir?: string;
            port?: number;
            database: string;
            binSource?: "env" | "system" | "portable";
            phase?: PostgresProgress["phase"];
            message?: string;
            postgres: boolean;
            pgvector: import("./postgres/pgvector.ts").PgVectorProbeResult;
        };
        activeWorkers: number;
        workers: import("./workers/supervisor.ts").WorkerMap;
    };
    migrateLegacy: () => Promise<MigrationReport>;
    close: () => Promise<void>;
}>;
//# sourceMappingURL=index.d.ts.map