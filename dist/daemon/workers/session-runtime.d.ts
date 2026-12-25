import { type Host, type Implementation, type Self } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import { type CoreSession, type CoreDependencies } from "../../core/index.ts";
import { type HarnessOptions, type Storage } from "@earendil-works/pi-durable";
import { RoomContract, SessionContract, type EntryProvenance } from "rp-harness/contracts";
import type { Sql } from "postgres";
import { type RphToolsOptions } from "../../tools/window/tools.ts";
import { type HostModelBridge } from "./host-bridge.ts";
import { createSessionEventStream } from "./event-stream.ts";
import { createSessionControls } from "./session-controls.ts";
import { workerInput } from "./session-helpers.ts";
import { ApprovalSignal, Cell, QuestionSignal, type Start } from "./supervisor.ts";
export { ApprovalSignal, QuestionSignal };
export declare const SessionBindings: import("@earendil-works/pi-durable").SessionDocToken<{
    bySession: Record<string, number>;
    byConversation?: Record<string, string>;
}>;
export declare const ProvenanceDoc: import("@earendil-works/pi-durable").RewindableConversationDocToken<{
    byEntryId: Record<string, EntryProvenance>;
}>;
type Runtime = CoreSession & {
    publicGraph: Cell<import("@earendil-works/pi-durable").TaskGraph>;
    start: Start;
    eventStream: ReturnType<typeof createSessionEventStream>;
    controls: ReturnType<typeof createSessionControls>;
    refreshSettings(): Promise<void>;
    hostModels?: HostModelBridge;
    pgSql?: Sql;
    submitInput: ReturnType<typeof workerInput>;
};
export interface SessionExtensions {
    storage?: Storage;
    core?: CoreDependencies;
    tools?: Partial<Omit<RphToolsOptions, "harness">>;
    getHost?: () => Host | undefined;
    options?(start: Start, defaults: HarnessOptions): HarnessOptions;
    session?(runtime: Runtime, self: Self): Partial<Implementation<typeof SessionContract>>;
    room?(runtime: Runtime, roomId: string, self: Self): Implementation<typeof RoomContract>;
}
export declare function createSessionWorkerFacet(runtime: Runtime, extensions?: SessionExtensions, onTrackConversation?: (conversationId: number, ctx: Context, isFresh?: boolean) => Promise<void> | void): import("@earendil-works/chord").Facet<import("@earendil-works/chord").Principal>;
export declare function openSessionWorker(start: Start, ctx: Context, extensions?: SessionExtensions): Promise<{
    facet: import("@earendil-works/chord").Facet<import("@earendil-works/chord").Principal>;
    submitInput: ({ conversationId, content, runEpochId, ...options }: Omit<{
        readonly requestId?: string;
        readonly notify?: import("@earendil-works/pi-durable").SubmissionNotify;
    } & {
        readonly type: "input";
        readonly content: import("@earendil-works/pi-durable").UserInput;
        readonly whenBusy?: "steer" | "followUp" | "reject";
        readonly whenIdle?: "reject";
        readonly onAbort?: "withdraw" | "keep";
        readonly entry?: import("@earendil-works/pi-durable").InputEntry;
    }, "type"> & {
        conversationId?: number;
        runEpochId?: string;
    }, ctx: Context) => Promise<import("@earendil-works/pi-durable").Submission>;
    busy: Cell<{
        tasks: number;
    }>;
    readyGuidance: (callCtx?: Context) => Promise<void>;
    resume: () => void;
    close(context: Context): Promise<void>;
}>;
//# sourceMappingURL=session-runtime.d.ts.map