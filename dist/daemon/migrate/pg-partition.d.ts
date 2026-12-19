import { type LegacySessionCandidate } from "rp-harness/contracts";
import type { Sql } from "postgres";
import { type Seat } from "./pg-seat.ts";
export declare function importPartitionToPostgres(sql: Sql, sessionId: string, seat: Seat, options: {
    targetConversationId?: number;
    isolatePartition: boolean;
    signal?: AbortSignal;
}): Promise<{
    deriveTitleAndPreview: (fallback: string, createdAt: number, kind: LegacySessionCandidate["kind"]) => {
        title: string;
        preview: string;
    };
    sanitizedGenerations: number;
    sanitizedAborted: number;
}>;
//# sourceMappingURL=pg-partition.d.ts.map