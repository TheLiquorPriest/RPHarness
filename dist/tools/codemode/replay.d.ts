import type { Context } from "@earendil-works/chord/context";
import { type JsonValue } from "@earendil-works/chord/json";
import { type CodemodeHostCall, type CodemodeResult } from "@earendil-works/pi-codemode";
import { type DiscoveryCatalog } from "@earendil-works/pi-codemode/discovery";
import { type JsonObject, type ToolDiagnostic, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { Fields } from "../files/guidance-text.ts";
import { type SandboxOptions } from "./sandbox.ts";
export type Words = (line: string, fields?: Fields) => string;
type Start = {
    version: number;
    seed: number;
    fingerprint?: string;
    deadline?: number;
    tools: {
        name: string;
        jsName: string;
        description: string;
    }[];
    store: Record<string, JsonValue>;
};
type Run = {
    runId: number;
    codeHash: string;
    startedAt: number;
    status: "running" | "completed" | "failed";
    start: Start;
    result?: JsonObject;
};
type Intent = {
    callSeq: number;
    target: CodemodeHostCall["target"];
    toolName: string;
    argsDigest: string;
};
type Step = Intent & {
    at: number;
    isError: boolean;
    structured: boolean;
    structuredOutput?: JsonValue;
    diagnostics: ToolDiagnostic[];
    receipt?: JsonValue;
};
type Journal = {
    issued: number[];
    requests: Intent[];
    entries: Step[];
};
export declare const CodemodeRunDoc: import("@earendil-works/pi-durable").TaskDocToken<Partial<Run>>;
export declare const CodemodeJournalDoc: import("@earendil-works/pi-durable").TaskDocToken<Journal>;
export declare function begin(api: ToolExecutionApi, ctx: Context, code: string, catalog: DiscoveryCatalog, timeout: number): Promise<{
    run: Run;
    journal: Journal;
    codeHash: string;
}>;
type Execution = {
    api: ToolExecutionApi;
    ctx: Context;
    code: string;
    words: Words;
    catalog: DiscoveryCatalog;
    allowed: (name: string) => boolean;
    forbiddenBinding: (path: string) => boolean;
    sandbox?: SandboxOptions;
    searchLimit?: number;
};
export declare function executeScript(saved: Awaited<ReturnType<typeof begin>>, input: Execution): Promise<{
    result: {
        ok: false;
        error: {
            kind: "script";
            message: string;
        };
        calls: import("@earendil-works/pi-codemode").CodemodeCall[];
        output: import("@earendil-works/pi-codemode").CodemodeOutputItem[];
    };
    code: string;
    receipts: JsonValue[];
    replayedSteps: number;
} | {
    result: CodemodeResult;
    code: undefined;
    receipts: JsonValue[];
    replayedSteps: number;
}>;
export {};
//# sourceMappingURL=replay.d.ts.map