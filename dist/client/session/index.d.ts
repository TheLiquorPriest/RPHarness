import type { Host, Reference } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import type { NativeWatchable, Watchable } from "@earendil-works/chord/watch";
import { RoomContract, SessionContract, type RphSessionClient, type SessionSnapshot, type SessionTranscript } from "rp-harness/contracts";
type Status = SessionSnapshot["status"];
type SessionRef = Reference<typeof SessionContract>;
type RoomArgs<M extends keyof Reference<typeof RoomContract>> = Reference<typeof RoomContract>[M] extends (args: infer A, ctx: Context) => unknown ? A : never;
export interface SessionClient extends RphSessionClient {
    getSnapshot(): SessionSnapshot & {
        lastEventSeq: number;
    };
    openRoom(roomId: string): Promise<RoomClient>;
    openChild(conversationId: number, transcript?: SessionTranscript): Promise<SessionClient>;
}
export type RoomClient = Awaited<ReturnType<typeof openRoomClient>>;
export declare function statusOf(ref: Pick<SessionRef, "state">): Status;
export declare function lifetime(parent?: Context): {
    context: Context;
    own: (dispose: () => void) => void;
    observe: <T extends {
        status: Status;
    }>(sources: (Watchable<unknown> | NativeWatchable<unknown>)[], read: () => T, changed?: (next: T, previous: T) => void) => Promise<{
        refresh: (expired?: boolean) => void;
        getSnapshot: () => T;
        subscribe(listener: () => void): () => boolean;
    }>;
    cancel: (reason?: unknown) => void;
    close: () => Promise<void>;
};
export declare function openRoomClient(host: Host, id: string, roomId: string, parent?: Context): Promise<{
    getSnapshot: () => {
        room: {
            id: string;
            members: string[];
            observers?: string[] | undefined;
            parts: Record<string, string>;
            revision: number;
            messageCount: number;
            archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
        };
        status: "connecting" | "disconnected" | "failed" | "live";
    };
    subscribe: (listener: () => void) => () => boolean;
    close: () => Promise<void>;
    postMessage: (args: RoomArgs<"postMessage">) => Promise<{
        id: number;
        roomId: string;
        actorId: string;
        text: string;
        at: number;
        delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
        stage?: string | undefined;
    }>;
    listMessages: (args?: RoomArgs<"listMessages">) => Promise<{
        id: number;
        roomId: string;
        actorId: string;
        text: string;
        at: number;
        delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
        stage?: string | undefined;
    }[]>;
    updatePart: (args: RoomArgs<"updatePart">) => Promise<boolean>;
    addMember: (args: RoomArgs<"addMember">) => Promise<boolean>;
    removeMember: (args: RoomArgs<"removeMember">) => Promise<boolean>;
}>;
type SessionScope = () => Record<string, string> | undefined;
export declare function openSessionClient(host: Host, id: string, parent?: Context, sessionScope?: SessionScope, transcript?: SessionTranscript): Promise<SessionClient>;
export {};
//# sourceMappingURL=index.d.ts.map