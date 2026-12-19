import type { Sql } from "postgres";
export declare function ensurePostgresDurableSchema(sql: Sql): Promise<void>;
export declare function deletePostgresSessionData(sql: Sql, sessionId: string): Promise<void>;
//# sourceMappingURL=schema.d.ts.map