import { BridgeTerminal, TerminalTheme, type BridgeStart, type LauncherMessage } from "@earendil-works/chord/tui";
import type { CatalogClient } from "rp-harness/client";
import type { RpcStreams } from "../../protocols/index.ts";
export declare function createTtyBridge(stdin: RpcStreams["input"], stdout: RpcStreams["output"]): {
    start: BridgeStart;
    send(message: import("@earendil-works/chord/tui").SandboxMessage): void;
    onMessage(listener: (message: LauncherMessage) => void): void;
    evaluate(source: string, filename: string): void;
    terminal: BridgeTerminal;
    theme: TerminalTheme;
    close: () => void;
};
export declare function direct({ input, output }: RpcStreams, connect: () => Promise<CatalogClient>, sessionId: string | undefined, signal: AbortSignal, cancel: () => void): Promise<number>;
//# sourceMappingURL=tty.d.ts.map