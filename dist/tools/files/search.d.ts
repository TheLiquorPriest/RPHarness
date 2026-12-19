import type { Context } from "@earendil-works/chord/context";
import { type DiscoveryCatalog } from "@earendil-works/pi-codemode/discovery";
import { type Agent, type ConversationId, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
export type SeatToolAllowlist = Readonly<Record<string, "on" | "off" | "deferred">>;
type GetAllowlist = (id: ConversationId, ctx: Context) => SeatToolAllowlist | undefined | Promise<SeatToolAllowlist | undefined>;
declare const seatPolicy: unique symbol;
export declare const TOOL_FORBIDDEN = "tool_forbidden";
export declare function isToolAllowedForSeat(toolName: string, allowlist?: SeatToolAllowlist): boolean;
export declare function filterToolsByAllowlist<T extends {
    readonly name: string;
}>(tools: readonly T[], allowlist?: SeatToolAllowlist): T[];
export declare function createToolAllowlistGuardExtension(getAllowlist?: GetAllowlist): import("@earendil-works/pi-durable").Extension<ToolRegistration> & {
    [seatPolicy]: GetAllowlist | undefined;
};
export declare function seatTools(api: ToolExecutionApi, ctx: Context): Promise<{
    agent: Agent;
    allowed: (name: string) => boolean;
    forbiddenBinding: (path: string) => boolean;
}>;
export declare function catalogOf(tools: readonly ToolRegistration[]): DiscoveryCatalog;
export declare function createToolSearchTool(text?: import("./guidance-text.ts").TextProvider): ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    words?: string | undefined;
    query?: string | undefined;
    guide?: string | undefined;
    limit?: number | undefined;
    schemas?: boolean | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>;
export {};
//# sourceMappingURL=search.d.ts.map