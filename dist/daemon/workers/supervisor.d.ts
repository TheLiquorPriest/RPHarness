import type { Host, Link, NativeObservation, PluginFacet, Watchable } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import { Watch } from "@earendil-works/chord/watch";
import { type ModelRef } from "@earendil-works/pi-durable";
import type { HostGuidanceRoots, HostModelInfo, HostToolSpec, JsonObject, WorkerStatusRecord } from "rp-harness/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
export declare const ApprovalSignal: import("@earendil-works/pi-durable").SignalToken<{
    digest: string;
    approved: boolean;
    callId?: string | undefined;
    expectedRevision?: number | undefined;
    decision?: "approve" | "approve_spend_limit" | "deny" | "end_job" | undefined;
    nextSpendLimitUsd?: number | undefined;
}>;
export declare const QuestionSignal: import("@earendil-works/pi-durable").SignalToken<{
    answer: string;
    callId?: string | undefined;
    expectedRevision?: number | undefined;
    action?: "answer" | "pass_empty" | undefined;
}>;
export type WorkerMap = Record<string, WorkerStatusRecord>;
export type FauxStep = string | {
    actor?: string;
    text?: string;
    thinking?: string;
    calls?: Array<{
        id?: string;
        name: string;
        args: JsonObject;
    }>;
    error?: string;
};
export type Start = {
    id: string;
    pgUrl?: string;
    dataDir: string;
    dbPath?: string;
    conversationId?: number;
    scope?: Record<string, string>;
    hostTools?: readonly HostToolSpec[];
    hostModels?: readonly HostModelInfo[];
    hasHostModels?: boolean;
    hasHostGuidanceOverlay?: boolean;
    guidanceRoots?: HostGuidanceRoots;
    model?: ModelRef;
    thinkingLevel?: string;
    faux?: boolean | FauxStep[];
};
export type ToWorkerMsg = {
    kind: "open";
    channelId: string;
    start: Start;
} | {
    kind: "frame";
    channelId: string;
    bytes: Uint8Array;
} | {
    kind: "close";
    channelId: string;
} | {
    kind: "shutdown";
};
export type FromWorkerMsg = {
    kind: "frame";
    channelId: string;
    bytes: Uint8Array;
} | {
    kind: "closed";
    channelId: string;
    error?: string;
} | {
    kind: "idle";
    idle: boolean;
};
export type SupervisorOptions = {
    host: Host;
    catalog: SessionCatalog;
    start(id: string): Promise<Start>;
    idleMs?: number;
    pluginRoots?: string[];
    workerEntry?: string;
    workerBundlePath?: string;
    onError(error: unknown): void;
};
export interface WorkerSupervisor {
    build(): Promise<void>;
    load(core: PluginFacet[], ctx: Context): Promise<void>;
    state(): WorkerMap;
    changes: Cell<WorkerMap>;
    retry(sessionId: string, ctx: Context): Promise<void>;
    stop(sessionId: string, ctx: Context): Promise<void>;
    close(ctx: Context): Promise<void>;
}
/** Serialize an Error or structured Chord Host.report() object without "[object Object]". */
export declare function formatChordError(error: unknown, depth?: number): string;
/** Virtual Chord Link multiplexed over a shared V8 IPC channel by channelId. */
export declare function createMuxLink(sendFrame: (bytes: Uint8Array) => void, notifyClose: () => void): {
    link: Link;
    deliver(bytes: Uint8Array): void;
    end(): void;
};
export declare class Cell<T> implements Watchable<T> {
    private watches;
    private observers;
    value: T;
    constructor(initial: T);
    set(value: T): void;
    watch(ctx: Context): Promise<Watch<T>>;
    readonly follow: (observer: import("@earendil-works/chord").FollowObserver<unknown>) => Promise<NativeObservation<T>>;
}
//# sourceMappingURL=supervisor.d.ts.map