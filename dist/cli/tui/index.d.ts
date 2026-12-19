import { type BridgeTerminal, type TerminalTheme } from "@earendil-works/chord/tui";
import { type RphCatalogClient } from "rp-harness/client";
type Mount = {
    terminal: BridgeTerminal;
    theme: TerminalTheme;
    catalog: RphCatalogClient | Promise<RphCatalogClient>;
    sessionId?: string;
    ownsScreen?: boolean;
    onExit(code: number): void;
};
export declare function runRphTui({ terminal, theme, catalog, sessionId, ownsScreen, onExit }: Mount): {
    ready: Promise<void>;
    close: (code?: number) => Promise<number>;
    done: Promise<number>;
};
export declare function startRphTuiRuntime(sessionId?: string): Promise<import("@earendil-works/chord/tui").TerminalRuntime<import("@earendil-works/chord").Principal>>;
export {};
//# sourceMappingURL=index.d.ts.map