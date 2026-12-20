import { type Match } from "./embind.ts";
export interface InitLinearRegexWasmOptions {
    readonly wasmUrl?: string;
    readonly wasmBinary?: Uint8Array | ArrayBuffer;
}
export interface Program {
    readonly source: string;
    readonly ignoreCase: boolean;
    readonly multiline: boolean;
    readonly dotAll: boolean;
}
/** Browser callers await initialization once. A failed fetch can be retried. */
export declare function initLinearRegexWasm(options?: InitLinearRegexWasmOptions): Promise<void>;
export declare function compile(program: Program): string | undefined;
export declare function scan(program: Program, input: string, length: number, captures: boolean, visit: (next: (byteOffset: number) => Match) => void): void;
//# sourceMappingURL=runtime.d.ts.map