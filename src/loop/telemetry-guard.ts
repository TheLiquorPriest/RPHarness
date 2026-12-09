// The telemetry context the harness gives Pi and makes its own spans on (4.87): nothing reaches a
// sink of telemetry, the host's context or the file beside a database, but through it, and no work
// runs inside a sink's callback.
//
// It runs the work at once by itself, whatever the sink does, and forwards each span to its sink
// guarded: a throw, a rejection or a silence there loses that record and nothing else, and is said in
// the log once for each call of that sink that failed. A span a sink has not opened within
// `telemetry.sinkWaitSeconds` is let go, with what waits on it. It lets through only what the schemas declare
// (Pi Durable's, pi-ai's and the harness's own): a span or a metric none declares is not sent, an
// attribute or an event its span does not declare is dropped, a link carries no attributes, and a
// status is its code and the failure's kind in the harness's own terms, never the words a provider or
// a dependency put in it.
//
// Two sinks. A host's context (and a seat's in memory) is given each span as it goes, on its own
// callbacks, the work never waiting on them. The file's recorder (chord's) is given the spans as they
// settle, once a second, by its own way in for spans recorded elsewhere (`ingest`), and stored at once
// after: what a failed store loses is counted, with what the queue's bound dropped.
//
// On Pi: the context is Pi's own type (`TelemetryContext`, with `TelemetryPropagation` so a run taken
// up after a restart finds its trace), the schemas are Pi's (`DURABLE_TELEMETRY_SCHEMA`,
// `AI_TELEMETRY_SCHEMA`) beside the harness's, times are pi-telemetry's `telemetryNow`, and the file is
// chord's store. Kept as the harness's own: the filter and the guard, which no dependency offers.

