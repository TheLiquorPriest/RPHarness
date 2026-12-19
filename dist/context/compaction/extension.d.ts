import { type ConversationId, type Harness, type ModelRef } from "@earendil-works/pi-durable";
import { type Fields, type GuidanceResolver } from "../../guidance/index.ts";
export type ContextOptions = {
    guidance: GuidanceResolver;
    compactionModel?: ModelRef;
    getHarness?: () => Harness;
    promptMap?: Fields | ((id: ConversationId) => Fields);
};
export declare function createContextExtension({ guidance, compactionModel, getHarness, promptMap }: ContextOptions): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
//# sourceMappingURL=extension.d.ts.map