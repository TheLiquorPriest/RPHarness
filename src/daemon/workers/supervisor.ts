// PLAN §§2.1, 2.1.1.10. Shared worker IPC protocol and Chord Watch cells.
// Sessions use PostgreSQL per-session_id MVCC isolation (zero SQLite file locks).
import type { Host, Link, NativeObservation, PluginFacet, Watchable } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { Watch } from "@earendil-works/chord/watch";
import { defineSignal, type ModelRef } from "@earendil-works/pi-durable";
import { bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { HostGuidanceRoots, HostModelInfo, HostToolSpec, JsonObject, WorkerStatusRecord } from "rp-harness/contracts";
import type { SessionCatalog } from "../catalog/index.ts";

export const ApprovalSignal = defineSignal({ name: "rph.approval", version: 1,
  schema: obj({ digest: str(), approved: bool(), callId: opt(str()), expectedRevision: opt(int()),
    decision: opt(oneOf(["approve", "deny", "approve_spend_limit", "end_job"])), nextSpendLimitUsd: opt(num()) }) });
export const QuestionSignal = defineSignal({ name: "rph.question", version: 1,
  schema: obj({ answer: str(), callId: opt(str()), expectedRevision: opt(int()),
    action: opt(oneOf(["pass_empty", "answer"])) }) });

export type WorkerMap = Record<string, WorkerStatusRecord>;
export type FauxStep =
  | string
  | {
      actor?: string;
      text?: string;
      thinking?: string;
      calls?: Array<{ id?: string; name: string; args: JsonObject }>;
      error?: string;
    };

export type Start = {
  id: string;
  pgUrl?: string;
  dataDir: string;
  dbPath?: string;
  conversationId?: number;
  scope?: Record<string, string>;
  hostTools?: readonly HostToolSpec[];
  hostModels?: readonly HostModelInfo[];
  hasHostModels?: boolean;
  hasHostGuidanceOverlay?: boolean;
  guidanceRoots?: HostGuidanceRoots;
  model?: ModelRef;
  thinkingLevel?: string;
  faux?: boolean | FauxStep[];
};

export type ToWorkerMsg =
  | { kind: "open"; channelId: string; start: Start }
  | { kind: "frame"; channelId: string; bytes: Uint8Array }
  | { kind: "close"; channelId: string }
  | { kind: "shutdown" };

export type FromWorkerMsg =
  | { kind: "frame"; channelId: string; bytes: Uint8Array }
  | { kind: "closed"; channelId: string; error?: string }
  | { kind: "idle"; idle: boolean };

export type SupervisorOptions = {
  host: Host;
  catalog: SessionCatalog;
  start(id: string): Promise<Start>;
  idleMs?: number;
  pluginRoots?: string[];
  workerEntry?: string;
  workerBundlePath?: string;
  onError(error: unknown): void;
};
export interface WorkerSupervisor {
  build(): Promise<void>;
  load(core: PluginFacet[], ctx: Context): Promise<void>;
  state(): WorkerMap;
  changes: Cell<WorkerMap>;
  retry(sessionId: string, ctx: Context): Promise<void>;
  stop(sessionId: string, ctx: Context): Promise<void>;
  close(ctx: Context): Promise<void>;
}

/** Serialize an Error or structured Chord Host.report() object without "[object Object]". */
export function formatChordError(error: unknown, depth = 0): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const prefix = typeof code === "string" && code ? `${error.name}[${code}]` : error.name;
    const msg = error.message ? `${prefix}: ${error.message}` : prefix;
    const cause = (error as { cause?: unknown }).cause;
    return cause !== undefined && depth < 3 ? `${msg} (${formatChordError(cause, depth + 1)})` : msg;
  }
  if (error && typeof error === "object" && !Array.isArray(error)) {
    const rec = error as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof rec.kind === "string" && rec.kind) parts.push(`kind=${rec.kind}`);
    if (typeof rec.reason === "string" && rec.reason) parts.push(`reason=${rec.reason}`);
    if (typeof rec.role === "string" && rec.role) parts.push(`role=${rec.role}`);
    if (typeof rec.address === "string" && rec.address) parts.push(`address=${rec.address}`);
    if (typeof rec.code === "string" && rec.code) parts.push(`code=${rec.code}`);
    if (typeof rec.message === "string" && rec.message) parts.push(rec.message);
    if ("error" in rec && rec.error !== undefined && depth < 3) {
      parts.push(formatChordError(rec.error, depth + 1));
    }
    if (parts.length) return parts.join(" ");
    try { return JSON.stringify(error); } catch { return Object.prototype.toString.call(error); }
  }
  return String(error);
}

/** Virtual Chord Link multiplexed over a shared V8 IPC channel by channelId. */
export function createMuxLink(
  sendFrame: (bytes: Uint8Array) => void,
  notifyClose: () => void,
): { link: Link; deliver(bytes: Uint8Array): void; end(): void } {
  const messageListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<() => void>();
  const queued: Uint8Array[] = [];
  let closed = false;

  const fireClose = () => {
    if (closed) return;
    closed = true;
    queued.length = 0;
    for (const fn of [...closeListeners]) fn();
    closeListeners.clear();
    messageListeners.clear();
  };

  const link: Link = {
    send(bytes) {
      if (closed) return;
      try { sendFrame(bytes); }
      catch { fireClose(); }
    },
    onMessage(listener) {
      if (closed) return () => {};
      messageListeners.add(listener);
      if (queued.length) {
        const pending = queued.splice(0, queued.length);
        for (const frame of pending) {
          if (closed) break;
          listener(frame);
        }
      }
      return () => { messageListeners.delete(listener); };
    },
    close() {
      if (closed) return;
      fireClose();
      notifyClose();
    },
    onClose(listener) {
      if (closed) {
        listener();
        return () => {};
      }
      closeListeners.add(listener);
      return () => { closeListeners.delete(listener); };
    },
  };

  return {
    link,
    deliver(bytes) {
      if (closed) return;
      if (!messageListeners.size) {
        queued.push(bytes);
        return;
      }
      for (const fn of [...messageListeners]) fn(bytes);
    },
    end: fireClose,
  };
}

export class Cell<T> implements Watchable<T> {
  private watches = new Set<Watch<T>>();
  private observers = new Set<(value: T) => void>();
  value: T;
  constructor(initial: T) { this.value = initial; }

  set(value: T) {
    this.value = value;
    for (const send of this.observers) send(value);
    for (const watch of this.watches) {
      watch.advance({ kind: "value", value, retired: false, ops: [["r", value as JsonValue]] }, BACKGROUND_CONTEXT);
    }
  }

  async watch(ctx: Context) {
    const watch = new Watch(this.value, () => this.watches.delete(watch), () => {});
    this.watches.add(watch);
    if (ctx.abortSignal) watch.observeAbort(ctx.abortSignal);
    return watch;
  }

  readonly follow = async (observer: import("@earendil-works/chord").FollowObserver<unknown>): Promise<NativeObservation<T>> => {
    const send = (value: T) => observer.advance({
      kind: "value", value, ops: [["r", value as JsonValue]], retired: false,
    }, BACKGROUND_CONTEXT);
    this.observers.add(send);
    return { value: this.value, detach: () => this.observers.delete(send) };
  };
}
