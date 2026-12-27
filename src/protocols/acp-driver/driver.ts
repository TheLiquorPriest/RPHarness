// CONTRACT-SPEC §§2.2, 6.3. Pi Durable owns the conversation and Pi MCP
// the wire. Only the host knows the seat's grants and fault transaction.
import { resolve } from "node:path";
import { AcpJail } from "../acp-client/process.ts";
import { McpError } from "@earendil-works/pi-mcp";
import { AcpClient, configOption, type AcpCallbacks, type AcpConfig } from "../acp-client/client.ts";
import { cancelled, type AcpContent, type AcpStop } from "../acp-client/protocol.ts";
import type { OwnerGate } from "../mcp-client/gate.ts";
import type { McpDispatcher } from "../mcp-server/protocol.ts";
import { object, type Fields } from "../rpc.ts";
import { SeatMcp } from "./seat-mcp.ts";

export type AcpSeatFault = {
  readonly seatId: string;
  readonly code: "auth_expired" | "quota_exceeded" | "process_exited" | "transport_lost" | "cancelled" | "schema_invalid" | "policy_refusal" | "invalid_effort" | "execution_error";
  readonly message: string;
  readonly retryable: boolean;
  readonly at: number;
};

export type AcpProvenance = {
  readonly provider: string;
  readonly model?: string;
  readonly effort?: string;
  readonly timestamp: number;
};

export interface AcpSeatOptions {
  seatId: string;
  config: AcpConfig;
  gate: OwnerGate;
  runDir: string;
  // Supply only this seat's actions. Each call carries seatId as principal.
  dispatcher: McpDispatcher;
  onFault(fault: AcpSeatFault): void | Promise<void>;
  callbacks?: AcpCallbacks;
  sessionId?: string;
  forkFrom?: string;
  recoverMissingSession?: boolean;
  transport?: "http" | "uds";
  drainMs?: number;
  signal?: AbortSignal;
  reapGraceMs?: number;
}

function missingSession(error: unknown) {
  if (!(error instanceof McpError)) return false;
  const data = object(error.data) ? error.data : {};
  return [error.message, data.code, data.type, data.reason].some(value =>
    typeof value === "string" && /^session[ _-]not[ _-]found(?:$|:)/i.test(value));
}

export function faultCode(error: unknown): AcpSeatFault["code"] {
  if (!(error instanceof Error)) return "execution_error";
  if (error.message === "schema_invalid" || error.message === "policy_refusal" || error.message === "invalid_effort" ||
      error.message === "auth_expired" || error.message === "quota_exceeded" || error.message === "process_exited" ||
      error.message === "transport_lost" || error.message === "cancelled")
    return error.message;
  if (error instanceof McpError) {
    const data = object(error.data) ? error.data : {};
    const reason = [error.message, data.code, data.type, data.status].join(" ");
    if (error.code === -32000 || error.code === 401 ||
        /\b(?:oauth|auth(?:entication)?)(?:\b|_)|unauthori[sz]ed|sign.in|token.expired|\b401\b/i.test(reason))
      return "auth_expired";
    if (error.code === 429 || /quota|rate.limit|resource.exhausted|\b429\b/i.test(reason)) return "quota_exceeded";
  }
  if (error.message === "acp_process_exited") return "process_exited";
  if (error.message === "acp_transport_lost") return "transport_lost";
  if (error.name === "AbortError" || error.message === "acp_revoked" || error.message === "acp_closed")
    return "cancelled";
  return "execution_error";
}

async function settled(...work: Promise<void>[]) {
  const failed = (await Promise.allSettled(work)).find(item => item.status === "rejected");
  if (failed) throw failed.reason;
}

export class AcpSeatDriver {
  readonly #options: AcpSeatOptions;
  readonly #client: AcpClient;
  readonly #seat: SeatMcp;
  readonly #jail: AcpJail;
  #sessionId!: string;
  #attachment: "new" | "load" | "fork" = "new";
  #sessionInfo: Fields = {};
  #loading?: Fields;
  #model?: string;
  #effort?: string;
  #completed?: AcpProvenance;
  #interrupt?: (error: unknown) => void;
  #fault?: Promise<void>;
  #closing?: Promise<void>;

