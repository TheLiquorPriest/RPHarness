// CONTRACT §8.1. Invented identities and counts, with deliberately wider inputs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryTelemetryCollector, RPH_SPAN_NAMES, recordModelCallSpan, recordPromptZonesSpan,
  recordToolCallSpan, recordCodemodeRunSpan, recordWorkerLeaseSpan, recordMultiplexBarrierSpan,
  recordAcpTurnSpan } from "../../src/telemetry/index.ts";

test("the seven Pi spans carry only their specified attributes", async () => {
  const telemetry = createInMemoryTelemetryCollector();
  const seat = { sessionId: "session.1", seatId: "a" };
  const extra = { apiKey: "invented-key", prompt: "Once upon a time", headers: { Authorization: "Bearer private" } };
  const model = { ...seat, provider: "studio", modelId: "ink", effort: "low", inputTokens: 1, outputTokens: 2,
    cacheReadTokens: 3, cacheWriteTokens: 4, costUsd: 0.005, stopReason: "stop", durationMs: 6 } as const;
  const zones = { ...seat, zone0Tokens: 12, zone1Tokens: 0, zone2Tokens: 8, zone3Tokens: 4,
    zoneHashes: ["aa", "bb", "cc", "dd"], cacheHitRatio: 0.5 };
  const tool = { ...seat, tool: "lookup", durationMs: 4, isError: true, replayedSteps: 2 };
  const worker = { sessionId: seat.sessionId, pid: 42, rssMiB: 54, activeChannels: 1, lifecycleState: "active" };
  const barrier = { sessionId: seat.sessionId, barrierId: "b", waitMs: 3, outcome: "done" };
  await recordModelCallSpan(undefined, model);
  await recordModelCallSpan(telemetry, { ...extra, ...model });
  await recordPromptZonesSpan(telemetry, { ...extra, ...zones });
  await recordToolCallSpan(telemetry, { ...extra, ...tool });
  await recordCodemodeRunSpan(telemetry, { ...extra, ...tool });
  await recordWorkerLeaseSpan(telemetry, { ...extra, ...worker });
  await recordMultiplexBarrierSpan(telemetry, { ...extra, ...barrier });
  await recordAcpTurnSpan(telemetry, { ...extra, ...barrier });
  const spans = telemetry.getSpans();
  assert.deepEqual(spans.map(s => s.name), ["rph.model.call", "rph.prompt.zones", "rph.tool.call",
    "rph.codemode.run", "rph.worker.lease", "rph.multiplex.barrier", "rph.acp.turn"]);
  assert.deepEqual(spans.map(s => s.name), Object.values(RPH_SPAN_NAMES));
  assert.deepEqual(spans.map(s => s.attributes), [model, zones, tool, tool, worker, barrier, barrier]);
  assert(spans.every(s => s.settled));
  assert.equal(telemetry.getMetrics().length, spans.length);
  await recordToolCallSpan(telemetry, { ...tool, tool: "Bearer private", seatId: extra.prompt });
  assert.doesNotMatch(JSON.stringify([telemetry.getSpans(), telemetry.getMetrics()]), /private|invented-key|Once upon/);
});
