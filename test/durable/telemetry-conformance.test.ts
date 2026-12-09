// Pi's own conformance cases for a telemetry adapter (pi-telemetry's `createTelemetryAdapterConformance`),
// held on the two recorders a seat opens Pi with where the host keeps no telemetry: chord's SQLite
// recorder of the file beside a database, over Pi's SQLite adapter on a connection the harness prepares
// (`src/durable/sqlite.ts`), opened as a seat opens it, with the settings' defaults; and Pi's context in
// memory, the one a seat in memory opens. The recorder's spans are read back as Pi's own test of it
// reads them, and its metrics are left out as Pi leaves them there: it keeps measurements by interval,
// not one by one as the cases read them. Each case gets a recorder of its own, the SQLite one in a
// file of its own, removed after.
import { describe, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { InMemoryTelemetryContext, type RecordedTelemetrySpan, type SpanAttributes, type SpanStatus } from "@earendil-works/pi-telemetry";
import { createTelemetryAdapterConformance, type TelemetryAdapterFixture } from "@earendil-works/pi-telemetry/testing";
import { telemetryFile } from "../../src/durable/seats";
import { openSeatDatabase } from "../../src/durable/sqlite";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";

const DAY = 24 * 60 * 60 * 1000;

/** A span as chord's recorder keeps it, a row of `telemetry_spans`. */
interface SpanRow {
  id: string;
  trace_id: string;
  parent_id: string | null;
  name: string;
  attributes: string;
  events: string;
  links: string;
  status: string;
  rowid: number;
}

/** Chord's recorder of a file beside a database, over Pi's SQLite adapter, as a seat opens it. */
async function recorder(): Promise<TelemetryAdapterFixture> {
  const dir = await mkdtemp(join(tmpdir(), "rph-telemetry-conformance-"));
  const db = openSeatDatabase(telemetryFile(join(dir, "rph.sqlite")), { synchronous: DEFAULT_SETTINGS.durable.synchronous, shared: true });
  const kept = DEFAULT_SETTINGS.durable.telemetry;
  const telemetry = await createSqliteTelemetry(db, { retentionMs: kept.keepDays * DAY, maxQueuedSpans: kept.queuedSpans });
  return {
    context: telemetry,
    propagation: telemetry.propagation,
    // Read as Pi's own test of the recorder reads it: each span by its number within its trace, its parent where it is of the same trace.
    async getSpans(): Promise<readonly RecordedTelemetrySpan[]> {
      await telemetry.flush();
      const rows = await db.all<SpanRow>("SELECT rowid, * FROM telemetry_spans");
      return rows
        .map((row) => ({
          id: Number(row.id.split(":")[1]),
          parentId: row.parent_id?.split(":")[0] === row.id.split(":")[0] ? Number(row.parent_id?.split(":")[1]) : null,
          context: { "pi-sqlite-span": row.id, "pi-sqlite-trace": row.trace_id },
          parentContext: row.parent_id !== null ? { "pi-sqlite-span": row.parent_id, "pi-sqlite-trace": row.trace_id } : null,
          name: row.name,
          attributes: JSON.parse(row.attributes) as SpanAttributes,
          events: (JSON.parse(row.events) as { name: string; attributes: SpanAttributes }[]).map(({ name, attributes }) => ({ name, attributes })),
          links: (JSON.parse(row.links) as { trace_id: string; span_id: string; attributes: SpanAttributes }[]).map((link) => ({ context: { "pi-sqlite-span": link.span_id, "pi-sqlite-trace": link.trace_id }, attributes: link.attributes })),
          status: JSON.parse(row.status) as SpanStatus,
          settled: true,
          endSequence: row.rowid,
        }))
        .sort((a, b) => a.id - b.id);
    },
    async [Symbol.asyncDispose]() {
      try {
        await telemetry.close();
      } finally {
        await db.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

describe("chord's SQLite telemetry recorder on Pi's SQLite adapter, prepared as a seat opens it", () => {
  for (const conformance of createTelemetryAdapterConformance(recorder).filter((conformance) => conformance.group !== "metrics")) it(`${conformance.group}: ${conformance.name}`, () => conformance.run());
});

describe("Pi's telemetry context in memory", () => {
  const memory = async (): Promise<TelemetryAdapterFixture> => {
    const context = new InMemoryTelemetryContext();
    return { context, propagation: context, metrics: context, getSpans: async () => context.getSpans(), getMetrics: async () => context.getMetrics(), async [Symbol.asyncDispose]() {} };
  };
  for (const conformance of createTelemetryAdapterConformance(memory)) it(`${conformance.group}: ${conformance.name}`, () => conformance.run());
});
