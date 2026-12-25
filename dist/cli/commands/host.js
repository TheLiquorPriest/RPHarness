// PLAN §§2,4,6. Own the daemon only for local links. Close Chord holds
// before stopping Pi workers, including on timeout, EOF and signals.
import { fileURLToPath } from "node:url";
import { enter, leave } from "../tui/render.js";
async function listen(options, serving) {
    const { createRphDaemon } = await import("../../daemon/index.js");
    const { dataDir, faux, workerMode } = options;
    const workerBundlePath = workerMode === "prebuilt"
        ? fileURLToPath(new URL("../../workers/rph-worker.js", import.meta.url)) : undefined;
    return createRphDaemon({ dataDir, faux, workerMode, workerBundlePath,
        host: serving ? options.host : "127.0.0.1", port: serving ? options.port : 0 });
}
export async function execute(command, options, streams, signal) {
    const { output } = streams;
    if (command === "migrate") {
        const { SessionCatalog, migrateSqliteTreeToPostgres } = await import("../../daemon/index.js");
        const catalog = await SessionCatalog.open(options.dataDir);
        try {
            const report = await migrateSqliteTreeToPostgres(options.dataDir, catalog, signal);
            signal.throwIfAborted();
            output.write((options.json ? JSON.stringify(report) :
                "Discovered " + report.discovered + ", indexed " + report.indexed + ", errors " + report.errors.length) + "\n");
            return report.errors.length ? 1 : 0;
        }
        finally {
            await catalog.close();
        }
    }
    let daemon;
    let catalog;
    const interactive = command === "tui" || command === "connect";
    const connection = new AbortController();
    const cancel = () => connection.abort(signal.reason);
    async function connect() {
        signal.throwIfAborted();
        if (!options.url)
            daemon = await listen(options, false);
        signal.throwIfAborted();
        const [{ connectRphDaemon }, { nodeCompression }] = await Promise.all([
            import("rp-harness/client"), import("@earendil-works/chord/compression"),
        ]);
        catalog = await connectRphDaemon({ url: options.url ?? daemon.url, compression: nodeCompression,
            signal: connection.signal, reconnect: interactive });
        return catalog;
    }
    try {
        signal.throwIfAborted();
        if (command === "serve") {
            daemon = await listen(options, true);
            const { url, wsUrl, port } = daemon;
            const pid = process.pid;
            output.write((options.json ? JSON.stringify({ url, wsUrl, port, pid })
                : url + "  " + wsUrl + "  port " + port + "  pid " + pid) + "\n");
            if (!signal.aborted)
                await new Promise(done => signal.addEventListener("abort", () => done(), { once: true }));
            return 0;
        }
        signal.addEventListener("abort", cancel, { once: true });
        if (interactive) {
            // Paint before loading the Chord sandbox code or building a local worker.
            output.write(enter + "\x1b[7m RPH  connecting \x1b[0m");
            try {
                const { direct } = await import("../tui/tty.js");
                return await direct(streams, connect, options.session, signal, cancel);
            }
            finally {
                output.write(leave);
            }
        }
        if (command === "mcp-serve") {
            if (!options.url)
                daemon = await listen(options, false);
            const { serveMcp } = await import("./protocols.js");
            return await serveMcp(options.url ?? daemon.wsUrl, streams, signal);
        }
        const client = await connect();
        // Once attached, give an interrupted turn a chance to abort its own receipt.
        signal.removeEventListener("abort", cancel);
        signal.throwIfAborted();
        if (command === "acp-serve") {
            const { serveAcp } = await import("./protocols.js");
            return await serveAcp(client, streams, signal);
        }
        const { runOnce } = await import("./exec.js");
        return await runOnce(client, options, output, signal);
    }
    finally {
        signal.removeEventListener("abort", cancel);
        try {
            await catalog?.close();
        }
        finally {
            await daemon?.close();
        }
    }
}
//# sourceMappingURL=host.js.map