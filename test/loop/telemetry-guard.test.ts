// The harness's own telemetry context, by itself (4.87): a host's context is wrapped once, however
// many parts of the harness are handed it; each sink's failures are said once for that sink, so one
// host's failure silences none of another's; and the file's measurements waiting to be stored are
// held to the same bound as its spans, past it dropped and counted. Every name is invented.
import { expect, test } from "bun:test";
import type { SqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import type { TelemetryContext, TelemetrySpan } from "@earendil-works/pi-telemetry";
import { FileSink, guardedFile, guardedLive } from "../../src/loop/telemetry-guard";

/** A host whose spans refuse every attribute. */
function refusing(): TelemetryContext {
  const span = { setAttributes: () => { throw new Error("Fixture: refused."); }, setStatus: () => undefined, addEvent: () => undefined, addLink: () => undefined } as unknown as TelemetrySpan;
  const host: TelemetryContext = { startSpan: async (_options, callback) => callback({ ...span, startSpan: host.startSpan }) };
  return host;
}

test("a host's context is wrapped once: the harness's own context is given back as it is", () => {
  const guarded = guardedLive(refusing(), () => undefined, () => undefined);
  expect(guardedLive(guarded, () => undefined, () => undefined)).toBe(guarded);
});

test("each sink's failures are said once for that sink: a second host's are said too", async () => {
  const said: string[] = [];
  const warn = (_text: string, fields: Record<string, string>): void => void said.push(fields["what"]!);
  for (const host of [refusing(), refusing()]) {
    const guarded = guardedLive(host, warn, () => undefined);
    for (let n = 0; n < 3; n += 1) await guarded.startSpan({ name: "rph.call", attributes: { "call.kind": "pass" } }, (span) => span.setAttributes({ "call.kind": "test" }));
  }
  expect(said).toEqual(["setAttributes", "setAttributes"]);
});

test("the file's measurements waiting to be stored are held to its bound: past it they are dropped and counted", async () => {
  const ingested: number[] = [];
  const recorder = { droppedSpans: 0, droppedMeasurements: 0, ingest: (batch: { metrics: unknown[] }) => (ingested.push(batch.metrics.length), 0), flush: async () => undefined, close: async () => undefined } as unknown as SqliteTelemetry;
  const sink = new FileSink(recorder, 2, () => undefined);
  const context = guardedFile(sink);
  // pi-ai's own metric of a call's tokens, three times before a store.
  for (let n = 0; n < 3; n += 1) context.metrics!.counter("pi.ai.tokens").add(10, { provider: "connection:c-1", model: "m", kind: "input" });
  await sink.close();
  expect(ingested).toEqual([2]);
  expect(sink.dropped.measurements).toBe(1);
});
