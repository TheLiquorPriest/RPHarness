import type { MigrationReport } from "rp-harness/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
export declare function migrateSqliteTreeToPostgres(dataDir: string, catalog: SessionCatalog, signal?: AbortSignal): Promise<MigrationReport>;
//# sourceMappingURL=pg-migrator.d.ts.map