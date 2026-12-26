import { type PgVectorCompanionSpec } from "./pgvector-bundle.ts";
export declare const PORTABLE_PG_VERSION = "17.12.0";
export type PostgresProgress = {
    phase: "resolving" | "downloading" | "verifying" | "extracting" | "initializing" | "starting" | "ready" | "error";
    message: string;
    percent?: number;
};
export type ResolvedPgBinaries = {
    binDir: string;
    initdb: string;
    postgres: string;
    pgCtl: string;
    version: string;
    major: number;
    source: "env" | "system" | "portable";
};
export declare function defaultPgCacheDir(): string;
export declare function resolvePortablePostgres(cacheDir: string, onProgress?: (progress: PostgresProgress) => void): Promise<ResolvedPgBinaries>;
export declare function resolvePostgresBinaries(options?: {
    clusterMajor?: number;
    pgBinDir?: string;
    cacheDir?: string;
    companionSpec?: PgVectorCompanionSpec;
    onProgress?: (progress: PostgresProgress) => void;
}): Promise<ResolvedPgBinaries>;
//# sourceMappingURL=binaries.d.ts.map