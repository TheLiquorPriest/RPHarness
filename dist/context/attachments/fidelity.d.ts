import { type ConversationId, type Tx } from "@earendil-works/pi-durable";
import type { AttachmentFidelityState } from "rp-harness/contracts";
import type { GuidanceResolver } from "../../guidance/index.ts";
import { type EstimateOptions } from "../../models/estimate/calibration.ts";
export type Attachment = {
    name: string;
    text?: string;
    required?: boolean;
    unreached?: boolean;
    outline?: string;
};
export type AttachmentLimits = {
    doorTokens?: number;
    ceilingTokens?: number;
    estimate?: EstimateOptions;
};
export type EvidenceItem = {
    name: string;
    state: AttachmentFidelityState;
    tokens: number;
};
type Receipt = {
    conversationId: ConversationId;
    items: EvidenceItem[];
};
export declare const Evidence: import("@earendil-works/pi-durable").SessionDocFamilyToken<Receipt, Receipt>;
export declare function resolveAttachments(guidance: GuidanceResolver, attachments: readonly Attachment[], { doorTokens, ceilingTokens, estimate }?: AttachmentLimits): Promise<{
    evidence: EvidenceItem;
    name: string;
    text: string;
}[]>;
export declare function recordEvidence(tx: Tx, conversationId: ConversationId, key: string, items: EvidenceItem[]): Promise<void>;
export {};
//# sourceMappingURL=fidelity.d.ts.map