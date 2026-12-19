import { type Context } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, type ConversationView, type EntryId, type EntryRecord, type Harness } from "@earendil-works/pi-durable";
import type { Message, Models } from "@earendil-works/pi-ai";
import { formatShortDate, isRawMachineTitle, type ContextInventory, type WindowOperation } from "rp-harness/contracts";
import { type EstimateOptions } from "../../models/estimate/calibration.ts";
import type { GuidanceResolver, Fields } from "../../guidance/index.ts";
export declare function promptMapSection(guidance: GuidanceResolver, fields: Fields | ((id: ConversationId) => Fields)): import("@earendil-works/pi-durable").PromptSection<import("@earendil-works/pi-durable").ToolRegistration>;
export { formatShortDate, isRawMachineTitle };
export declare function autoTitleFromText(text: string, fallbackAt?: number, fallbackPrefix?: string): string;
export declare function previewFromEntry(entry: EntryRecord, maxLen?: number): string;
export declare function describeContextEntry(entry: EntryRecord, effectiveMessages?: readonly Message[]): {
    kind: string;
    role?: string;
    tool?: string;
    preview: string;
};
type InventoryOptions = {
    estimate?: EstimateOptions;
    capacity?: number;
    before?: number;
    completeWindow?: boolean;
};
export declare function readFullAncestryEntries(conversation: Conversation, ctx?: Context): Promise<EntryRecord[]>;
export declare function buildContextInventory(entries: readonly EntryRecord[], options?: InventoryOptions): ContextInventory;
export declare function buildFullContextInventory(conversation: Conversation, models: Models, ctx?: Context): Promise<ContextInventory>;
export declare function restoreSelection(conversation: Conversation, ids: readonly number[], ctx: Context): Promise<{
    alreadyCarried: EntryId[];
    toRestore: EntryId[];
}>;
export declare function contextInventory(view: ConversationView, models: Models, options?: {
    capacityOverride?: number;
    completeWindow?: boolean;
}): ContextInventory;
export declare function windowOp(conversation: Conversation, op: WindowOperation, ctx?: Context, excise?: boolean): Promise<boolean>;
export declare function exciseActorEntries(harness: Harness, convId: ConversationId, entryIds: number[], replacement?: string, ctx?: Context): Promise<boolean>;
//# sourceMappingURL=zoom.d.ts.map