  private constructor(options: AcpSeatOptions, seat: SeatMcp, jail: AcpJail) {
    this.#jail = jail;
    this.#options = options;
    this.#seat = seat;
    const { config, gate, callbacks, reapGraceMs } = options;
    this.#client = new AcpClient(config, gate, {
      onUpdate: (event, replay) => {
        if (replay && this.#loading) {
          // A sparse load response may rely on selectors sent during replay.
          // Do not publish them to the previous session if the load fails.
          const { configOptions, models } = event.update;
          if (Array.isArray(configOptions)) this.#loading.configOptions = configOptions;
          if (object(models)) this.#loading.models = models;
        } else if (event.sessionId === this.#sessionId) this.#reported(event.update);
        else return;
        return callbacks?.onUpdate?.(event, replay);
      },
      requestPermission: async (request, signal) =>
        callbacks?.requestPermission ? callbacks.requestPermission(request, signal) : cancelled(),
      onEnd: (id, stop) => {
        if (stop) {
          this.#reported(stop);
          this.#completed = Object.freeze({ provider: "acp/" + config.name, model: this.#model,
            effort: this.#effort, timestamp: Date.now() });
        }
        return callbacks?.onEnd?.(id, stop, this.#completed);
      },
      onClose: error => {
        if (!this.#closing && error) this.#fail(error);
        callbacks?.onClose?.(error);
      },
    }, { seat, jail, reapGraceMs, drainMs: options.drainMs });
  }

  static async mountSeat(input: AcpSeatOptions) {
    const options = { ...input, config: structuredClone(input.config) };
    const { seatId, config, gate, dispatcher, signal, sessionId } = options;
    const lifetime = gate.require(config);
    signal?.throwIfAborted();
    if (process.platform === "win32") throw new Error("acp_posix_required");
    if (!seatId || /[\/\\\0]/.test(seatId)) throw new Error("invalid_seat_id");
    const runDir = resolve(options.runDir);
    const workspace = await AcpJail.open(runDir);
    const jail = AcpJail.path(workspace);
    let seat: SeatMcp | undefined, driver: AcpSeatDriver | undefined;
    try {
      seat = options.transport === "uds" ? await SeatMcp.open(runDir, jail, seatId, dispatcher)
        : await SeatMcp.openHttp(jail, seatId, dispatcher);
      lifetime.throwIfAborted();
      signal?.throwIfAborted();
      driver = new AcpSeatDriver(options, seat, workspace);
      signal?.addEventListener("abort", driver.#abort, { once: true });
      await driver.#attach(sessionId, options.forkFrom, options.recoverMissingSession);
      lifetime.throwIfAborted();
      signal?.throwIfAborted();
      return driver;
    } catch (error) {
      if (driver) {
        driver.#fail(error);
        await driver.close();
      } else {
        try { await seat?.close(); }
        finally { await workspace.close(); }
      }
      throw error;
    }
  }

  get sessionId() { return this.#sessionId; }
  get attachment() { return this.#attachment; }
  get sessionInfo() { return structuredClone(this.#sessionInfo); }
  get agentCapabilities() { return this.#client.agentCapabilities; }
  get closed() { return !!this.#closing; }
  get pid() { return this.#client.pid; }

  #request() { return { cwd: this.#seat.jail, mcpServers: this.#options.config.mcpServers ?? [] }; }

  #attached(kind: "new" | "load" | "fork", id: string, result: Fields) {
    const resume = kind === "load" && this.#sessionId === id;
    const { models, configOptions, ...metadata } = result;
    this.#sessionInfo = { ...(resume && this.#sessionInfo), ...metadata };
    if (!resume) this.#model = this.#effort = undefined;
    this.#sessionId = id;
    this.#attachment = kind;
    this.#reported(result);
  }

  async #attach(sessionId?: string, forkFrom?: string, recoverMissing = false) {
    const { agentCapabilities } = await this.#client.initialize();
    const capabilities = agentCapabilities.sessionCapabilities;
    if (forkFrom && object(capabilities) && capabilities.fork) {
      try {
        await this.forkSession(forkFrom);
        return;
      } catch (error) {
        if (!(error instanceof McpError && error.code === -32601) &&
            !(recoverMissing && missingSession(error))) throw error;
        this.#seat.rebind(this.#options.dispatcher);
      }
    } else if (!forkFrom && sessionId !== undefined) {
      this.#loading = {};
      try {
        const info = await this.#client.loadSession({ ...this.#request(), sessionId });
        this.#attached("load", sessionId, { ...this.#loading, ...info });
        return;
      } catch (error) {
        if (!recoverMissing || !missingSession(error)) throw error;
        this.#seat.rebind(this.#options.dispatcher);
      } finally { this.#loading = undefined; }
    }
    const result = await this.#client.newSession(this.#request());
    this.#attached("new", result.sessionId, result);
  }

  async reattach(dispatcher: McpDispatcher, sessionId?: string, forkFrom?: string) {
    if (this.#interrupt || this.#closing) throw new Error("acp_unavailable");
    this.#options.dispatcher = dispatcher;
    this.#seat.rebind(dispatcher);
    await this.#attach(sessionId, forkFrom, true);
  }

  async forkSession(sessionId = this.#sessionId) {
    const result = await this.#client.forkSession({ ...this.#request(), sessionId });
    this.#attached("fork", result.sessionId, result);
    return result;
  }

  async setModel(modelId: string) {
    const prior = this.#sessionInfo.configOptions;
    const result = await this.#client.setModel(this.#sessionId, modelId);
    this.#reported(result, modelId, prior);
    return result;
  }

  async setConfigOption(configId: string, value: string) {
    const prior = this.#sessionInfo.configOptions;
    const model = configId === "model" || configId === configOption(this.#sessionInfo, "model")?.id;
    const result = await this.#client.setConfigOption(this.#sessionId, configId, value);
    if (configId === "thought_level" || configId === configOption(this.#sessionInfo, "thought_level")?.id)
      this.#effort = value;
    this.#reported(result, model ? value : undefined, prior);
    return result;
  }

  toolsChanged() { this.#seat.toolsChanged(); }

  cancel() { return this.#client.cancel(this.#sessionId); }

  // ACP's session models, config_option_update and per-turn metadata are
  // authoritative. Leave unreported values absent rather than guessing.
  #reported(info: Fields, selected?: string, prior?: unknown) {
    const session = this.#sessionInfo;
    const models = object(info.models) ? info.models : undefined;
    if (models) session.models = { ...(object(session.models) ? session.models : {}), ...models };
    const current = models?.currentModelId ?? configOption(info, "model")?.currentValue ?? selected;
    if (typeof current === "string") {
      // A successful switch may return no selectors. Discard the old effort
      // unless a config_option_update already replaced it during the call.
      if (current !== this.#model && object(session.models) && Array.isArray(session.models.availableModels) &&
          session.models.availableModels.length && !Array.isArray(info.configOptions) &&
          (!selected || session.configOptions === prior)) {
        this.#effort = undefined;
        if (Array.isArray(session.configOptions))
          session.configOptions = session.configOptions.filter(option => !object(option) ||
            (option.id !== "thought_level" && option.category !== "thought_level"));
      }
      this.#model = current;
      if (object(session.models)) session.models.currentModelId = current;
    }
    if (Array.isArray(info.configOptions)) {
      session.configOptions = structuredClone(info.configOptions);
      const value = configOption(info, "thought_level")?.currentValue ?? configOption(info, "effort")?.currentValue;
      this.#effort = typeof value === "string" ? value : undefined;
    }
    for (const fields of [info, info._meta]) {
      if (!object(fields)) continue;
      if (typeof fields.model === "string") this.#model = fields.model;
      if (typeof fields.effort === "string") this.#effort = fields.effort;
    }
  }

  async prompt(prompt: AcpContent[], signal?: AbortSignal): Promise<AcpStop & { readonly provenance: AcpProvenance }> {
    if (this.#closing) throw new Error("acp_closed");
    if (this.#interrupt) throw new Error("session_busy");
    signal?.throwIfAborted();
    const cancel = () => { void this.cancel().catch(error => this.#fail(error)); };
    const interrupted = Promise.withResolvers<never>();
    this.#interrupt = interrupted.reject;
    this.#completed = undefined;
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const stop = await Promise.race([
        this.#client.prompt({ sessionId: this.#sessionId, prompt }), interrupted.promise,
      ]);
      await this.#fault;
      return { ...stop, provenance: this.#completed! };
    } catch (error) {
      this.#fail(error);
      await this.#fault;
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      this.#interrupt = undefined;
    }
  }

  #abort = () => this.#fail(new DOMException("acp_cancelled", "AbortError"));

  #fail(error: unknown) {
    if (this.#fault) return;
    const code = faultCode(error);
    // Never persist raw executable output, OAuth details or transport secrets.
    const message = error instanceof McpError ? code + " (" + error.code + ")" : code;
    const fault = Object.freeze({ seatId: this.#options.seatId, code, message, retryable: true, at: Date.now() });
    this.#fault = Promise.resolve().then(() => this.#options.onFault(fault));
    this.#interrupt?.(error);
    void this.#shutdown().catch(() => { /* close() retains the rejection for its owner. */ });
  }

  #shutdown() {
    if (this.#closing) return this.#closing;
    this.#options.signal?.removeEventListener("abort", this.#abort);
    const cleanup = settled(this.#seat.close(), this.#client.close())
      .finally(() => this.#jail.close());
    return this.#closing = this.#fault ? settled(cleanup, this.#fault) : cleanup;
  }

  close(): Promise<void> {
    if (this.#interrupt && !this.#fault) this.#abort();
    return this.#shutdown();
  }

  dispose() { return this.close(); }
}
