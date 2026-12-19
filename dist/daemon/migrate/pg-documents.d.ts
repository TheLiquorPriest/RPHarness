import type { JsonObject } from "@earendil-works/pi-durable";
import type { DocumentHeader, Seat } from "./pg-seat.ts";
export declare const legacyKinds: Set<string>;
export type Replacement = {
    version: number;
    value: JsonObject;
};
export type DocumentIndex = Awaited<ReturnType<typeof indexDocuments>>;
export declare function indexDocuments(seat: Seat): Promise<{
    select: (sessionId: string, target: number, convSet: Set<number>) => {
        documents: DocumentHeader[];
        replacements: Map<number, Replacement>;
    };
}>;
//# sourceMappingURL=pg-documents.d.ts.map