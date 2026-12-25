import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness } from "@earendil-works/pi-durable";
import type { ArtifactListView, ArtifactMeta, ArtifactMutationResult, ArtifactReadView } from "rp-harness/contracts";
import { type TextProvider } from "../files/guidance-text.ts";
type WhenRule = {
    field: string;
    op: "gt" | "gte" | "eq" | "lt" | "lte";
    value: number | string | boolean;
};
export type WorkflowRequirement = {
    id: string;
    kind: string;
    mustLock?: boolean;
    requiresFreshLock?: string;
    before?: string[];
    when?: WhenRule;
};
type Metadata = ArtifactMeta;
type ToolMutation = {
    action: "create";
    id: string;
    kind: string;
    text: string;
} | {
    action: "revise";
    id: string;
    revision: number;
    text: string;
} | {
    action: "lock";
    id: string;
    revision: number;
};
export interface WorkflowOptions {
    yaml?: string;
    parseYaml?: (source: string) => unknown;
    text?: TextProvider;
    beforeTools?: readonly string[];
    artifacts?: {
        mutate(conversationId: ConversationId, input: ToolMutation, ctx: Context): Promise<ArtifactMutationResult>;
        read(conversationId: ConversationId, id: string, revision: number | undefined, ctx: Context): Promise<ArtifactReadView | null>;
        list(conversationId: ConversationId, ctx: Context): Promise<ArtifactListView>;
    };
}
export declare const Artifacts: import("@earendil-works/pi-durable").RewindableConversationDocToken<{
    items: Record<string, Metadata>;
}>;
export declare const WorkflowObligations: import("@earendil-works/pi-durable").RewindableConversationDocToken<{
    workflow: string | null;
    turnId: string | null;
    required: WorkflowRequirement[];
    facts: Record<string, number | string | boolean>;
}>;
export declare function createWorkflowObligationsExtension(options?: WorkflowOptions): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>>;
export declare function listSessionArtifacts(harness: Harness, conversationId: ConversationId, ctx: Context, limit?: number, shared?: ReadonlyMap<string, ArtifactMeta | null>): Promise<ArtifactListView>;
export declare function readSessionArtifact(harness: Harness, conversationId: ConversationId, id: string, ctx: Context, options?: {
    revision?: number;
    includeHistory?: boolean;
    historyLimit?: number;
}): Promise<ArtifactReadView | null>;
export declare function mutateSessionArtifact(harness: Harness, conversationId: ConversationId, op: {
    action: "create" | "revise" | "lock" | "amend";
    id: string;
    kind?: string;
    text?: string;
    revision?: number;
    reason?: string;
}, ctx: Context): Promise<ArtifactMutationResult>;
export {};
//# sourceMappingURL=workflow.d.ts.map