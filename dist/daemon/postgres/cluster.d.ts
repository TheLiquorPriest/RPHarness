import { type Sql } from "postgres";
import { type PostgresProgress } from "./binaries.ts";
import { type PgVectorProbeResult } from "./pgvector.ts";
import { type PgVectorCompanionSpec } from "./pgvector-bundle.ts";
export type PostgresConnectionOptions = {
    dataDir?: string;
    databaseUrl?: string;
    pgBinDir?: string;
    pgCacheDir?: string;
    companionSpec?: PgVectorCompanionSpec;
    databaseName?: string;
    maxConnections?: number;
    onProgress?: (progress: PostgresProgress) => void;
};
export type PostgresStorageStatus = {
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
};
export type PostgresHandle = {
    readonly mode: "local" | "external";
    readonly connectionUrl: string;
    readonly database: string;
    readonly sql: Sql;
    readonly pgvector: PgVectorProbeResult;
    readonly pgVersion?: string;
    readonly socketDir?: string;
    readonly port?: number;
    status(): PostgresStorageStatus;
    close(): Promise<void>;
};
export declare function createPostgresPool(connectionUrl: string, options?: {
    max?: number;
}): Sql;
export declare function ensurePostgresConnection(options?: PostgresConnectionOptions): Promise<PostgresHandle>;
//# sourceMappingURL=cluster.d.ts.map