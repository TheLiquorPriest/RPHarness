import type { JsonValue } from "@earendil-works/chord/json";
import { type AgentChange, type ConversationId, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type TextProvider } from "../files/guidance-text.ts";
type Identity = {
    agent: string;
    role: string;
};
type Start = Identity & {
    prompt?: string;
    allowedPaths?: string[];
};
export type DelegateOptions = {
    harness: () => Harness;
    text?: TextProvider;
    registerActor?: (tx: Tx, id: ConversationId, actor: {
        id: string;
        name: string;
    }) => Promise<void>;
    configureAgent?: (identity: Identity, parent: ConversationId) => AgentChange;
};
export declare const DelegateTask: import("@earendil-works/pi-durable").Task<Start, {
    phase: "run";
}, JsonValue, object>;
export declare function createDelegateExtension(options: DelegateOptions): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    agent: string;
    role?: string | undefined;
    prompt: string;
    forkAt?: number | undefined;
    allowedPaths?: string[] | undefined;
    wait?: boolean | undefined;
    background?: boolean | undefined;
}>, JsonValue, JsonValue> | import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    taskId: number;
    action: "continue" | "followUp" | "steer" | "stop";
    text?: string | undefined;
}>, JsonValue, JsonValue> | import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    taskIds: number[];
    policy?: "allSettled" | "any" | undefined;
}>, JsonValue, JsonValue>>;
export {};
//# sourceMappingURL=tools.d.ts.map