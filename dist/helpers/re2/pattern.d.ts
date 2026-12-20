export type LinearRegexErrorCode = "unsupported_pcre_syntax" | "invalid_pattern" | "invalid_flags" | "unsupported_replacement_token";
export declare class LinearRegexError extends Error {
    readonly code: LinearRegexErrorCode;
    readonly errorCode: LinearRegexErrorCode;
    constructor(code: LinearRegexErrorCode, message: string);
}
export declare function digit(char: string): boolean;
export declare function translate(pattern: string, flags: string): {
    groupCount: number;
    namedGroups: Readonly<Record<string, number>>;
    source: string;
    ignoreCase: boolean;
    multiline: boolean;
    dotAll: boolean;
};
//# sourceMappingURL=pattern.d.ts.map