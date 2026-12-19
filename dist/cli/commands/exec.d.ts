import { type CatalogClient, type PendingApproval, type RphExecEvent, type RphSessionClient } from "rp-harness/client";
import type { Writable } from "node:stream";
import type { Options } from "../index.ts";
type Emit = (event: RphExecEvent) => void;
type Decide = (approval: PendingApproval) => Promise<boolean>;
export declare function runOnce(catalog: CatalogClient, options: Options, output: Writable, signal: AbortSignal): Promise<number>;
export declare function followTurn(client: RphSessionClient, prompt: string, emit: Emit, signal: AbortSignal, decide?: Decide): Promise<number>;
export {};
//# sourceMappingURL=exec.d.ts.map