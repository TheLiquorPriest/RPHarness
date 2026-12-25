import type { Context, Message, Models } from "@earendil-works/pi-ai";
import { type CompiledPromptSegment, type CompileZonedPromptOptions } from "./compiler.ts";
export type PromptBreakpointOptions = Pick<CompileZonedPromptOptions, "api" | "provider" | "cacheControlFormat" | "supportsEphemeralBreakpoints" | "statelessWindow">;
/** Redistribute cache checkpoints in place. A direct caller may opt in on a
 * generic payload. At the Pi hook boundary its own retention decision wins. */
export declare function applyPromptBreakpoints<T>(payload: T, segments: readonly CompiledPromptSegment[], options?: PromptBreakpointOptions): T;
export declare function normalizeCrossProviderThinking(messages: readonly Message[], targetProvider: string): Message[];
export declare function thinkingAtDispatch(models: Models): (context: Context, targetProvider: string) => Context;
export declare function zonedPromptHook({ statelessWindow }?: Pick<CompileZonedPromptOptions, "statelessWindow">): import("@earendil-works/pi-durable").HookRegistration;
//# sourceMappingURL=requests.d.ts.map