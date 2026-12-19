import type { Context } from "@earendil-works/chord/context";
import type { WindowOperation } from "rp-harness/contracts";
import { type Conversation, type ConversationId, type EntryId, type Extension, type Harness } from "@earendil-works/pi-durable";
import { type CodemodeOptions } from "../codemode/extension.ts";
import { type DelegateOptions } from "../delegate/tools.ts";
import { type TextProvider } from "../files/guidance-text.ts";
import { type FileOptions } from "../files/layered.ts";
import { type ApprovalOptions } from "../room/gates.ts";
import { type RoomRouter } from "../room/tools.ts";
import { type WorkflowOptions } from "../room/workflow.ts";
export interface RphToolsOptions {
    harness: () => Harness;
    text?: TextProvider;
    files?: FileOptions;
    codemode?: CodemodeOptions;
    registerActor?: DelegateOptions["registerActor"];
    configureAgent?: DelegateOptions["configureAgent"];
    room?: RoomRouter;
    requiresApproval?: ApprovalOptions["requiresApproval"];
    approvalPreview?: ApprovalOptions["preview"];
    workflow?: WorkflowOptions;
    windowOp?: (conversation: Conversation, op: WindowOperation, ctx: Context) => Promise<boolean>;
    listWindow?: (conversationId: ConversationId, ctx: Context) => Promise<{
        entries: unknown[];
        tokens?: number;
        capacity?: number;
    }>;
    canRestore?: (conversationId: ConversationId, entryId: EntryId) => boolean;
}
export declare function createWindowTool({ harness, windowOp, listWindow, canRestore, room, text }: RphToolsOptions): import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    action?: "bring_back" | "handoff" | "let_go" | "list" | undefined;
    entryIds?: number[] | undefined;
    text?: string | undefined;
    name?: string | undefined;
    open?: string | string[] | undefined;
    let_go?: (string | number | {
        name?: string | undefined;
        id?: number | undefined;
        entryId?: number | undefined;
        note?: string | undefined;
    })[] | undefined;
    bring_back?: (string | number | {
        name?: string | undefined;
        id?: number | undefined;
        entryId?: number | undefined;
        note?: string | undefined;
    })[] | undefined;
    handoff?: string | {
        note?: string | undefined;
        text?: string | undefined;
        keep?: (string | number)[] | undefined;
    } | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>;
export declare function createRphToolsExtensions(options: RphToolsOptions): Extension[];
//# sourceMappingURL=tools.d.ts.map