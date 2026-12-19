import type { Cursor, DocumentAddress, DocumentRecord, ScanOrder } from "@earendil-works/pi-durable";
export declare const parseJson: <T>(value: string) => T;
export declare const encodeJson: (value: unknown) => string;
export declare function scopeColumns(scope: DocumentAddress["scope"]): {
    scopeKind: string;
    ownerId: number;
};
export declare function addressParts(address: DocumentAddress): {
    scopeKind: string;
    ownerId: number;
    kind: string;
    family: number;
    keyValue: string;
};
export declare function addressColumnsKey(kind: string, scopeKind: string, ownerId: number, family: number, keyValue: string): string;
export declare function addressKey(address: DocumentAddress): string;
export declare function isCurrentOnly(record: DocumentRecord): boolean;
export declare function scanStart(requested: ScanOrder | undefined, cursor: Cursor | undefined, fallback: ScanOrder): {
    order: ScanOrder;
    after: number | undefined;
};
export declare function cursorAfterId(cursor: Cursor | undefined): number | undefined;
export declare function buildPage<T extends {
    readonly id: number;
}>(values: T[], limit: number, order?: ScanOrder): {
    items: T[];
    next?: Cursor;
};
//# sourceMappingURL=rows.d.ts.map