import type { Context } from "@earendil-works/chord/context";
import { type JsonObject, type Storage, type Tx } from "@earendil-works/pi-durable";
import { type MuxFamily, type MuxLineageDoc, type StorageResolver } from "pi-multiplex";
export declare function overlayStamp(storage: Storage, ctx: Context): Promise<import("@earendil-works/pi-durable").DocumentId | undefined>;
export declare function preserveOverlay(tx: Tx, kind: string, key: string, value: JsonObject): Promise<void>;
export declare function resolveOverlay<T extends JsonObject>(source: StorageResolver, lineage: MuxLineageDoc, token: MuxFamily<T>, key: string, ctx: Context, parentsOnly?: boolean): Promise<T | undefined>;
export declare function compactOverlay<T extends JsonObject>(tx: Tx, source: StorageResolver, lineage: MuxLineageDoc, token: MuxFamily<T>, ctx: Context): Promise<void>;
//# sourceMappingURL=overlays.d.ts.map