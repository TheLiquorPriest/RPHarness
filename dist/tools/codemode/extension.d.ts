import { type JsonValue } from "@earendil-works/chord/json";
import { type TextProvider } from "../files/guidance-text.ts";
import type { SandboxOptions } from "./sandbox.ts";
export interface CodemodeOptions {
    text?: TextProvider;
    sandbox?: SandboxOptions;
    maxOutputChars?: number;
    maxOutputTokens?: number;
    charsPerToken?: number;
    maxStoreValueChars?: number;
    maxStoreTotalChars?: number;
    failureFirst?: boolean;
    searchLimit?: number;
}
export declare function createCodemodeExtension(options?: CodemodeOptions): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    code: string;
}>, JsonValue, JsonValue>>;
//# sourceMappingURL=extension.d.ts.map