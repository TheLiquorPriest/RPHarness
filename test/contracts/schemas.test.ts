// CONTRACT-SPEC §§2,4,8. Invented data exercises the browser Chord wire shapes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { memberNames } from "@earendil-works/chord";
import { compile, obj } from "@earendil-works/pi-schema";
import { ArtifactMutationSchema, CatalogContract, ConfigContract, ConfigStateSchema, DrainStageOptionsSchema,
  HostModelInfoSchema, HostModelResolvedSchema, HostToolCallSchema, HostToolResultSchema, HostToolSpecSchema,
  MultiplexQuerySchema, ReadMultiplexViewResultSchema, SessionContract, SessionForkSchema } from "rp-harness/contracts";

test("public model capabilities exclude private resolution and preserve all four auth variants", () => {
  const model = { provider: "example", modelId: "ink", defaultEffort: "low", efforts: ["low", "max"],
    supportsImages: true, supportsAudio: true, supportsVideo: false, reasoning: true,
    cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } };
  const info = compile(HostModelInfoSchema), resolved = compile(HostModelResolvedSchema);
  assert.ok(info.check(model));
  for (const patch of [{ efforts: ["quick"] }, { cost: { input: 1 } }, { supportsVideo: "yes" }, { apiKey: "x" }])
    assert.ok(!info.check({ ...model, ...patch }));
  for (const auth of [{ kind: "none" }, { kind: "env", env: { MODE: "test" } }, { kind: "api_key", apiKey: "example" },
    { kind: "oauth", provider: "example", accessToken: "example", expiresAt: 123, deviceId: "demo" }]) {
    assert.ok(resolved.check({ ...model, auth, headers: { Example: null }, fallback: { provider: "local", modelId: "pen" } }));
    assert.ok(!info.check({ ...model, auth }));
  }
  assert.ok(!resolved.check({ ...model, auth: { kind: "oauth", apiKey: "example" } }));
});

test("config and tool JSON recurse, and result blocks and approval flags stay typed", async () => {
  const state = compile(obj(ConfigStateSchema));
  const data = { settings: { a: [null, true, 7, { deep: ["ok"] }] }, guidanceLayers: ["workspace"], providers: [] };
  assert.ok(state.check(data));
  assert.ok(!state.check({ ...data, providers: [7] }));
  assert.ok(!state.check({ ...data, settings: { a: [() => false] } }));
  assert.deepEqual(memberNames(ConfigContract).state, Object.keys(ConfigStateSchema));
  const spec = { name: "draw", description: "Draw", inputSchema: { type: "object", properties: { width: { type: "number" } } } };
  assert.ok(compile(HostToolSpecSchema).check(spec));
  assert.ok(!compile(HostToolSpecSchema).check({ ...spec, requiresApproval: 1 }));
  assert.ok(compile(HostToolCallSchema).check({ sessionId: "s", conversationId: 1, actorId: "a", callId: "1",
    tool: "draw", args: { nested: [{ value: "a" }] } }));
  assert.ok(!compile(HostToolResultSchema).check({ output: [{ type: "image", data: "a" }] }));
  const source = await readFile(new URL("../../src/contracts/chord.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /unknown\(\)\s+as\s+Schema<Host(?:Model|Tool)/);
});

test("catalog views, forks, part CAS and stage drain use validated Pi shapes", () => {
  assert.ok(memberNames(CatalogContract).methods.includes("readMultiplexView"));
  assert.ok(memberNames(SessionContract).state.includes("multiplexSummary"));
  for (const method of ["mutateArtifact", "registerSeat", "createChannel", "drainStage"])
    assert.ok(memberNames(SessionContract).methods.includes(method));
  assert.ok(compile(MultiplexQuerySchema).check({ id: "s", viewerSeatId: "a", limit: 5 }));
  assert.ok(!compile(MultiplexQuerySchema).check({ id: "s", beforeSeq: -1 }));
  assert.ok(!compile(ReadMultiplexViewResultSchema).check({ seats: [] }));
  const mutation = compile(ArtifactMutationSchema);
  const edit = { action: "editPart", id: "draft", partId: "a", content: "text", expectedPartRevision: 1 };
  assert.ok(mutation.check(edit));
  assert.ok(!mutation.check({ ...edit, expectedPartRevision: "1" }));
  assert.ok(!mutation.check({ action: "amend", id: "draft" }));
  assert.ok(compile(DrainStageOptionsSchema).check({ stage: "open", seatIds: ["one"] }));
  assert.ok(!compile(DrainStageOptionsSchema).check({ stage: "", seatIds: [1] }));
  assert.ok(compile(SessionForkSchema).check({ entryId: 9 }));
  assert.ok(compile(SessionForkSchema).check({ mode: "cow", disposition: "rehearsal", forkSeq: 5 }));
  assert.ok(!compile(SessionForkSchema).check({ mode: "clone", entryId: 9 }));
});
