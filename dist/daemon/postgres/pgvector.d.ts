import type { Sql, TransactionSql } from "postgres";
export interface PgVectorProbeResult {
    readonly available: boolean;
    readonly enabled: boolean;
    readonly version?: string;
    readonly halfvecSupported: boolean;
    readonly reason?: string;
}
export declare const PORTABLE_PGVECTOR_VERSION = "0.8.0";
export declare function meetsPgVectorMinimum(version: string): boolean;
export declare function enabledPgVector(version: string, halfvec: boolean): PgVectorProbeResult;
export declare function probePgVector(sql: Sql | TransactionSql, managed?: boolean): Promise<PgVectorProbeResult>;
//# sourceMappingURL=pgvector.d.ts.map