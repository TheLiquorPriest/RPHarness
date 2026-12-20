import { type EstimateOptions } from "../../models/estimate/calibration.ts";
export type PromptCacheZone = 0 | 1 | 2 | 3;
export type PromptBlockVolatility = "static" | "session_stable" | "working_set" | "volatile";
export interface PromptZoneBlock {
    readonly id: string;
    readonly zone: PromptCacheZone;
    readonly slot: string;
    readonly role: "system" | "developer" | "user" | "assistant";
    readonly content: string;
    readonly volatility: PromptBlockVolatility;
    readonly orderIndex?: number;
}
export interface PromptZoneBreakdown {
    readonly zone: PromptCacheZone;
    readonly blockIds: readonly string[];
    readonly estimatedTokens: number;
    readonly prefixHash: string;
    readonly cacheBreakpointApplied: boolean;
}
export interface CompiledPromptSegment extends Pick<PromptZoneBlock, "id" | "zone" | "slot" | "role"> {
    readonly type: "text";
    readonly text: string;
    readonly cacheControl?: {
        readonly type: "ephemeral";
    };
}
export interface CompiledZonedPrompt {
    readonly blocks: readonly PromptZoneBlock[];
    readonly systemBlocks: readonly CompiledPromptSegment[];
    readonly workingSetBlocks: readonly CompiledPromptSegment[];
    readonly volatileBlocks: readonly CompiledPromptSegment[];
    readonly breakdown: readonly PromptZoneBreakdown[];
    readonly totalEstimatedTokens: number;
}
export interface CompileZonedPromptOptions {
    readonly statelessWindow?: boolean;
    readonly provider?: string;
    readonly api?: string;
    readonly cacheControlFormat?: "anthropic";
    readonly supportsEphemeralBreakpoints?: boolean;
    readonly estimate?: EstimateOptions;
}
export declare class PromptZoneViolationError extends Error {
    readonly code = "prompt_zone_violation";
    readonly blockId: string;
    readonly zone: PromptCacheZone;
    readonly volatility: PromptBlockVolatility;
    constructor(block: PromptZoneBlock);
}
export declare function compileZonedPrompt(blocks: readonly PromptZoneBlock[], options?: CompileZonedPromptOptions): CompiledZonedPrompt;
type Comparison = CompiledZonedPrompt | readonly PromptZoneBreakdown[];
/** Compare the first differing position only. For a serialized comparison
 * pass both compiled prompts to distinguish edits with unchanged block IDs. */
export declare function diffPromptZoneBreakdowns(previous: Comparison, next: Comparison): {
    zone: 0 | 1 | 2 | 3;
    previousBlockId: string;
    nextBlockId: string;
    blockIds: string[];
} | undefined;
export {};
//# sourceMappingURL=compiler.d.ts.map