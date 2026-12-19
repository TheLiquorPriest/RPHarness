#!/usr/bin/env bun
import type { Readable, Writable } from "node:stream";
export type CliIO = {
    stdin?: Readable;
    stdout?: Writable;
    stderr?: Pick<Writable, "write">;
    signal?: AbortSignal;
};
export type Options = {
    dataDir: string;
    url?: string;
    session?: string;
    faux?: string[];
    host?: string;
    port?: number;
    workerMode?: "plugins" | "prebuilt";
    prompt: string;
    json: boolean;
    autoApprove: boolean;
    timeout?: number;
};
export declare function runCli(argv: string[], io?: CliIO): Promise<number>;
//# sourceMappingURL=index.d.ts.map