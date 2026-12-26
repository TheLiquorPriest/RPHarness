import type { Sql } from "postgres";
export declare class WorkerLeaseBusy extends Error {
    constructor();
}
export declare function acquireWorkerLease(pool: Sql, sessionId: string): Promise<{
    pid: number;
    close(): Promise<void>;
}>;
//# sourceMappingURL=lease.d.ts.map