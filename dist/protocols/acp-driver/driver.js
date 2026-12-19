// CONTRACT-SPEC §§2.2, 6.3. Pi Durable owns the conversation and Pi MCP
// the wire. Only the host knows the seat's grants and fault transaction.
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { McpError } from "@earendil-works/pi-mcp";
import { AcpClient } from "../acp-client/client.js";
import { cancelled } from "../acp-client/protocol.js";
import { object } from "../rpc.js";
import { SeatMcp } from "./seat-mcp.js";
function faultCode(error) {
    if (!(error instanceof Error))
        return "execution_error";
    if (error instanceof McpError) {
        const data = object(error.data) ? error.data : {};
        const reason = [error.message, data.code, data.type, data.status].join(" ");
        if (error.code === -32000 || error.code === 401 ||
            /\b(?:oauth|auth(?:entication)?)(?:\b|_)|unauthori[sz]ed|sign.in|token.expired|\b401\b/i.test(reason))
            return "auth_expired";
        if (error.code === 429 || /quota|rate.limit|resource.exhausted|\b429\b/i.test(reason))
            return "quota_exceeded";
    }
    if (error.message === "acp_process_exited")
        return "process_exited";
    if (error.message === "acp_transport_lost")
        return "transport_lost";
    if (error.name === "AbortError" || error.message === "acp_revoked" || error.message === "acp_closed")
        return "cancelled";
    return "execution_error";
}
async function settled(...work) {
    const failed = (await Promise.allSettled(work)).find(item => item.status === "rejected");
    if (failed)
        throw failed.reason;
}
export class AcpSeatDriver {
    #options;
    #client;
    #seat;
    #sessionId;
    #model;
    #effort;
    #completed;
    #interrupt;
    #fault;
    #closing;
    constructor(options, seat) {
        this.#options = options;
        this.#seat = seat;
        const { config, gate, callbacks, reapGraceMs } = options;
        this.#client = new AcpClient(config, gate, {
            onUpdate: (event, replay) => {
                this.#reported(event.update);
                return callbacks?.onUpdate?.(event, replay);
            },
            requestPermission: async (request, signal) => callbacks?.requestPermission ? callbacks.requestPermission(request, signal) : cancelled(),
            onEnd: (id, stop) => {
                if (stop) {
                    this.#reported(stop);
                    this.#completed = Object.freeze({ provider: "acp/" + config.name, model: this.#model,
                        effort: this.#effort, timestamp: Date.now() });
                }
                return callbacks?.onEnd?.(id, stop, this.#completed);
            },
            onClose: error => {
                if (!this.#closing && error)
                    this.#fail(error);
                callbacks?.onClose?.(error);
            },
        }, { seat, reapGraceMs });
    }
    static async mountSeat(input) {
        const options = { ...input, config: structuredClone(input.config) };
        const { seatId, config, gate, dispatcher, signal, sessionId } = options;
        const lifetime = gate.require(config);
        signal?.throwIfAborted();
        if (process.platform === "win32")
            throw new Error("acp_posix_required");
        if (!seatId || /[\/\\\0]/.test(seatId))
            throw new Error("invalid_seat_id");
        const runDir = resolve(options.runDir);
        const jail = await mkdtemp(join(runDir, "acp-jail-" + seatId + "-"));
        let seat, driver;
        try {
            await chmod(jail, 0o700);
            seat = await SeatMcp.open(runDir, jail, seatId, dispatcher);
            lifetime.throwIfAborted();
            signal?.throwIfAborted();
            driver = new AcpSeatDriver(options, seat);
            signal?.addEventListener("abort", driver.#abort, { once: true });
            const request = { cwd: jail, mcpServers: config.mcpServers ?? [] };
            if (sessionId !== undefined) {
                driver.#sessionId = sessionId;
                driver.#reported(await driver.#client.loadSession({ ...request, sessionId }));
            }
            else {
                const result = await driver.#client.newSession(request);
                driver.#sessionId = result.sessionId;
                driver.#reported(result);
            }
            lifetime.throwIfAborted();
            signal?.throwIfAborted();
            return driver;
        }
        catch (error) {
            if (driver) {
                driver.#fail(error);
                await driver.close();
            }
            else {
                await seat?.close();
                await rm(jail, { force: true, recursive: true });
            }
            throw error;
        }
    }
    get sessionId() { return this.#sessionId; }
    get pid() { return this.#client.pid; }
    // ACP's session models, config_option_update and per-turn metadata are
    // authoritative. Leave unreported values absent rather than guessing.
    #reported(info) {
        if (object(info.models) && typeof info.models.currentModelId === "string")
            this.#model = info.models.currentModelId;
        if (Array.isArray(info.configOptions)) {
            for (const option of info.configOptions) {
                if (!object(option) || typeof option.currentValue !== "string")
                    continue;
                if (option.category === "model")
                    this.#model = option.currentValue;
                if (option.category === "thought_level" || option.id === "effort")
                    this.#effort = option.currentValue;
            }
        }
        for (const fields of [info, info._meta]) {
            if (!object(fields))
                continue;
            if (typeof fields.model === "string")
                this.#model = fields.model;
            if (typeof fields.effort === "string")
                this.#effort = fields.effort;
        }
    }
    async prompt(prompt, signal) {
        if (this.#closing)
            throw new Error("acp_closed");
        if (this.#interrupt)
            throw new Error("session_busy");
        if (signal?.aborted) {
            this.#abort();
            await this.#fault;
            signal.throwIfAborted();
        }
        const interrupted = Promise.withResolvers();
        this.#interrupt = interrupted.reject;
        this.#completed = undefined;
        signal?.addEventListener("abort", this.#abort, { once: true });
        try {
            const stop = await Promise.race([
                this.#client.prompt({ sessionId: this.#sessionId, prompt }), interrupted.promise,
            ]);
            if (stop.stopReason === "cancelled")
                this.#abort();
            await this.#fault;
            return { stopReason: stop.stopReason, provenance: this.#completed };
        }
        catch (error) {
            this.#fail(error);
            await this.#fault;
            throw error;
        }
        finally {
            signal?.removeEventListener("abort", this.#abort);
            this.#interrupt = undefined;
        }
    }
    #abort = () => this.#fail(new DOMException("acp_cancelled", "AbortError"));
    #fail(error) {
        if (this.#fault)
            return;
        const code = faultCode(error);
        // Never persist raw executable output, OAuth details or transport secrets.
        const message = error instanceof McpError ? code + " (" + error.code + ")" : code;
        const fault = Object.freeze({ seatId: this.#options.seatId, code, message, retryable: true, at: Date.now() });
        this.#fault = Promise.resolve().then(() => this.#options.onFault(fault));
        this.#interrupt?.(error);
        void this.#shutdown().catch(() => { });
    }
    #shutdown() {
        if (this.#closing)
            return this.#closing;
        this.#options.signal?.removeEventListener("abort", this.#abort);
        const cleanup = settled(this.#seat.close(), this.#client.close())
            .finally(() => rm(this.#seat.jail, { recursive: true, force: true }));
        return this.#closing = this.#fault ? settled(cleanup, this.#fault) : cleanup;
    }
    close() {
        if (this.#interrupt && !this.#fault)
            this.#abort();
        return this.#shutdown();
    }
    dispose() { return this.close(); }
}
//# sourceMappingURL=driver.js.map