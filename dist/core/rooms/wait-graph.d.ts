import { type Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import { type WaitGraphDoc, type WaitGraphEdgeRecord } from "rp-harness/contracts";
export declare const WaitGraph: import("@earendil-works/pi-durable").SessionDocToken<WaitGraphDoc>;
declare const cycle: import("@earendil-works/pi-schema").Schema<{
    kind: "cycle_detected";
    cyclePath: string[];
    brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
}>;
declare const wake: import("@earendil-works/pi-schema").Schema<{
    kind: "cycle_detected";
    cyclePath: string[];
    brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
} | {
    kind: "room_idle";
    channelId?: string | undefined;
    idleSeats: string[];
    parkedOnHumanSeats: string[];
    faultedSeats: {
        seatId: string;
        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
        message: string;
        retryable: boolean;
        at: number;
    }[];
} | {
    kind: "preempted";
    reason: "priority_escalation" | "urgent_steer";
    message: {
        id: number;
        roomId: string;
        actorId: string;
        text: string;
        at: number;
        delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
        stage?: string | undefined;
    };
}>;
export declare const WaitGraphWakeSignal: import("@earendil-works/pi-durable").SignalToken<{
    kind: "cycle_detected";
    cyclePath: string[];
    brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
} | {
    kind: "room_idle";
    channelId?: string | undefined;
    idleSeats: string[];
    parkedOnHumanSeats: string[];
    faultedSeats: {
        seatId: string;
        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
        message: string;
        retryable: boolean;
        at: number;
    }[];
} | {
    kind: "preempted";
    reason: "priority_escalation" | "urgent_steer";
    message: {
        id: number;
        roomId: string;
        actorId: string;
        text: string;
        at: number;
        delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
        stage?: string | undefined;
    };
}>;
type Cycle = Static<typeof cycle>;
type Wake = Static<typeof wake>;
type Waiter = {
    taskId?: number;
    room?: {
        barrierId: string;
        channelId: string;
        seatIds: string[];
        wakeOnQuiescence: boolean;
    };
};
export declare const Waiters: import("@earendil-works/pi-durable").SessionDocToken<{
    byNode: Record<string, Waiter>;
}>;
export declare function waitPriority(id: ConversationId, standing: boolean): 10 | 50 | 100;
export declare function assertNotHelperAncestorWait(tx: Tx, conversationId: ConversationId, targetConversationIds: readonly ConversationId[]): Promise<void>;
export declare function cancelBarrier(tx: Tx, id: string): Promise<void>;
export declare function clearWaitEdge(tx: Tx, waiterNodeId: string, signalKey?: string): Promise<boolean>;
export declare function prepareMailboxAdvance(tx: Tx, nodes: readonly string[]): Promise<() => void>;
type Delivery = {
    taskId: number;
    signalKey: string;
    payload: Wake;
};
export declare function signalWaiters(tx: Tx, deliveries: Delivery[]): Promise<void>;
export declare function registerWaitEdge(tx: Tx, edge: WaitGraphEdgeRecord, opts?: {
    taskId?: TaskId;
    room?: Waiter["room"];
    onVictim?: (victim: WaitGraphEdgeRecord, cyclePath: string[], brokenEdge: Cycle["brokenEdge"]) => Promise<void> | void;
}): Promise<{
    readonly ok: false;
    readonly status: "cycle_detected";
    readonly cyclePath: string[];
    readonly brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
} | {
    readonly status?: undefined;
    readonly cyclePath?: undefined;
    readonly brokenEdge?: undefined;
    readonly ok: true;
}>;
export declare function hostWait<T>(harness: Harness, ctx: Context, prepare: (tx: Tx, signalKey: string) => Promise<WaitGraphEdgeRecord>, run: (cycle: Promise<Cycle>, settled: (target: string) => Promise<void>) => Promise<T>): Promise<T | {
    kind: "cycle_detected";
    cyclePath: string[];
    brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
}>;
export {};
//# sourceMappingURL=wait-graph.d.ts.map