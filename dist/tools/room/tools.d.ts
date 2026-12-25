import type { Context } from "@earendil-works/chord/context";
import { type ToolExecutionApi, type ToolPark } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import type { RoomListenArgs, RoomListenResult, RoomMessage, RoomSummary } from "rp-harness/contracts";
declare const say: import("@earendil-works/pi-schema").Schema<{
    room?: string | undefined;
    to: string | string[];
    text: string;
    attach?: {
        name: string;
        text?: string | undefined;
        required?: boolean | undefined;
        unreached?: boolean | undefined;
        outline?: string | undefined;
    }[] | undefined;
    wake?: boolean | undefined;
    urgent?: boolean | undefined;
}>;
declare const listen: import("@earendil-works/pi-schema").Schema<{
    room?: string | undefined;
    from?: string | string[] | undefined;
    until?: number | undefined;
    wakeOnQuiescence?: boolean | undefined;
}>;
declare const windowWrite: import("@earendil-works/pi-schema").Schema<{
    window: string;
    part: string;
    text?: string | undefined;
    old?: string | undefined;
    new?: string | undefined;
    all?: boolean | undefined;
    revision?: number | undefined;
    reason?: string | undefined;
}>;
export interface RoomMakeArgs {
    name: string;
    life?: string;
    members?: readonly {
        who: string;
        as?: string;
    }[];
    parts?: readonly {
        name: string;
        text: string;
    }[];
    weighty?: boolean;
}
export interface RoomMembersArgs {
    name: string;
    add?: readonly {
        who: string;
        as?: string;
    }[];
    remove?: readonly string[];
}
export interface RoomRouter {
    actorId(api: ToolExecutionApi, ctx: Context): Promise<string | undefined>;
    say(actorId: string, args: Static<typeof say>, ctx: Context): Promise<RoomMessage>;
    listen(args: RoomListenArgs, api: ToolExecutionApi, ctx: Context): Promise<ToolPark | RoomListenResult | undefined>;
    cancel?(args: Static<typeof listen>, api: ToolExecutionApi, ctx: Context): Promise<void>;
    makeRoom?(actorId: string, args: RoomMakeArgs, ctx: Context): Promise<RoomSummary>;
    changeMembers?(actorId: string, args: RoomMembersArgs, ctx: Context): Promise<RoomSummary>;
    writePart?(actorId: string, args: Static<typeof windowWrite>, ctx: Context): Promise<{
        window: string;
        part: string;
        revision: number;
    }>;
    listRooms?(actorId: string, ctx: Context): Promise<RoomSummary[]>;
    readRoom?(actorId: string, name: string, ctx: Context): Promise<RoomSummary | null>;
}
export declare function createRoomTools(router: RoomRouter, text?: import("../index.ts").TextProvider): (import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    room?: string | undefined;
    to: string | string[];
    text: string;
    attach?: {
        name: string;
        text?: string | undefined;
        required?: boolean | undefined;
        unreached?: boolean | undefined;
        outline?: string | undefined;
    }[] | undefined;
    wake?: boolean | undefined;
    urgent?: boolean | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue> | import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    room?: string | undefined;
    from?: string | string[] | undefined;
    until?: number | undefined;
    wakeOnQuiescence?: boolean | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue> | import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    window: string;
    part: string;
    text?: string | undefined;
    old?: string | undefined;
    new?: string | undefined;
    all?: boolean | undefined;
    revision?: number | undefined;
    reason?: string | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>)[];
export {};
//# sourceMappingURL=tools.d.ts.map