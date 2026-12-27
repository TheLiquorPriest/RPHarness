// CONTRACT-SPEC §6.3. Pi MCP owns framing. PipeTransport lets us supervise
// POSIX descendants past their leader's exit. ACP agents own their login.
import { McpError, PipeTransport, StdioTransport } from "@earendil-works/pi-mcp";
import { buildAcpIsolatedEnv, type AcpIsolatedDirs } from "../acp/isolation.ts";
import type { AcpProvenance } from "../acp-driver/driver.ts";
import { SeatMcp } from "../acp-driver/seat-mcp.ts";
import { AcpJail, openAcpProcess, type AcpProcess } from "./process.ts";
import { configFingerprint, OwnerGate } from "../mcp-client/gate.ts";
import { invalid, object, type Fields } from "../rpc.ts";
import {
  AcpPeer, cancelled, decision, type AcpAgent, type AcpDecision, type AcpInitialize, type AcpLoad,
  type AcpFork, type AcpNew, type AcpPermission, type AcpPrompt, type AcpStop, type AcpUpdate,
} from "./protocol.ts";
export * from "../acp-driver/index.ts";

export type AcpConfig = {
  name: string;
  transport: "acp";
  command: string;
  cwd?: string;
  args?: string[];
  env?: Record<string, string>;
  maxMessageBytes?: number;
  // ACP can start downstream servers itself. Their definitions are part of
  // the same owner approval as this process, never chosen by session input.
  mcpServers?: Fields[];
};

export interface AgyAcpOptions {
  binaryPath?: string;
  cwd?: string;
  extraArgs?: readonly string[];
  isolatedDirs?: AcpIsolatedDirs;
  processPerSession?: boolean;
  env?: Record<string, string>;
}

export function createAgyAcpConfig(options: AgyAcpOptions = {}): AcpConfig {
  const { isolatedDirs, processPerSession, extraArgs, cwd } = options;
  return { name: "agy", transport: "acp", command: options.binaryPath ?? "agy",
    args: ["acp", "--stdio", ...(processPerSession !== false ? ["--process-per-session"] : []),
      // agy requires --app-data-dir to name a subdirectory relative to --gemini-dir.
      ...(isolatedDirs ? ["--app-data-dir", "antigravity-cli", "--gemini-dir", isolatedDirs.geminiDir,
        "--include-default-customizations=false", "--disable-telemetry"] : []), ...(extraArgs ?? [])],
    env: isolatedDirs ? buildAcpIsolatedEnv(isolatedDirs, options.env) : { ...options.env },
    ...(cwd ? { cwd } : {}) };
}

export interface AcpCallbacks {
  onUpdate?(event: AcpUpdate, replay: boolean): void | Promise<void>;
  requestPermission?(request: AcpPermission, signal: AbortSignal): Promise<AcpDecision>;
  onEnd?(sessionId: string, stop?: AcpStop, provenance?: AcpProvenance): void | Promise<void>;
  onClose?(error?: Error): void;
}

// ACP selectors may group choices and may use a peer-specific id for a
// standard category. Discovery and selection must see the same wire values.
export function configOption(info: Fields, category: string) {
  if (!Array.isArray(info.configOptions)) return;
  const config = info.configOptions.find(item => object(item) && (item.id === category || item.category === category));
  if (!object(config)) return;
  const options = Array.isArray(config.options) ? config.options.filter(object).flatMap(option =>
    Array.isArray(option.options) ? option.options.filter(object) : [option]) : [];
  return { id: typeof config.id === "string" ? config.id : category, currentValue: config.currentValue, options };
}

type Turn = { sent: boolean; replay: boolean; controller: AbortController; updates: Promise<void>;
  permissions: Set<Promise<AcpDecision>>; done: PromiseWithResolvers<void>; cancelling?: Promise<void>; error?: unknown };

export class AcpClient {
  readonly #callbacks: AcpCallbacks;
  readonly #transport: PipeTransport | StdioTransport;
  readonly #seat?: SeatMcp;
  readonly #drainMs: number;
  readonly #jail?: string;
  #capabilities?: AcpAgent["agentCapabilities"];
  #process?: AcpProcess;
  readonly #peer: AcpPeer;
  readonly #gate: OwnerGate;
  readonly #config: AcpConfig;
  readonly #turns = new Map<string, Turn>();
  #lifetime?: AbortSignal;
  #starting?: Promise<AcpAgent>;
  #closing?: Promise<void>;

