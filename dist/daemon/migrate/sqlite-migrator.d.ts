import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { JsonObject } from "@earendil-works/pi-durable";
export declare function openLegacyReader(path: string): Promise<import("@earendil-works/chord/sqlite/node").NodeSqliteDatabase>;
export declare function readLegacyDoc(db: SqliteExecutor, id: number): Promise<{
    value: JsonObject;
    version: number;
}>;
export declare function readLegacyDocs(db: SqliteExecutor, documentIds: readonly number[]): Promise<Map<number, {
    value: JsonObject;
    version: number;
}>>;
//# sourceMappingURL=sqlite-migrator.d.ts.map