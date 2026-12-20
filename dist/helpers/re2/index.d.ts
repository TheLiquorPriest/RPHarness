import { type LinearRegexErrorCode } from "./pattern.ts";
export { LinearRegexError, type LinearRegexErrorCode } from "./pattern.ts";
export { initLinearRegexWasm, type InitLinearRegexWasmOptions } from "./runtime.ts";
export type LinearRegexCompileResult = {
    readonly ok: true;
    readonly compiled: CompiledLinearRegex;
} | {
    readonly ok: false;
    readonly errorCode: LinearRegexErrorCode;
    readonly message: string;
};
export interface LinearRegexMatch extends Array<string | undefined> {
    readonly index: number;
    readonly input: string;
    readonly groups?: Readonly<Record<string, string | undefined>>;
}
export interface CompiledLinearRegex {
    readonly pattern: string;
    readonly flags: string;
    readonly global: boolean;
    readonly ignoreCase: boolean;
    readonly multiline: boolean;
    readonly dotAll: boolean;
    readonly sticky: boolean;
    /** RE2 always operates on Unicode scalars, even without an explicit u. */
    readonly unicode: boolean;
    readonly groupCount: number;
    readonly namedGroups: Readonly<Record<string, number>>;
    /** Stateless first match, with a UTF-16 index. */
    exec(input: string): LinearRegexMatch | null;
    test(input: string): boolean;
}
export interface ReplaceLinearRegexOptions {
    readonly maxOutputBytes?: number;
    readonly cumulativeOutputBytes?: number;
}
export interface ReplaceLinearRegexResult {
    readonly output: string;
    readonly matchCount: number;
    readonly truncatedByCap: boolean;
    /** UTF-8 length of output, excluding any previously consumed budget. */
    readonly outputBytes: number;
}
export declare function compileLinearRegex(pattern: string, flags?: string, replacementTemplate?: string): LinearRegexCompileResult;
export declare function validateReplacementTemplate(template: string): {
    ok: true;
} | {
    ok: false;
    errorCode: "unsupported_replacement_token";
    message: string;
};
export declare function replaceLinearRegex(input: string, compiled: CompiledLinearRegex, replacementTemplate: string, options?: ReplaceLinearRegexOptions): ReplaceLinearRegexResult;
//# sourceMappingURL=index.d.ts.map