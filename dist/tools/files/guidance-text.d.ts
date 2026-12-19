import type { ToolExecutionResult } from "@earendil-works/pi-durable";
export type Fields = Record<string, string | number | boolean>;
export interface TextProvider {
    tool(name: string): string;
    prompt(name: string, fields?: Fields, line?: string): string;
}
export declare function fill(template: string, fields: Fields): string;
export declare function guidanceText(...roots: readonly (string | undefined)[]): TextProvider;
export declare function result(value: unknown, isError?: boolean): ToolExecutionResult;
export declare function failure(code: string): ToolExecutionResult;
//# sourceMappingURL=guidance-text.d.ts.map