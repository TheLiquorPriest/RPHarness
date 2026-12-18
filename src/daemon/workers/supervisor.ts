// PLAN §2.1. Both Chord routes expose the same controls. Chord Watch forwards
// changes from the process supervisor and the catalog into remote object lifetimes.
import type { Host, NativeObservation, PluginFacet, Watchable } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { Watch } from "@earendil-works/chord/watch";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { HostGuidanceRoots, HostModelInfo, HostToolSpec, JsonObject, WorkerStatusRecord } from "rp-harness/contracts";
import type { SessionCatalog } from "../catalog/index.ts";

export type WorkerMap = Record<string, WorkerStatusRecord>;
export type FauxStep =
  | string
  | {
      actor?: string;
      text?: string;
      calls?: Array<{ id?: string; name: string; args: JsonObject }>;
      error?: string;
    };

export type Start = {
  id: string;
  dbPath: string;
  dataDir: string;
  conversationId?: number;
  scope?: Record<string, string>;
  hostTools?: readonly HostToolSpec[];
  hostModels?: readonly HostModelInfo[];
  hasHostModels?: boolean;
  guidanceRoots?: HostGuidanceRoots;
  model?: ModelRef;
  thinkingLevel?: string;
  faux?: boolean | FauxStep[];
};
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
