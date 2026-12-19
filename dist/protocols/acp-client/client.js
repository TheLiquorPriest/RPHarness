// CONTRACT-SPEC §6.3. Pi MCP owns framing. PipeTransport lets us supervise
// POSIX descendants past their leader's exit. ACP agents own their login.
import { McpError, PipeTransport, StdioTransport } from "@earendil-works/pi-mcp";
import { SeatMcp } from "../acp-driver/seat-mcp.js";
import { openAcpProcess } from "./process.js";
import { configFingerprint } from "../mcp-client/gate.js";
import { invalid, object } from "../rpc.js";
import { AcpPeer, cancelled, decision, } from "./protocol.js";
export * from "../acp-driver/index.js";
export function createAgyAcpConfig(options = {}) {
    return { name: "agy", transport: "acp", command: options.binaryPath ?? "agy",
        args: ["acp", ...(options.extraArgs ?? [])], ...(options.cwd ? { cwd: options.cwd } : {}) };
}
export class AcpClient {
    #callbacks;
    #transport;
    #seat;
    #process;
    #peer;
    #gate;
    #config;
    #turns = new Map();
    #lifetime;
    #starting;
    #closing;
    constructor(config, gate, callbacks = {}, options = {}) {
        this.#config = structuredClone(config);
        this.#gate = gate;
        this.#callbacks = callbacks;
        if (options.seat) {
            this.#seat = SeatMcp.binding(options.seat);
            if (this.#config.mcpServers?.some(server => server.name === this.#seat.server.name))
                throw new Error("acp_duplicate_server");
        }
        const { command, args, env, cwd, maxMessageBytes } = this.#config;
        const grace = options.reapGraceMs ?? 2_000;
        if (!Number.isSafeInteger(grace) || grace < 0 || grace > 2 ** 31 - 1)
            throw new Error("invalid_reap_grace");
        this.#transport = process.platform === "win32"
            ? new StdioTransport({ command, args, env, cwd, maxMessageBytes, closeTimeoutMs: grace, inheritEnv: false })
            : new PipeTransport({ maxMessageBytes, closeTimeoutMs: grace, open: async (handlers) => {
                    this.#lifetime.throwIfAborted();
                    const seat = this.#seat;
                    return this.#process = openAcpProcess(this.#config, handlers, grace, error => void this.close(error), seat && { jail: seat.jail, socket: seat.socket });
                } });
        this.#peer = new AcpPeer(message => this.#transport.send(message), this.#receive.bind(this));
        this.#transport.onMessage(input => {
            void this.#peer.receive(input).then(reply => {
                if (reply?.id === null)
                    throw new Error("acp_protocol_error");
                if (reply)
                    return this.#transport.send({ ...reply, id: reply.id });
            }).catch(error => this.close(error));
        });
        this.#transport.onError(error => void this.close(error));
        this.#transport.onClose(() => void this.close(new Error("acp_process_exited")));
    }
    get pid() { return this.#transport instanceof StdioTransport ? this.#transport.pid : this.#process?.pid; }
    #revoke = () => { void this.close(new Error("acp_revoked")); };
    async initialize(params = { protocolVersion: 1, clientCapabilities: {} }) {
        if (this.#closing)
            throw new Error("acp_closed");
        if (!this.#starting) {
            this.#lifetime = this.#gate.require(this.#config);
            this.#lifetime.addEventListener("abort", this.#revoke, { once: true });
            this.#starting = this.#transport.start().then(() => this.#peer.request("initialize", params))
                .then(agent => {
                if (agent.protocolVersion !== 1 || !object(agent.agentCapabilities))
                    invalid();
                return agent;
            }).catch(async (error) => { await this.close(error); throw error; });
        }
        return this.#starting;
    }
    #session(input) {
        this.#gate.require(this.#config);
        const snapshot = structuredClone(input);
        const cwd = this.#seat?.jail ?? this.#config.cwd ?? process.cwd();
        if (snapshot.cwd !== cwd || !Array.isArray(snapshot.mcpServers) ||
            configFingerprint(snapshot.mcpServers) !== configFingerprint(this.#config.mcpServers ?? []))
            throw new Error("connection_disabled");
        // Only the driver's locally minted endpoint can supplement the exact
        // owner-approved list. Neither session request can supply or replace it.
        if (this.#seat)
            snapshot.mcpServers.unshift(this.#seat.server);
        return snapshot;
    }
    async newSession(input = { cwd: this.#config.cwd ?? process.cwd(), mcpServers: this.#config.mcpServers ?? [] }) {
        const request = this.#session(input);
        await this.initialize();
        const result = await this.#peer.request("session/new", request);
        if (typeof result.sessionId !== "string" || !result.sessionId)
            invalid();
        return result;
    }
    async loadSession(input) {
        const request = this.#session(input);
        return this.#turn(request.sessionId, () => this.#peer.request("session/load", request), true);
    }
    async prompt(input) {
        const request = structuredClone(input);
        return this.#turn(request.sessionId, async (turn) => {
            await this.initialize();
            if (turn.controller.signal.aborted)
                return { stopReason: "cancelled" };
            turn.sent = true;
            const stop = await this.#peer.request("session/prompt", request);
            if (!["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"].includes(stop.stopReason))
                invalid();
            return stop;
        });
    }
    async #turn(sessionId, run, replay = false) {
        if (this.#turns.has(sessionId))
            throw new Error("session_busy");
        const turn = { sent: false, replay, controller: new AbortController(), updates: Promise.resolve() };
        this.#turns.set(sessionId, turn);
        let result;
        try {
            if (replay)
                await this.initialize();
            result = await run(turn);
            return result;
        }
        catch (error) {
            // Wake seat barriers even if an earlier host update is still draining.
            if (this.#seat)
                void this.close(error instanceof Error ? error : new Error("acp_execution_error"));
            throw error;
        }
        finally {
            turn.controller.abort();
            await turn.updates;
            try {
                if (!replay)
                    await this.#callbacks.onEnd?.(sessionId, result);
                if (turn.error)
                    throw turn.error;
            }
            finally {
                this.#turns.delete(sessionId);
            }
        }
    }
    async #receive(method, params, notification) {
        const { sessionId, update, options, toolCall } = params;
        if (typeof sessionId !== "string")
            throw new McpError(-32601, "method_missing");
        const turn = this.#turns.get(sessionId);
        if (!turn || turn.controller.signal.aborted)
            return cancelled();
        if (notification && method === "session/update") {
            if (!object(update) || typeof update.sessionUpdate !== "string")
                invalid();
            turn.updates = turn.updates.then(async () => {
                if (!turn.error)
                    await this.#callbacks.onUpdate?.(params, turn.replay);
            }).catch(error => { turn.error = error; void this.close(error); });
            return;
        }
        if (notification || method !== "session/request_permission")
            throw new McpError(-32601, "method_missing");
        if (!object(toolCall) || typeof toolCall.toolCallId !== "string" || !Array.isArray(options) ||
            !options.every(option => object(option) && typeof option.optionId === "string" &&
                typeof option.kind === "string" && typeof option.name === "string") ||
            new Set(options.map(o => o.optionId)).size !== options.length)
            invalid();
        const request = params;
        await turn.updates;
        const { signal } = turn.controller;
        if (signal.aborted || turn.error || !this.#callbacks.requestPermission)
            return cancelled();
        const answer = await this.#callbacks.requestPermission(request, signal);
        return signal.aborted ? cancelled() : decision(request, answer);
    }
    async cancel(sessionId) {
        const turn = this.#turns.get(sessionId);
        if (!turn || turn.controller.signal.aborted)
            return;
        turn.controller.abort();
        if (turn.sent)
            await this.#peer.notify("session/cancel", { sessionId });
    }
    close(error) {
        if (this.#closing)
            return this.#closing;
        this.#closing = Promise.resolve().then(async () => {
            await Promise.all([this.#process?.reap(), this.#transport.close()]);
        });
        this.#lifetime?.removeEventListener("abort", this.#revoke);
        for (const turn of this.#turns.values())
            turn.controller.abort();
        this.#peer.close(error);
        this.#callbacks.onClose?.(error);
        return this.#closing;
    }
}
//# sourceMappingURL=client.js.map