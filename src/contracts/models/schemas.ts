// CONTRACT-SPEC §§2, 4, 8. Pi Schema validates both ends of each Chord call.
// Only the worker resolution schema can carry provider credentials.
import { arr, bool, int, lit, map, nul, num, obj, oneOf, opt, str, union, type Schema } from "@earendil-works/pi-schema";
import { JsonValueSchema, MuxArtifactActionSchema, MuxArtifactDocSchema, MuxArtifactPartDocSchema,
  MuxDeliveryModeSchema, MuxDispositionSchema, MuxMembraneSpecSchema, MuxChannelArchetypeSchema } from "pi-multiplex/schemas";
import type { ActorLimits, ActorSampling, ActorToolsSpec, Effort, HostGuidanceOverlayFile, HostGuidanceOverlayResult,
  HostModelAuth, HostModelCost, HostModelDefault, HostModelInfo, HostModelResolved,
  HostToolCall, HostToolContentBlock, HostToolResult, HostToolSpec } from "../host-types.ts";
import type { ActorSummary } from "./types.ts";

// Chord's closed argument vocabulary spells records with patternProperties.
// Preserve the Pi schema's item constraints, including recursive JSON references.
export function chordRecords<T>(schema: Schema<T>): Schema<T> {
  const copy = structuredClone(schema);
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return;
    if ("additionalProperties" in node && typeof node.additionalProperties === "object" &&
        !("properties" in node) && !("patternProperties" in node)) {
      Object.assign(node, { patternProperties: { "^[\\s\\S]*$": node.additionalProperties }, additionalProperties: false });
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(copy);
  return copy;
}

const name = str({ minLength: 1 });
const positive = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const natural = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const jsonObject = chordRecords(map(JsonValueSchema));
export const ConfigStateSchema = { settings: jsonObject, guidanceLayers: arr(str()), providers: arr(str()) };
export const HostModelCostSchema: Schema<HostModelCost> = obj({
  input: num(), output: num(), cacheRead: num(), cacheWrite: num(),
});
export const HostModelAuthSchema: Schema<HostModelAuth> = union([
  obj({ kind: lit("api_key"), apiKey: str() }),
  obj({ kind: lit("oauth"), provider: name, accountId: opt(str()), accessToken: name,
    refreshToken: opt(str()), expiresAt: opt(num()), deviceId: opt(str()) }),
  obj({ kind: lit("env"), env: map(str()) }),
  obj({ kind: lit("none") }),
]);
const model = { provider: name, modelId: name };
export const EffortSchema: Schema<Effort> = oneOf(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const effort = EffortSchema;
const info = {
  ...model, targetProvider: opt(str()), name: opt(str()), connectionName: opt(str()), api: opt(str()),
  contextWindow: opt(num()), maxTokens: opt(num()), supportsImages: opt(bool()), supportsAudio: opt(bool()),
  supportsVideo: opt(bool()), reasoning: opt(bool()), cost: opt(HostModelCostSchema), thinkingLevel: opt(str()),
  efforts: opt(arr(effort)), defaultEffort: opt(effort),
};
export const HostModelInfoSchema: Schema<HostModelInfo> = obj(info);
export const HostModelResolvedSchema: Schema<HostModelResolved> = obj({
  ...info, auth: opt(HostModelAuthSchema), authKind: opt(oneOf(["oauth", "api_key", "none", "env"])),
  env: opt(map(str())), baseUrl: opt(str()), apiKey: opt(str()), headers: opt(map(union([str(), nul()]))),
  fallback: opt(obj(model)),
});
export const HostModelDefaultSchema: Schema<HostModelDefault> = obj({ ...model, thinkingLevel: opt(str()) });
export const HostToolSpecSchema: Schema<HostToolSpec> = obj({
  name, description: str(), inputSchema: jsonObject, outputSchema: opt(jsonObject), namespace: opt(str()),
  deferred: opt(bool()), replay: opt(oneOf(["safe", "unsafe"])), requiresApproval: opt(bool()), approvalPreview: opt(jsonObject),
});
export const HostToolCallSchema: Schema<HostToolCall> = obj({
  sessionId: name, conversationId: positive, actorId: name, callId: name, tool: name, args: jsonObject, approved: opt(bool()),
});
export const HostToolContentBlockSchema: Schema<HostToolContentBlock> = union([
  obj({ type: lit("text"), text: str() }), obj({ type: lit("image"), data: str(), mimeType: name }),
]);
export const HostToolResultSchema: Schema<HostToolResult> = obj({
  text: opt(str()), output: opt(arr(HostToolContentBlockSchema)), details: opt(jsonObject),
  structuredOutput: opt(JsonValueSchema), receipt: opt(jsonObject), isError: opt(bool()),
});

export const MultiplexQuerySchema = obj({ id: name, viewerSeatId: name, channelId: opt(name),
  beforeSeq: opt(positive), limit: opt(natural) });
export const MultiplexSummarySchema = obj({ seats: natural, channels: natural, activeBarriers: natural,
  lockedArtifacts: natural, disposition: MuxDispositionSchema, parentSessionId: opt(str()),
  label: opt(str()), coordinationSummary: arr(str()) });
const lineage = { disposition: opt(oneOf(["live", "rehearsal"])), label: opt(str()) };
export const SessionBranchSchema = union([
  obj({ mode: lit("cow"), ...lineage, forkSeq: opt(natural) }),
  obj({ mode: lit("clone"), ...lineage }),
]);
const target = { conversationId: opt(positive) };
export const SessionForkSchema = union([SessionBranchSchema, obj({ ...target, mode: opt(lit("conversation")),
  entryId: positive, rebindActorId: opt(name), actorName: opt(str()), standing: opt(bool()) })]);
export const ForkResultSchema = obj({ conversationId: positive, sessionId: opt(name),
  disposition: opt(MuxDispositionSchema), label: opt(str()) });
export const RoomSummarySchema = obj({ id: name, members: arr(str()), observers: opt(arr(str())), parts: map(str()), revision: natural,
  messageCount: natural, archetype: opt(MuxChannelArchetypeSchema) });
export const RoomMessageSchema = obj({ id: positive, roomId: name, actorId: name, text: str(), at: num(),
  delivery: opt(MuxDeliveryModeSchema), stage: opt(name) });
export const RoomReadResultSchema = obj({ rooms: arr(RoomSummarySchema), messages: opt(arr(RoomMessageSchema)) });
const change = { ...target, id: name, kind: opt(name), expectedRevision: opt(natural), revision: opt(positive) };
const part = { ...change, partId: name, metadata: opt(jsonObject) };
const content = [{ content: str() }, { text: str() }] as const;
export const ArtifactMutationSchema = union([
  chordRecords(MuxArtifactActionSchema),
  obj({ ...change, action: lit("create"), kind: name, text: opt(str()), authorSeatId: opt(name), membrane: opt(MuxMembraneSpecSchema) }),
  obj({ ...change, action: lit("revise"), text: str(), authorSeatId: opt(name), expectedPartRevision: opt(natural) }),
  ...content.map(fields => obj({ ...part, ...fields, action: lit("upsertPart"), authorSeatId: name,
    afterPartId: opt(name), expectedPartRevision: opt(natural) })),
  ...content.map(fields => obj({ ...part, ...fields, action: lit("editPart"), authorSeatId: opt(name),
    expectedPartRevision: positive })),
  obj({ ...change, action: lit("releaseThrough"), partId: name }),
  obj({ ...change, action: lit("signOff"), seatId: name }),
  obj({ ...change, action: lit("lock"), seatId: opt(name) }),
  obj({ ...change, action: lit("amend"), seatId: opt(name), reason: name, text: opt(str()) }),
]);
const meta = { id: name, kind: name, revision: positive, locked: bool() };
const fact = union([num(), str(), bool()]);
const obligation = obj({ id: name, kind: name, mustLock: opt(bool()), before: opt(arr(str())),
  when: opt(obj({ field: str(), op: oneOf(["gt", "gte", "eq", "lt", "lte"]), value: fact })),
  active: bool(), satisfied: bool(), currentRevision: opt(positive), locked: opt(bool()) });
export const ArtifactListSchema = obj({ items: arr(obj(meta)), total: natural, workflow: union([str(), nul()]),
  turnId: union([str(), nul()]), facts: map(fact), obligations: arr(obligation) });
export const ArtifactReadSchema = obj({ ...meta, text: str(), history: opt(arr(obj({ revision: positive, text: str() }))) });
export const ArtifactMutationResultSchema = obj({ ok: bool(), item: opt(obj(meta)), artifact: opt(MuxArtifactDocSchema),
  part: opt(MuxArtifactPartDocSchema), currentRevision: opt(natural), error: opt(str()) });

export const HostGuidanceOverlayFileSchema: Schema<HostGuidanceOverlayFile> = obj({
  content: str(),
  off: opt(bool()),
  mode: opt(oneOf(["replace", "append"])),
});
export const HostGuidanceOverlayResultSchema: Schema<HostGuidanceOverlayResult> = union([
  obj({ unchanged: lit(true), revision: str() }),
  obj({ unchanged: lit(false), revision: str(), files: chordRecords(map(HostGuidanceOverlayFileSchema)) }),
]);

export const ActorModelRefSchema = obj(model);
export const ActorSamplingSchema: Schema<ActorSampling> = obj({
  temperature: opt(num()),
  topP: opt(num()),
  topK: opt(natural),
  minP: opt(num()),
  maxTokens: opt(positive),
  presencePenalty: opt(num()),
  frequencyPenalty: opt(num()),
  repetitionPenalty: opt(num()),
  seed: opt(int()),
  stop: opt(arr(str())),
});
export const ActorLimitsSchema: Schema<ActorLimits> = obj({
  maxTurns: opt(positive),
  maxTokens: opt(positive),
  maxOutputTokens: opt(positive),
  minAnswerTokens: opt(natural),
  timeoutMs: opt(positive),
});
export const ActorToolsSpecSchema: Schema<ActorToolsSpec> = union([
  arr(name),
  obj({ remove: arr(name) }),
  chordRecords(map(oneOf(["on", "off", "deferred"]))),
]);
export const ActorSummarySchema: Schema<ActorSummary> = obj({
  id: name,
  role: opt(name),
  name: str(),
  conversationId: positive,
  standing: opt(bool()),
  model: opt(ActorModelRefSchema),
  thinkingLevel: opt(EffortSchema),
  sampling: opt(ActorSamplingSchema),
  limits: opt(ActorLimitsSchema),
});

const ensureActorFields = {
  role: opt(union([name, nul()])),
  name: opt(str()),
  standing: opt(bool()),
  systemPrompt: opt(str()),
  model: opt(union([ActorModelRefSchema, nul()])),
  thinkingLevel: opt(union([EffortSchema, nul()])),
  sampling: opt(union([ActorSamplingSchema, nul()])),
  limits: opt(union([ActorLimitsSchema, nul()])),
  tools: opt(union([ActorToolsSpecSchema, nul()])),
};
export const EnsureActorInputSchema = union([
  obj({ id: name, actorId: opt(name), ...ensureActorFields }),
  obj({ actorId: name, id: opt(name), ...ensureActorFields }),
]);
export const EnsureActorOutputSchema = obj({
  id: name,
  role: opt(name),
  name: str(),
  conversationId: positive,
  standing: bool(),
  model: opt(ActorModelRefSchema),
  thinkingLevel: opt(EffortSchema),
  sampling: opt(ActorSamplingSchema),
  limits: opt(ActorLimitsSchema),
});
