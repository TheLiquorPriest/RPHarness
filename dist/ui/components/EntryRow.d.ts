import type { ComponentChildren } from "preact";
import type { LiveState } from "@earendil-works/pi-durable";
import type { EntryRecord } from "rp-harness/client";
import type { ChatProps } from "../hooks/useClient.ts";
export declare function Prose({ text }: {
    text: string;
}): import("preact").JSX.Element;
export declare function liveState(session: ChatProps["session"]): LiveState;
export declare function Streaming({ session, speakerName }: Pick<ChatProps, "session" | "speakerName">): import("preact").JSX.Element | null;
export declare function entryText(entry: EntryRecord): string;
export declare function EntryRow({ entry, multiplex, session, slots, speakerName, models, provenance, pairedResults, children, }: ChatProps & {
    entry: EntryRecord;
    pairedResults?: ReadonlyMap<string, EntryRecord>;
    children?: ComponentChildren;
}): import("preact").JSX.Element | null;
//# sourceMappingURL=EntryRow.d.ts.map