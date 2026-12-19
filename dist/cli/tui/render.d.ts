import type { BridgeTerminal, TerminalTheme } from "@earendil-works/chord/tui";
import type { RphSessionClient, SessionSummary } from "rp-harness/client";
import { type Channel, type View } from "../../ui/components/multiplex.ts";
export declare const enter = "\u001B[?1049h\u001B[?2004h\u001B[2J\u001B[H";
export declare const leave = "\u001B[0m\u001B[?2004l\u001B[?25h\u001B[?1049l";
export type Screen = {
    terminal: BridgeTerminal;
    theme: TerminalTheme;
    client?: RphSessionClient;
    summary?: SessionSummary;
    title: string;
    notice: string;
    list?: Pick<readonly string[], "length" | "at">;
    stage?: {
        view: View;
        viewer: string;
        room?: Channel;
    };
    thinking?: boolean;
    offset: number;
    input: string[];
    cursor: number;
};
export declare function paint(screen: Screen): {
    readonly kind: "gap";
    readonly after: import("@earendil-works/pi-durable").EntryId;
    readonly upTo: import("@earendil-works/pi-durable").EntryId;
} | {
    readonly kind: "earlier";
} | undefined;
//# sourceMappingURL=render.d.ts.map