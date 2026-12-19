import type { JsonValue, MergeLevels, SettingDef } from "../../contracts/host-types.ts";
export type SettingCheck = {
    readonly ok: true;
    readonly value: JsonValue;
} | {
    readonly ok: false;
    readonly why: string;
    readonly kept?: JsonValue;
};
export declare function valueWords(value: JsonValue): string;
export declare function checkSettingValue(def: SettingDef, value: JsonValue, names?: string | readonly string[]): SettingCheck;
export declare const mergedConfig: MergeLevels;
export declare const SETTINGS: readonly SettingDef[];
export declare const SHIPPED_GUIDANCE: string;
export declare function placeOf(provider: string, baseUrl: string | null | undefined, asked?: readonly string[], settings?: Readonly<Record<string, string>>): string;
export declare class HarnessClosed extends Error {
    readonly code = "harness_closed";
    readonly entry: string;
    constructor(entry: string, words: string);
}
//# sourceMappingURL=index.d.ts.map