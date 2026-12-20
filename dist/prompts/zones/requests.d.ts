import { type CompiledPromptSegment, type CompileZonedPromptOptions } from "./compiler.ts";
export type PromptBreakpointOptions = Pick<CompileZonedPromptOptions, "api" | "provider" | "cacheControlFormat" | "supportsEphemeralBreakpoints" | "statelessWindow">;
/** Redistribute cache checkpoints in place. A direct caller may opt in on a
 * generic payload. At the Pi hook boundary its own retention decision wins. */
export declare function applyPromptBreakpoints<T>(payload: T, segments: readonly CompiledPromptSegment[], options?: PromptBreakpointOptions): T;
export declare function zonedPromptHook({ statelessWindow }?: Pick<CompileZonedPromptOptions, "statelessWindow">): import("@earendil-works/pi-durable").HookRegistration;
//# sourceMappingURL=requests.d.ts.map