  constructor(config: AcpConfig, gate: OwnerGate, callbacks: AcpCallbacks = {},
    options: { seat?: SeatMcp; reapGraceMs?: number; drainMs?: number; jail?: AcpJail } = {}) {
    this.#config = structuredClone(config);
    this.#gate = gate;
    this.#callbacks = callbacks;
    if (options.seat) {
      this.#seat = options.seat;
      if (this.#config.mcpServers?.some(server => server.name === "rph-seat"))
        throw new Error("acp_duplicate_server");
    }
    const { command, args, env, cwd, maxMessageBytes } = this.#config;
    const grace = options.reapGraceMs ?? 2_000;
    if (!Number.isSafeInteger(grace) || grace < 0 || grace > 2 ** 31 - 1) throw new Error("invalid_reap_grace");
    this.#drainMs = options.drainMs ?? 2_000;
    if (!Number.isSafeInteger(this.#drainMs) || this.#drainMs < 0 || this.#drainMs > 2 ** 31 - 1)
      throw new Error("invalid_acp_drain");
    const owned = options.jail;
    const jail = this.#jail = owned ? AcpJail.path(owned) : this.#seat && SeatMcp.binding(this.#seat).jail;
    if (this.#seat && this.#seat.jail !== jail) throw new Error("acp_invalid_jail");
    this.#transport = process.platform === "win32"
      ? new StdioTransport({ command, args, env, cwd: jail ?? cwd, maxMessageBytes, closeTimeoutMs: grace, inheritEnv: false })
      : new PipeTransport({ maxMessageBytes, closeTimeoutMs: grace, open: async handlers => {
        this.#lifetime!.throwIfAborted();
        return this.#process = openAcpProcess(jail ? { ...this.#config, cwd: jail } : this.#config, handlers, grace,
          error => void this.close(error), owned);
      } });
    this.#peer = new AcpPeer(message => this.#transport.send(message), this.#receive.bind(this));
    this.#transport.onMessage(input => {
      void this.#peer.receive(input).then(reply => {
        if (reply?.id === null) throw new Error("acp_protocol_error");
        if (reply) return this.#transport.send({ ...reply, id: reply.id });
      }).catch(error => this.close(error));
    });
    this.#transport.onError(error => void this.close(error));
    this.#transport.onClose(() => void this.close(new Error("acp_process_exited")));
  }

  get agentCapabilities() { return this.#capabilities && structuredClone(this.#capabilities); }
  get pid() { return this.#transport instanceof StdioTransport ? this.#transport.pid : this.#process?.pid; }

  #revoke = () => { void this.close(new Error("acp_revoked")); };

  async initialize(params: AcpInitialize = { protocolVersion: 1, clientCapabilities: {} }) {
    if (this.#closing) throw new Error("acp_closed");
    if (!this.#starting) {
      this.#lifetime = this.#gate.require(this.#config);
      this.#lifetime.addEventListener("abort", this.#revoke, { once: true });
      this.#starting = this.#transport.start().then(() => this.#peer.request("initialize", params))
        .then(async agent => {
          if (agent.protocolVersion !== 1 || !object(agent.agentCapabilities)) invalid();
          this.#capabilities = structuredClone(agent.agentCapabilities);
          const mcp = this.#capabilities.mcpCapabilities;
          if (this.#seat && !(this.#seat.httpUrl && object(mcp) && mcp.http === true)) {
            await this.#seat.useRelay();
            this.#process?.trackSocket(this.#seat.socket);
          }
          return agent;
        }).catch(async error => { await this.close(error); throw error; });
    }
    return this.#starting;
  }

  #session<T extends AcpNew>(input: T): T {
    this.#gate.require(this.#config);
    const snapshot = structuredClone(input);
    const cwd = this.#jail ?? this.#config.cwd ?? process.cwd();
    if (snapshot.cwd !== cwd || !Array.isArray(snapshot.mcpServers) ||
        configFingerprint(snapshot.mcpServers) !== configFingerprint(this.#config.mcpServers ?? []))
      throw new Error("connection_disabled");
    // Only the driver's locally minted endpoint can supplement the exact
    // owner-approved list. Neither session request can supply or replace it.
    if (this.#seat) snapshot.mcpServers.unshift(this.#seat.httpUrl
      ? SeatMcp.httpBinding(this.#seat).server : SeatMcp.binding(this.#seat).server);
    return snapshot;
  }

  async newSession(input: AcpNew = { cwd: this.#jail ?? this.#config.cwd ?? process.cwd(), mcpServers: this.#config.mcpServers ?? [] }) {
    await this.initialize();
    const request = this.#session(input);
    const result = await this.#peer.request("session/new", request);
    if (typeof result.sessionId !== "string" || !result.sessionId) invalid();
    return result;
  }

  async loadSession(input: AcpLoad) {
    return this.#turn(input.sessionId, () => this.#peer.request("session/load", this.#session(input)), true);
  }

  async forkSession(input: AcpFork) {
    await this.initialize();
    const result = await this.#peer.request("session/fork", this.#session(input));
    if (typeof result.sessionId !== "string" || !result.sessionId || result.sessionId === input.sessionId) invalid();
    return result;
  }

  async setModel(sessionId: string, modelId: string) {
    await this.initialize();
    return this.#peer.request("session/set_model", { sessionId, modelId });
  }

  async setConfigOption(sessionId: string, configId: string, value: string) {
    await this.initialize();
    return this.#peer.request("session/set_config_option", { sessionId, configId, value });
  }

  async prompt(input: AcpPrompt) {
    const request = structuredClone(input);
    return this.#turn(request.sessionId, async turn => {
      await this.initialize();
      if (turn.controller.signal.aborted) return { stopReason: "cancelled" } as AcpStop;
      turn.sent = true;
      const stop = await this.#peer.request("session/prompt", request).catch(error => {
        if (turn.controller.signal.aborted && error instanceof McpError && error.code === -32800)
          return { stopReason: "cancelled" } as AcpStop;
        throw error;
      });
      if (turn.controller.signal.aborted) return { ...stop, stopReason: "cancelled" as const };
      if (!["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"].includes(stop.stopReason)) invalid();
      return stop;
    });
  }

  async #turn<T extends Fields>(sessionId: string, run: (turn: Turn) => Promise<T>, replay = false) {
    if (this.#turns.has(sessionId)) throw new Error("session_busy");
    const turn: Turn = { sent: false, replay, controller: new AbortController(), permissions: new Set(),
      done: Promise.withResolvers<void>(), updates: Promise.resolve() };
    this.#turns.set(sessionId, turn);
    let result: T | undefined;
    try {
      if (replay) await this.initialize();
      result = await run(turn);
      return result;
    } catch (error) {
      // Wake seat barriers even if an earlier host update is still draining.
      if (this.#seat && !replay) void this.close(error instanceof Error ? error : new Error("acp_execution_error"));
      throw error;
    } finally {
      turn.controller.abort();
      await turn.updates;
      await Promise.allSettled(turn.permissions);
      try {
        if (!replay) await this.#callbacks.onEnd?.(sessionId, result as AcpStop | undefined);
        if (turn.error) throw turn.error;
      } finally {
        this.#turns.delete(sessionId);
        turn.done.resolve();
      }
    }
  }

  async #receive(method: string, params: Fields, notification: boolean) {
    const { sessionId, update, options, toolCall } = params;
    if (typeof sessionId !== "string") throw new McpError(-32601, "method_missing");
    const turn = this.#turns.get(sessionId);
    // Model changes can publish their selectors before the next prompt.
    if (!turn && notification && method === "session/update" && object(update) &&
        update.sessionUpdate === "config_option_update")
      return this.#callbacks.onUpdate?.(params as AcpUpdate, false);
    if (!turn || turn.controller.signal.aborted) return cancelled();
    if (notification && method === "session/update") {
      if (!object(update) || typeof update.sessionUpdate !== "string") invalid();
      turn.updates = turn.updates.then(async () => {
        if (!turn.error) await this.#callbacks.onUpdate?.(params as AcpUpdate, turn.replay);
      }).catch(error => { turn.error = error; void this.close(error); });
      return;
    }
    if (notification || method !== "session/request_permission") throw new McpError(-32601, "method_missing");
    if (!object(toolCall) || typeof toolCall.toolCallId !== "string" || !Array.isArray(options) ||
        !options.every(option => object(option) && typeof option.optionId === "string" &&
          typeof option.kind === "string" && typeof option.name === "string") ||
        new Set(options.map(o => o.optionId)).size !== options.length) invalid();
    const request = params as AcpPermission;
    await turn.updates;
    const { signal } = turn.controller;
    if (turn.replay || signal.aborted || turn.error || !this.#callbacks.requestPermission) return cancelled();
    const pending = this.#callbacks.requestPermission(request, signal);
    turn.permissions.add(pending);
    try {
      const answer = await pending;
      return signal.aborted ? cancelled() : decision(request, answer);
    } finally {
      turn.permissions.delete(pending);
    }
  }

  async cancel(sessionId: string) {
    const turn = this.#turns.get(sessionId);
    if (!turn || turn.replay) return;
    return turn.cancelling ??= (async () => {
      const send = turn.sent && !turn.controller.signal.aborted;
      turn.controller.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all([send && this.#peer.notify("session/cancel", { sessionId }), turn.done.promise]),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("acp_cancel_timeout")), this.#drainMs);
          }),
        ]);
      } catch (error) {
        await this.close(error instanceof Error ? error : new Error("acp_cancel_failed"));
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })();
  }

  close(error?: Error): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#closing = Promise.resolve().then(async () => {
      await Promise.all([this.#process?.reap(), this.#transport.close()]);
    });
    this.#lifetime?.removeEventListener("abort", this.#revoke);
    for (const turn of this.#turns.values()) turn.controller.abort();
    this.#peer.close(error);
    this.#callbacks.onClose?.(error);
    return this.#closing;
  }
}