import type { SqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { AI_TELEMETRY_SCHEMA } from "@earendil-works/pi-ai/models";
import { DURABLE_TELEMETRY_SCHEMA } from "@earendil-works/pi-durable";
import { type HistogramOptions, type InstrumentOptions, type SpanAttributes, type SpanLink, type SpanOptions, type SpanStatus, type StoredMetric, type StoredSpan, type TelemetryCarrier, type TelemetryContext, type TelemetryCounter, type TelemetryHistogram, type TelemetryMetrics, type TelemetryPropagation, type TelemetrySchemaDefinition, type TelemetrySpan, telemetryNow } from "@earendil-works/pi-telemetry";
import type { CallFailureKind, ReplyError } from "../contract";
import { RPH_TELEMETRY_SCHEMA } from "./telemetry";

/** What a span may carry: its attributes, start and end alike, and its events' attributes, by event; none sensitive. */
interface Declared {
  attributes: ReadonlySet<string>;
  events: ReadonlyMap<string, ReadonlySet<string>>;
}

const SPANS = new Map<string, Declared>();
const METRICS = new Map<string, ReadonlySet<string>>();

/** The names of definitions that are not sensitive. */
function open(definitions: Record<string, { sensitive?: boolean }> | undefined): Set<string> {
  return new Set(Object.entries(definitions ?? {}).flatMap(([name, definition]) => (definition.sensitive === true ? [] : [name])));
}

for (const schema of [DURABLE_TELEMETRY_SCHEMA, AI_TELEMETRY_SCHEMA, RPH_TELEMETRY_SCHEMA] as readonly TelemetrySchemaDefinition[]) {
  for (const [name, span] of Object.entries(schema.spans)) {
    const events = new Map(Object.entries(span.events ?? {}).map(([event, definition]) => [event, open(definition.attributes)]));
    SPANS.set(name, { attributes: new Set([...open(span.startAttributes), ...open(span.endAttributes)]), events });
  }
  for (const [name, metric] of Object.entries(schema.metrics ?? {})) METRICS.set(name, open(metric.attributes));
}

/** The attributes of `given` that `allowed` names. */
function only(given: SpanAttributes | undefined, allowed: ReadonlySet<string> | undefined): SpanAttributes {
  const out: SpanAttributes = {};
  if (given === undefined || allowed === undefined) return out;
  for (const [name, value] of Object.entries(given)) if (value !== undefined && allowed.has(name)) out[name] = value;
  return out;
}

/** The kinds of failure the harness names, which a status may carry. */
const CALL_KINDS: Record<CallFailureKind, true> = { connection: true, timeout: true, overloaded: true, server: true, other: true, credit: true, key: true, invalid: true, "too-long": true, unmade: true, refused: true, restarted: true };
/** The codes a status may carry, each with the kind it stands for where the status names none of the harness's. */
const CODES: Record<string, string> = { provider_error: "other", task_failed: "failed", task_faulted: "faulted", task_orphaned: "orphaned", threw: "threw" };
/** The kinds of a run's failure the harness names (`ReplyError.code`). */
const RUN_KINDS: Record<ReplyError["code"], true> = { "no-reply": true, limit: true, provider: true, stopped: true, failed: true, "no-definition": true, "no-tags": true, hook: true, resume: true, closed: true };
const KINDS: ReadonlySet<string> = new Set([...Object.keys(CALL_KINDS), ...Object.keys(RUN_KINDS), ...Object.values(CODES)]);

/** A status as it is let through: ok, or its code and the failure's kind in the harness's terms (`kind`, where the harness judged the failure), never its words. */
function statusOf(status: SpanStatus, kind: string | undefined): SpanStatus {
  if (status.status === "ok") return { status: "ok" };
  const named = status.error?.name;
  const code = named !== undefined && Object.hasOwn(CODES, named) ? named : "error";
  const said = status.error?.message;
  const known = kind ?? (said !== undefined && KINDS.has(said) ? said : undefined);
  return { status: "error", error: { name: code, message: known ?? CODES[code] ?? "error" } };
}

/** What failed in a sink, which call of it (`startSpan`, `setAttributes`, `metrics`…). */
export type SinkFailed = (what: string, error: unknown) => void;

/** `failed`, said once for each call of one sink that failed. */
function once(failed: SinkFailed): SinkFailed {
  const said = new Set<string>();
  return (what, error) => {
    if (said.has(what)) return;
    said.add(what);
    failed(what, error);
  };
}

/** A sink that did not open a span within the bound (`telemetry.sinkWaitSeconds`). */
class SinkSilent extends Error {
  constructor(ms: number) {
    super(`The host's telemetry did not take the record within ${ms / 1000} seconds.`);
  }
}

/** Runs a call of the sink: a throw or a rejection is told, and nothing else of it is waited for. */
function guarded(failed: SinkFailed, what: string, call: () => unknown): void {
  try {
    const result = call();
    if (result instanceof Promise) result.catch((error: unknown) => failed(what, error));
  } catch (error) {
    failed(what, error);
  }
}

/** A sink's place for a span, as its children and links name it. */
type Handle = object;

/** A span's record in a sink, while it is open. */
interface Opened {
  handle: Handle;
  attributes(attributes: SpanAttributes): void;
  event(name: string, attributes: SpanAttributes): void;
  link(to: Handle): void;
  status(status: SpanStatus): void;
  end(): void;
}

type MetricKind = "counter" | "upDownCounter" | "histogram";

interface Sink {
  /** The handle of a root. */
  readonly root: Handle;
  open(parent: Handle, name: string, attributes: SpanAttributes, links: readonly Handle[]): Opened;
  measure(kind: MetricKind, name: string, options: HistogramOptions | undefined, value: number, attributes: SpanAttributes, at: Handle | undefined): void;
  inject(at: Handle): TelemetryCarrier | undefined;
  extract(carrier: TelemetryCarrier | undefined): Handle;
}

/** A value that may come later, with what waits on it. */
class Later<T> {
  value: T | undefined;
  #waiting: ((value: T) => void)[] = [];

  static of<T>(value: T): Later<T> {
    const later = new Later<T>();
    later.set(value);
    return later;
  }

  set(value: T): void {
    this.value = value;
    for (const waiting of this.#waiting.splice(0)) waiting(value);
  }

  then(run: (value: T) => void): void {
    if (this.value !== undefined) run(this.value);
    else if (!this.#gone) this.#waiting.push(run);
  }

  #gone = false;

  /** It will not come: what waits on it is let go, and nothing waits on it after. */
  drop(): void {
    this.#gone = true;
    this.#waiting = [];
  }
}

/** A host's context (or one in memory): each span opened on it as it goes, on its own callback, the work never waiting on it. */
class LiveSink implements Sink {
  readonly root: Later<TelemetryContext>;
  readonly #host: TelemetryContext;
  readonly #failed: SinkFailed;
  readonly #instruments = new Map<string, TelemetryCounter | TelemetryHistogram>();
  readonly #wait: () => number | undefined;

  constructor(host: TelemetryContext, failed: SinkFailed, wait: () => number | undefined) {
    this.#host = host;
    this.#failed = failed;
    this.#wait = wait;
    this.root = Later.of(host);
  }

  open(parent: Handle, name: string, attributes: SpanAttributes, links: readonly Handle[]): Opened {
    const handle = new Later<TelemetryContext>();
    const waiting: [string, (span: TelemetrySpan) => void][] = [];
    let made: TelemetrySpan | undefined;
    let ended = false;
    let gone = false;
    const done = Promise.withResolvers<void>();
    const failed = this.#failed;
    const apply = (what: string, call: (span: TelemetrySpan) => void): void => {
      if (made !== undefined) guarded(failed, what, () => call(made!));
      else if (!gone) waiting.push([what, call]);
    };
    // A span the sink has not opened within the bound is let go, with what waits on it: its children's records too.
    const ms = this.#wait();
    const timer =
      ms === undefined
        ? undefined
        : setTimeout(() => {
            if (made !== undefined) return;
            gone = true;
            waiting.length = 0;
            handle.drop();
            failed("startSpan", new SinkSilent(ms));
          }, ms);
    timer?.unref?.();
    (parent as Later<TelemetryContext>).then((on) => {
      const linked = links.flatMap((to) => {
        const context = (to as Later<TelemetryContext>).value;
        return context !== undefined ? [{ context }] : [];
      });
      guarded(failed, "startSpan", () =>
        on.startSpan({ name, attributes, ...(linked.length > 0 ? { links: linked } : {}) }, (span) => {
          clearTimeout(timer);
          // Too late: its record was let go, and it ends at once.
          if (gone) return undefined;
          made = span;
          for (const [what, call] of waiting.splice(0)) guarded(failed, what, () => call(span));
          handle.set(span);
          return ended ? undefined : done.promise;
        }),
      );
    });
    return {
      handle,
      attributes: (given) => apply("setAttributes", (span) => span.setAttributes(given)),
      event: (event, given) => apply("addEvent", (span) => span.addEvent(event, given)),
      link: (to) =>
        apply("addLink", (span) => {
          const context = (to as Later<TelemetryContext>).value;
          if (context !== undefined) span.addLink({ context });
        }),
      status: (status) => apply("setStatus", (span) => span.setStatus(status)),
      end: () => {
        ended = true;
        done.resolve();
      },
    };
  }

  measure(kind: MetricKind, name: string, options: HistogramOptions | undefined, value: number, attributes: SpanAttributes, at: Handle | undefined): void {
    guarded(this.#failed, "metrics", () => {
      const metrics = this.#host.metrics;
      if (metrics === undefined) return;
      const key = `${kind}\n${name}`;
      let instrument = this.#instruments.get(key);
      if (instrument === undefined) {
        instrument = kind === "histogram" ? metrics.histogram(name, options) : metrics[kind](name, options);
        this.#instruments.set(key, instrument);
      }
      if (kind === "histogram") (instrument as TelemetryHistogram).record(value, attributes, (at as Later<TelemetryContext> | undefined)?.value);
      else (instrument as TelemetryCounter).add(value, attributes);
    });
  }

  inject(at: Handle): TelemetryCarrier | undefined {
    const context = (at as Later<TelemetryContext>).value;
    const propagation = this.#host.propagation;
    if (context === undefined || propagation === undefined) return undefined;
    let carrier: TelemetryCarrier | undefined;
    guarded(this.#failed, "propagation", () => (carrier = propagation.inject(context)));
    return carrier;
  }

  extract(carrier: TelemetryCarrier | undefined): Handle {
    const propagation = this.#host.propagation;
    let context: TelemetryContext = this.#host;
    if (propagation !== undefined) guarded(this.#failed, "propagation", () => (context = propagation.extract(carrier)));
    return Later.of(context);
  }
}

/** A span's place in the file: its own id and its trace's. */
interface Placed {
  id: string;
  traceId: string;
}

const SPAN_KEY = "rph.span";
const TRACE_KEY = "rph.trace";
const INTERVAL_MS = 10_000;
const FLUSH_MS = 1_000;

function hex(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
}

/**
 * The file's recorder: each span kept as it settles, and once a second given to the recorder and
 * stored at once, one store at a time. At most `capacity` settled spans wait; past it later ones are
 * dropped and counted, as are those a failed store lost; after a failed store nothing more is stored,
 * and each later record is counted lost.
 */
export class FileSink implements Sink {
  readonly root: Placed = { id: "", traceId: "" };
  readonly #recorder: SqliteTelemetry;
  readonly #capacity: number;
  readonly #failed: (error: unknown) => void;
  #spans: StoredSpan[] = [];
  #metrics: StoredMetric[] = [];
  /** Measurements given to the recorder and not yet stored, by their interval: the recorder stores an interval once it is over. */
  readonly #waiting = new Map<number, number>();
  #storing: Promise<void> | undefined;
  #broken = false;
  #closed = false;
  readonly #timer: ReturnType<typeof setInterval>;
  lostSpans = 0;
  lostMeasurements = 0;

  constructor(recorder: SqliteTelemetry, capacity: number, failed: (error: unknown) => void) {
    this.#recorder = recorder;
    this.#capacity = capacity;
    this.#failed = failed;
    this.#timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.#timer.unref?.();
  }

  /** Records dropped or lost before they could be stored, the recorder's own count with this one's. */
  get dropped(): { spans: number; measurements: number } {
    return { spans: this.lostSpans + this.#recorder.droppedSpans, measurements: this.lostMeasurements + this.#recorder.droppedMeasurements };
  }

  open(parent: Handle, name: string, attributes: SpanAttributes, links: readonly Handle[]): Opened {
    const above = parent as Placed;
    const placed: Placed = { id: hex(8), traceId: above.traceId !== "" ? above.traceId : hex(16) };
    const startedMs = telemetryNow();
    let kept: SpanAttributes = { ...attributes };
    const events: StoredSpan["events"][number][] = [];
    const linked: StoredSpan["links"][number][] = links.flatMap((to) => ((to as Placed).id !== "" ? [{ traceId: (to as Placed).traceId, spanId: (to as Placed).id }] : []));
    let status: SpanStatus = { status: "ok" };
    return {
      handle: placed,
      attributes: (given) => (kept = { ...kept, ...given }),
      event: (event, given) => events.push({ name: event, timeMs: telemetryNow() - startedMs, attributes: given }),
      link: (to) => {
        if ((to as Placed).id !== "") linked.push({ traceId: (to as Placed).traceId, spanId: (to as Placed).id });
      },
      status: (given) => (status = given),
      end: () => this.#settle({ ...placed, ...(above.id !== "" ? { parentId: above.id } : {}), name, startedMs, endedMs: telemetryNow(), attributes: kept, events, links: linked, status }),
    };
  }

  #settle(span: StoredSpan): void {
    if (this.#broken || this.#closed || this.#spans.length >= this.#capacity) this.lostSpans += 1;
    else this.#spans.push(span);
  }

  measure(kind: MetricKind, name: string, options: HistogramOptions | undefined, value: number, attributes: SpanAttributes): void {
    // At most `capacity` measurements wait, as spans do; past it they are dropped and counted.
    if (this.#broken || this.#closed || this.#metrics.length >= this.#capacity) {
      this.lostMeasurements += 1;
      return;
    }
    this.#metrics.push({ intervalMs: Math.floor(Date.now() / INTERVAL_MS) * INTERVAL_MS, name, kind, ...(options?.unit !== undefined ? { unit: options.unit } : {}), attributes, count: 1, sum: value, min: value, max: value });
  }

  inject(at: Handle): TelemetryCarrier | undefined {
    const placed = at as Placed;
    return placed.id === "" ? undefined : { [SPAN_KEY]: placed.id, [TRACE_KEY]: placed.traceId };
  }

  extract(carrier: TelemetryCarrier | undefined): Handle {
    const id = carrier?.[SPAN_KEY];
    const traceId = carrier?.[TRACE_KEY];
    return typeof id === "string" && typeof traceId === "string" ? { id, traceId } : this.root;
  }

  /** Stores what waits, after any store under way: what is recorded by now is in the file once it settles, unless the file failed. */
  async flush(partial = false): Promise<void> {
    while (this.#storing !== undefined) await this.#storing;
    if (this.#broken) return;
    const batch = { spans: this.#spans.splice(0), metrics: this.#metrics.splice(0) };
    const queued = batch.spans.length > 0 || batch.metrics.length > 0 ? this.#recorder.ingest(batch) : 0;
    for (const metric of batch.metrics) this.#waiting.set(metric.intervalMs, (this.#waiting.get(metric.intervalMs) ?? 0) + 1);
    // The recorder stores the intervals that are over (every one at its close).
    const over = Math.floor(Date.now() / INTERVAL_MS) * INTERVAL_MS;
    const storing = (partial ? this.#recorder.close() : this.#recorder.flush()).then(
      () => {
        for (const interval of [...this.#waiting.keys()]) if (partial || interval < over) this.#waiting.delete(interval);
      },
      (error: unknown) => {
        this.#broken = true;
        this.lostSpans += queued;
        this.lostMeasurements += [...this.#waiting.values()].reduce((n, count) => n + count, 0);
        this.#waiting.clear();
        this.#failed(error);
      },
    );
    this.#storing = storing.finally(() => (this.#storing = undefined));
    await this.#storing;
  }

  /** Stores what waits, and lets the recorder go; what is recorded after is counted lost. */
  async close(): Promise<void> {
    clearInterval(this.#timer);
    await this.flush(true);
    this.#closed = true;
    // A recorder that failed before stopped by itself; its close owes nothing more.
    await this.#recorder.close().catch(() => undefined);
  }
}

/** A context of the harness's own over `sink`: a root, or a parent another process's record names. */
class Root implements TelemetryContext {
  readonly #guard: Guard;
  readonly handle: Handle;

  constructor(guard: Guard, handle: Handle) {
    this.#guard = guard;
    this.handle = handle;
  }

  get metrics(): TelemetryMetrics {
    return this.#guard.metrics;
  }

  get propagation(): TelemetryPropagation {
    return this.#guard.propagation;
  }

  startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
    return this.#guard.run(this.handle, options, callback, undefined);
  }
}

/** A span of the harness's own making, whose record in its sink (where its name is declared) follows what is let through of what it is told. */
class GuardSpan implements TelemetrySpan {
  readonly #guard: Guard;
  readonly #declared: Declared | undefined;
  readonly #opened: Opened | undefined;
  /** The kind of the failure its span of a model call ends in, where the harness judged it (`judged`). */
  readonly kindOf: (() => string | undefined) | undefined;
  readonly handle: Handle;
  explicit = false;

  constructor(guard: Guard, declared: Declared | undefined, opened: Opened | undefined, handle: Handle, kindOf: (() => string | undefined) | undefined) {
    this.#guard = guard;
    this.#declared = declared;
    this.#opened = opened;
    this.handle = handle;
    this.kindOf = kindOf;
  }

  get metrics(): TelemetryMetrics {
    return this.#guard.metrics;
  }

  get propagation(): TelemetryPropagation {
    return this.#guard.propagation;
  }

  startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
    return this.#guard.run(this.handle, options, callback, this.kindOf);
  }

  addLink(link: SpanLink): void {
    const to = handleOf(link.context);
    if (to !== undefined) this.#opened?.link(to);
  }

  addEvent(name: string, attributes?: SpanAttributes): void {
    const allowed = this.#declared?.events.get(name);
    if (allowed !== undefined) this.#opened?.event(name, only(attributes, allowed));
  }

  setAttributes(attributes: SpanAttributes): void {
    const kept = only(attributes, this.#declared?.attributes);
    if (Object.keys(kept).length > 0) this.#opened?.attributes(kept);
  }

  setStatus(status: SpanStatus): void {
    this.explicit = true;
    this.#opened?.status(statusOf(status, status.status === "error" ? this.kindOf?.() : undefined));
  }

  /** The same span, whose spans of a model call end with the kind `kindOf` gives. */
  judged(kindOf: () => string | undefined): GuardSpan {
    return new GuardSpan(this.#guard, this.#declared, this.#opened, this.handle, kindOf);
  }
}

/** Where a context of the harness's own is in its sink; none for one that is not the harness's. */
function handleOf(context: TelemetryContext | undefined): Handle | undefined {
  return context instanceof GuardSpan || context instanceof Root ? context.handle : undefined;
}

/** The harness's own context over one sink. */
class Guard {
  readonly #sink: Sink;
  readonly metrics: TelemetryMetrics;
  readonly propagation: TelemetryPropagation;

  constructor(sink: Sink) {
    this.#sink = sink;
    const measure = (kind: MetricKind, name: string, options: InstrumentOptions | undefined, value: number, attributes: SpanAttributes | undefined, at?: TelemetryContext): void => {
      const allowed = METRICS.get(name);
      if (allowed !== undefined) sink.measure(kind, name, options, value, only(attributes, allowed), handleOf(at));
    };
    this.metrics = {
      counter: (name, options) => ({ add: (value, attributes) => measure("counter", name, options, value, attributes) }),
      upDownCounter: (name, options) => ({ add: (value, attributes) => measure("upDownCounter", name, options, value, attributes) }),
      histogram: (name, options) => ({ record: (value, attributes, at) => measure("histogram", name, options, value, attributes, at) }),
    };
    this.propagation = {
      inject: (context) => {
        const at = handleOf(context);
        return at === undefined ? undefined : sink.inject(at);
      },
      extract: (carrier) => new Root(this, sink.extract(carrier)),
    };
  }

  /** Runs `callback` at once in a span of its own making, its record (where its name is declared) opened under `parent` in the sink. */
  async run<T>(parent: Handle, options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>, kindOf: (() => string | undefined) | undefined): Promise<T> {
    const declared = SPANS.get(options.name);
    const links = (options.links ?? []).flatMap((link) => handleOf(link.context) ?? []);
    const opened = declared === undefined ? undefined : this.#sink.open(parent, options.name, only(options.attributes, declared.attributes), links);
    // A span none declares is not sent: its spans go under its parent's.
    const span = new GuardSpan(this, declared, opened, opened?.handle ?? parent, kindOf);
    try {
      return await callback(span);
    } catch (error) {
      if (!span.explicit) opened?.status({ status: "error", error: { name: "threw", message: "threw" } });
      throw error;
    } finally {
      opened?.end();
    }
  }

  root(): TelemetryContext {
    return new Root(this, this.#sink.root);
  }
}

/**
 * The harness's own context over a host's (or one in memory): its failures said at warn by `warn`,
 * once for each call of it that failed; a span it has not opened within `wait()` milliseconds let go
 * (none: waited for). A context of the harness's own is given back as it is, so a host's is wrapped once.
 */
export function guardedLive(host: TelemetryContext, warn: (text: string, fields: Record<string, string>) => void, wait: () => number | undefined): TelemetryContext {
  if (host instanceof Root) return host;
  const failed: SinkFailed = (what, error) => warn("The host's telemetry failed; the work goes on, and that record is lost.", { what, error: error instanceof Error ? error.message : String(error) });
  return new Guard(new LiveSink(host, once(failed), wait)).root();
}

/** The harness's own context over the file's recorder (`FileSink`). */
export function guardedFile(sink: FileSink): TelemetryContext {
  return new Guard(sink).root();
}

/** `telemetry`, whose span of a model call ends, where it fails, with the kind `kindOf` gives (the harness's judgement of the call); as it is where it is not the harness's own. */
export function judged<T extends TelemetrySpan | undefined>(telemetry: T, kindOf: () => string | undefined): T {
  return (telemetry instanceof GuardSpan ? telemetry.judged(kindOf) : telemetry) as T;
}
