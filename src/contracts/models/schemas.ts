// CONTRACT-SPEC §§2, 4, 8. Pi Schema validates both ends of each Chord call.
// Only the worker resolution schema can carry provider credentials.
import { arr, bool, int, lit, map, nul, num, obj, oneOf, opt, str, union, type Schema } from "@earendil-works/pi-schema";
import { JsonValueSchema, MuxArtifactActionSchema, MuxArtifactDocSchema, MuxArtifactPartDocSchema,
  MuxBarrierModeSchema, MuxChannelArchetypeSchema, MuxChannelDocSchema, MuxDeliveryModeSchema,
  MuxDispositionSchema, MuxMembraneSpecSchema, MuxMessageDocSchema, MuxSeatRecordSchema,
  SeatFaultRecordSchema } from "pi-multiplex/schemas";
import type { ActorLimits, ActorSampling, ActorToolsSpec, Effort, HoldScopeKind, HostActorHeldEvent,
  HostGuidanceOverlayFile, HostGuidanceOverlayResult,
  HostModelAcpConfig, HostModelAuth, HostModelCost, HostModelDefault, HostModelInfo, HostModelResolved,
  HostToolCall, HostToolContentBlock, HostToolResult, HostToolSpec } from "../host-types.ts";
import type {
  AbortEpochInput, AbortEpochResult, ActiveHoldsSummary, ActorSummary, AnswerApprovalInput, AnswerQuestionInput,
  CutoffActorsInput, CutoffActorsResult, ReadActorEventsInput, ReadActorEventsResult, RphActorStreamEvent,
  CurateWindowDirectInput, CurateWindowDirectResult, EditQueuedSubmissionInput, EditQueuedSubmissionResult,
  HoldsDoc, HotSwapModelInput, HotSwapModelResult, HumanGateResolveOutcome, JoinStandingActorsInput,
  JoinStandingActorsResult, MuxArtifactLockState, MuxPartReadiness, PendingApprovalView, PendingQuestionView,
  ReadDocumentSliceInput, ReadDocumentSliceResult, ReadEventsInput, ReadEventsResult, ScopedHoldInput,
  ScopedHoldRecord, ScopedHoldResult, SessionStreamEvent, SubmissionDeliveryPhase, WaitGraphDoc, WaitGraphEdgeRecord,
  WakeActorNowInput, WakeActorNowResult, WakeStandingActorsInput, WakeStandingActorsResult,
  WithdrawQueuedSubmissionInput, WithdrawQueuedSubmissionResult,
} from "./types.ts";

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
export const HostModelAcpConfigSchema: Schema<HostModelAcpConfig> = obj({
  connectionId: name,
  binaryPath: opt(str()),
  rootDir: opt(str()),
  maxConcurrentPrompts: opt(positive),
  extraArgs: opt(arr(str())),
  structuredOutputSchema: opt(jsonObject),
});
const info = {
  ...model, targetProvider: opt(str()), name: opt(str()), connectionName: opt(str()), api: opt(str()),
  transport: opt(str()),
  contextWindow: opt(num()), maxTokens: opt(num()), supportsImages: opt(bool()), supportsAudio: opt(bool()),
  supportsVideo: opt(bool()), reasoning: opt(bool()), cost: opt(HostModelCostSchema), thinkingLevel: opt(str()),
  efforts: opt(arr(effort)), defaultEffort: opt(effort),
};
export const HostModelInfoSchema: Schema<HostModelInfo> = obj(info);
export const HostModelResolvedSchema: Schema<HostModelResolved> = obj({
  ...info, auth: opt(HostModelAuthSchema), authKind: opt(oneOf(["oauth", "api_key", "none", "env"])),
  env: opt(map(str())), baseUrl: opt(str()), apiKey: opt(str()), headers: opt(map(union([str(), nul()]))),
  acp: opt(HostModelAcpConfigSchema),
  fallback: opt(obj(model)),
});
export const HostModelDefaultSchema: Schema<HostModelDefault> = obj({ ...model, thinkingLevel: opt(str()) });
export const HostToolSpecSchema: Schema<HostToolSpec> = obj({
  name, description: str(), inputSchema: jsonObject, outputSchema: opt(jsonObject), namespace: opt(str()),
  deferred: opt(bool()), replay: opt(oneOf(["safe", "unsafe"])), requiresApproval: opt(bool()), approvalPreview: opt(jsonObject),
  roleProjections: opt(chordRecords(map(obj({ description: opt(str()), inputSchema: jsonObject })))),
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

export const RphDrainStageOptionsSchema = obj({
  stage: name,
  seatIds: opt(arr(name)),
  now: opt(num()),
  runEpochId: opt(name),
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
const part = { ...change, partId: name, metadata: opt(jsonObject), basedOnArtifactRevision: opt(positive),
  feedsFromSectionIds: opt(arr(name)) };
const muxPart = { ...target, artifactId: name, expectedRevision: opt(natural), now: opt(num()), partId: name,
  metadata: opt(jsonObject), basedOnArtifactRevision: opt(positive), feedsFromSectionIds: opt(arr(name)) };
const content = [{ content: str() }, { text: str() }] as const;
export const MuxArtifactLockStateSchema: Schema<MuxArtifactLockState> = oneOf(["drafting", "locked", "amending"]);
export const MuxPartReadinessSchema: Schema<MuxPartReadiness> = oneOf(["drafting", "anchored", "superseded", "released"]);
export const ArtifactMutationSchema = union([
  chordRecords(MuxArtifactActionSchema),
  obj({ ...muxPart, content: str(), action: lit("upsertPart"), authorSeatId: name,
    afterPartId: opt(name), expectedPartRevision: opt(natural) }),
  obj({ ...muxPart, content: str(), action: lit("editPart"), authorSeatId: opt(name),
    expectedPartRevision: positive }),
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
  obj({ ...target, artifactId: name, action: lit("beginAmend"), expectedLockedRevision: positive, actorSeatId: name }),
  obj({ ...target, id: name, action: lit("beginAmend"), expectedLockedRevision: positive, actorSeatId: name }),
  obj({ ...target, artifactId: name, action: lit("relockAmend"), expectedDraftRevision: positive,
    amendedSectionIds: arr(str()), content: opt(str()), text: opt(str()) }),
  obj({ ...target, id: name, action: lit("relockAmend"), expectedDraftRevision: positive,
    amendedSectionIds: arr(str()), content: opt(str()), text: opt(str()) }),
  obj({ ...target, artifactId: name, action: lit("cancelAmend"), expectedDraftRevision: positive }),
  obj({ ...target, id: name, action: lit("cancelAmend"), expectedDraftRevision: positive }),
]);
export const ArtifactPartViewSchema = obj({
  artifactId: name, partId: name, revision: positive, content: str(), metadata: opt(jsonObject),
  authorSeatId: name, updatedAt: num(), readiness: opt(MuxPartReadinessSchema),
  basedOnArtifactRevision: opt(positive), feedsFromSectionIds: opt(arr(name)),
});
export const RphMuxArtifactViewSchema = obj({
  id: name, kind: name, revision: positive, locked: bool(), lockedBy: opt(str()), signOffs: arr(str()),
  releasedThroughPart: opt(str()), partOrder: arr(str()), membrane: MuxMembraneSpecSchema, updatedAt: num(),
  lockState: opt(MuxArtifactLockStateSchema), lockedRevision: opt(natural), draftRevision: opt(natural),
  partReadiness: opt(chordRecords(map(MuxPartReadinessSchema))),
  parts: arr(ArtifactPartViewSchema),
});
const ActiveBarrierViewSchema = obj({
  waitingSeatId: str(), targetSeatIds: arr(str()), mode: MuxBarrierModeSchema, satisfiedBy: arr(str()),
  faults: chordRecords(map(SeatFaultRecordSchema)),
  status: oneOf(["cancelled", "faulted", "satisfied", "timed_out", "waiting"]),
  deadlineAt: opt(num()), channelId: opt(str()), createdAt: opt(num()),
});
export const RphReadMultiplexViewResultSchema = obj({
  seats: arr(chordRecords(MuxSeatRecordSchema)),
  visibleChannels: arr(chordRecords(MuxChannelDocSchema)),
  messages: arr(chordRecords(MuxMessageDocSchema)),
  artifacts: arr(RphMuxArtifactViewSchema),
  activeBarriers: arr(ActiveBarrierViewSchema),
  coordinationSummary: arr(str()),
});
const meta = { id: name, kind: name, revision: positive, locked: bool(), lockState: opt(MuxArtifactLockStateSchema),
  lockedRevision: opt(natural), draftRevision: opt(natural),
  partReadiness: opt(chordRecords(map(MuxPartReadinessSchema))) };
const fact = union([num(), str(), bool()]);
const obligation = obj({ id: name, kind: name, mustLock: opt(bool()), before: opt(arr(str())),
  when: opt(obj({ field: str(), op: oneOf(["gt", "gte", "eq", "lt", "lte"]), value: fact })),
  active: bool(), satisfied: bool(), currentRevision: opt(positive), locked: opt(bool()) });
export const ArtifactListSchema = obj({ items: arr(obj(meta)), total: natural, workflow: union([str(), nul()]),
  turnId: union([str(), nul()]), facts: chordRecords(map(fact)), obligations: arr(obligation) });
export const ArtifactReadSchema = obj({ ...meta, text: str(), parts: opt(arr(ArtifactPartViewSchema)),
  history: opt(arr(obj({ revision: positive, text: str() }))) });
export const ArtifactMutationResultSchema = obj({ ok: bool(), item: opt(obj(meta)), artifact: opt(MuxArtifactDocSchema),
  part: opt(MuxArtifactPartDocSchema), lockState: opt(MuxArtifactLockStateSchema), lockedRevision: opt(natural),
  draftRevision: opt(natural), partReadiness: opt(chordRecords(map(MuxPartReadinessSchema))),
  currentRevision: opt(natural), error: opt(str()) });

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
  standingPaused: opt(bool()),
  configGeneration: opt(natural),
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
  standingPaused: opt(bool()),
  configGeneration: opt(natural),
  model: opt(ActorModelRefSchema),
  thinkingLevel: opt(EffortSchema),
  sampling: opt(ActorSamplingSchema),
  limits: opt(ActorLimitsSchema),
});

export const HoldScopeKindSchema: Schema<HoldScopeKind> = oneOf(["actor", "room", "session", "standing_actor"]);
export const HostActorHeldEventSchema: Schema<HostActorHeldEvent> = obj({
  sessionId: name,
  actorId: name,
  scope: HoldScopeKindSchema,
});

export const WaitGraphEdgeRecordSchema: Schema<WaitGraphEdgeRecord> = obj({
  waiterNodeId: name,
  targetNodeIds: arr(name),
  kind: oneOf(["room_listen", "actor_join", "delegate_wait"]),
  signalKey: name,
  priority: num(),
  createdAt: num(),
});
export const WaitGraphDocSchema: Schema<WaitGraphDoc> = obj({
  edges: chordRecords(map(WaitGraphEdgeRecordSchema)),
  revision: natural,
});

export const ScopedHoldRecordSchema: Schema<ScopedHoldRecord> = obj({
  scope: HoldScopeKindSchema,
  targetId: opt(str()),
  runEpochId: opt(str()),
  reason: opt(str()),
  heldAt: num(),
});
export const HoldsDocSchema: Schema<HoldsDoc> = obj({
  runEpochId: str(),
  sessionHold: opt(ScopedHoldRecordSchema),
  roomHolds: chordRecords(map(ScopedHoldRecordSchema)),
  actorHolds: chordRecords(map(ScopedHoldRecordSchema)),
  revision: natural,
});
export const ActiveHoldsSummarySchema: Schema<ActiveHoldsSummary> = obj({
  sessionHeld: bool(),
  roomHeldIds: arr(str()),
  actorHeldIds: arr(str()),
  standingPausedActorIds: arr(str()),
});
export const ScopedHoldInputSchema: Schema<ScopedHoldInput> = obj({
  scope: HoldScopeKindSchema,
  targetId: opt(str()),
  action: oneOf(["hold", "resume"]),
  runEpochId: opt(str()),
  expectedExecutionRev: opt(str()),
  reason: opt(str()),
});
export const ScopedHoldResultSchema: Schema<ScopedHoldResult> = obj({
  ok: bool(),
  code: opt(oneOf(["target_changed", "not_found"])),
  currentExecutionRev: str(),
  activeHolds: ActiveHoldsSummarySchema,
});

export const SubmissionDeliveryPhaseSchema: Schema<SubmissionDeliveryPhase> = oneOf([
  "waiting_to_send", "held_at_seat", "delivered_to_model", "acted_on", "withdrawn", "rejected",
]);
export const EditQueuedSubmissionInputSchema: Schema<EditQueuedSubmissionInput> = obj({
  conversationId: opt(positive),
  actorId: opt(name),
  requestId: name,
  text: str(),
});
export const EditQueuedSubmissionResultSchema: Schema<EditQueuedSubmissionResult> = union([
  obj({ ok: lit(true), phase: SubmissionDeliveryPhaseSchema }),
  obj({ ok: lit(false), code: oneOf(["already_delivered", "not_found"]), phase: opt(SubmissionDeliveryPhaseSchema) }),
]);
export const WithdrawQueuedSubmissionInputSchema: Schema<WithdrawQueuedSubmissionInput> = obj({
  conversationId: opt(positive),
  actorId: opt(name),
  requestId: name,
});
export const WithdrawQueuedSubmissionResultSchema: Schema<WithdrawQueuedSubmissionResult> = union([
  obj({ ok: lit(true) }),
  obj({ ok: lit(false), code: oneOf(["already_delivered", "not_found"]) }),
]);
export const WakeActorNowInputSchema: Schema<WakeActorNowInput> = obj({
  actorId: name,
  requestId: opt(name),
});
export const WakeActorNowResultSchema: Schema<WakeActorNowResult> = obj({
  ok: bool(),
  submissionId: opt(positive),
});

export const WakeStandingActorsInputSchema: Schema<WakeStandingActorsInput> = obj({
  runEpochId: opt(str()),
  targets: arr(obj({
    actorId: name,
    text: str(),
    purpose: opt(str()),
    sliceTag: opt(str()),
    requestId: opt(str()),
  })),
});
export const WakeStandingActorsResultSchema: Schema<WakeStandingActorsResult> = obj({
  woken: arr(obj({
    actorId: name,
    conversationId: positive,
    submissionId: positive,
    requestId: opt(str()),
  })),
});
export const JoinStandingActorsInputSchema: Schema<JoinStandingActorsInput> = obj({
  actorIds: arr(name),
  submissionIds: opt(chordRecords(map(positive))),
  mode: oneOf(["any", "all"]),
  timeoutMs: opt(natural),
});
export const JoinStandingActorsResultSchema: Schema<JoinStandingActorsResult> = obj({
  status: oneOf(["settled", "timed_out", "cycle_detected", "faulted"]),
  settled: arr(obj({
    actorId: name,
    conversationId: positive,
    submissionId: opt(positive),
    status: oneOf(["done", "unanswered", "aborted", "faulted"]),
    answer: opt(positive),
  })),
  cyclePath: opt(arr(str())),
  brokenEdge: opt(obj({ fromNodeId: name, toNodeId: name })),
});
export const CutoffActorsInputSchema: Schema<CutoffActorsInput> = obj({
  sessionId: opt(name), actorIds: arr(name, { minItems: 1 }), reason: opt(name),
});
export const CutoffActorsResultSchema: Schema<CutoffActorsResult> = obj({
  ok: bool(), tasksAborted: natural, submissionsAborted: natural,
});
export const AbortEpochInputSchema: Schema<AbortEpochInput> = obj({
  sessionId: opt(name),
  runEpochId: name,
  silent: opt(bool()),
});
export const AbortEpochResultSchema: Schema<AbortEpochResult> = obj({
  ok: bool(),
  runEpochId: name,
  tasksAborted: natural,
  submissionsAborted: natural,
});

const humanGateBase = {
  id: name,
  runEpochId: opt(str()),
  actorId: str(),
  taskId: positive,
  callId: str(),
  revision: positive,
  createdAt: num(),
};
export const PendingQuestionViewSchema: Schema<PendingQuestionView> = obj({
  ...humanGateBase,
  kind: oneOf(["question", "artifact_hold"]),
  key: name,
  question: str(),
  choices: opt(arr(str())),
  conversationId: opt(positive),
});
export const PendingApprovalViewSchema: Schema<PendingApprovalView> = obj({
  ...humanGateBase,
  kind: oneOf(["tool_approval", "spend_limit"]),
  key: name,
  tool: opt(str()),
  args: opt(JsonValueSchema),
  digest: str(),
  baseStateRevision: opt(str()),
  conversationId: opt(positive),
  preview: opt(jsonObject),
  spendSnapshot: opt(obj({ currentUsd: num(), limitUsd: num(), tokensUsed: natural })),
});
export const HumanGateResolveOutcomeSchema: Schema<HumanGateResolveOutcome> = union([
  obj({ status: lit("resolved") }),
  obj({ status: lit("already_answered") }),
  obj({ status: lit("target_changed"), currentRevision: opt(str()) }),
  obj({ status: lit("expired") }),
]);
export const AnswerQuestionInputSchema: Schema<AnswerQuestionInput> = obj({
  taskId: positive,
  key: name,
  callId: str(),
  expectedRevision: positive,
  action: oneOf(["pass_empty", "answer"]),
  answer: opt(str()),
});
export const AnswerApprovalInputSchema: Schema<AnswerApprovalInput> = obj({
  taskId: positive,
  key: name,
  callId: str(),
  expectedRevision: positive,
  digest: str(),
  decision: oneOf(["approve", "deny", "approve_spend_limit", "end_job"]),
  nextSpendLimitUsd: opt(num()),
});

export const HotSwapModelInputSchema: Schema<HotSwapModelInput> = obj({
  actorId: name,
  expectedExecutionRev: opt(str()),
  model: ActorModelRefSchema,
  thinkingLevel: opt(EffortSchema),
  sampling: opt(union([ActorSamplingSchema, nul()])),
  persistDefault: opt(bool()),
  previewOnly: opt(bool()),
});
export const HotSwapModelResultSchema: Schema<HotSwapModelResult> = obj({
  ok: bool(),
  status: oneOf(["preview", "pending_next_call", "applied", "target_changed", "expired", "invalid_effort"]),
  fitsContextWindow: bool(),
  currentTokens: natural,
  targetContextWindow: natural,
  handleRescueTokensEstimated: natural,
  prefixCacheResetRequired: lit(true),
  configGeneration: natural,
});

const actorEvent = { conversationId: name, eventSeq: positive };
const actorCall = { ...actorEvent, callIndex: natural };
const toolEvent = { ...actorCall, toolCallId: str(), toolName: str() };
export const RphActorStreamEventSchema: Schema<RphActorStreamEvent> = union([
  obj({ kind: lit("reasoning_delta"), ...actorCall, textDelta: str() }),
  obj({ kind: lit("reasoning_done"), ...actorCall, durationMs: num({ minimum: 0 }) }),
  obj({ kind: lit("tool_call"), ...toolEvent, argsPreviewJson: str() }),
  obj({ kind: lit("tool_result"), ...toolEvent, isError: bool(), durationMs: num({ minimum: 0 }), summaryText: str() }),
  obj({ kind: lit("room_message"), ...actorEvent, roomId: name, fromActorId: name, toActorIds: opt(arr(name)), bodyPreview: str() }),
  obj({ kind: lit("output_delta"), ...actorCall, textDelta: str() }),
  obj({ kind: lit("error"), ...actorEvent, code: name, message: str(), recoverable: bool() }),
]);
const actorCursor = { conversationId: opt(name), afterEventSeq: natural, limit: opt(int({ minimum: 1, maximum: 200 })) };
export const ReadActorEventsInputSchema: Schema<ReadActorEventsInput> = obj(actorCursor);
export const CatalogActorEventsInputSchema = obj({ id: name, ...actorCursor });
export const ReadActorEventsResultSchema: Schema<ReadActorEventsResult> = obj({
  events: arr(RphActorStreamEventSchema), headEventSeq: natural, gapDetected: bool(),
});

export const SessionStreamEventSchema: Schema<SessionStreamEvent> = obj({
  eventSeq: positive,
  sourceId: name,
  sourceSeq: natural,
  callId: str(),
  kind: oneOf(["delta", "call_state", "structural"]),
  at: num(),
  text: opt(str()),
  state: opt(str()),
  data: opt(jsonObject),
});
export const ReadEventsInputSchema: Schema<ReadEventsInput> = obj({
  afterEventSeq: natural,
  limit: opt(int({ minimum: 1, maximum: 200 })),
});
export const ReadEventsResultSchema: Schema<ReadEventsResult> = obj({
  events: arr(SessionStreamEventSchema),
  headEventSeq: natural,
  gapDetected: bool(),
});

export const CurateWindowDirectInputSchema: Schema<CurateWindowDirectInput> = obj({
  id: name,
  conversationId: opt(positive),
  expectedHeadEntryId: natural,
  action: oneOf(["let_go", "bring_back", "handoff"]),
  entryIds: opt(arr(positive)),
  text: opt(str()),
  housekeepingCheckpoint: opt(bool()),
});
export const CurateWindowDirectResultSchema: Schema<CurateWindowDirectResult> = obj({
  ok: bool(),
  conflict: opt(bool()),
  newHeadEntryId: natural,
  tokens: natural,
});
export const ReadDocumentSliceInputSchema: Schema<ReadDocumentSliceInput> = obj({
  id: name,
  documentId: positive,
  seq: opt(positive),
  byteOffset: natural,
  maxBytes: opt(int({ minimum: 1, maximum: 65_536 })),
});
export const ReadDocumentSliceResultSchema: Schema<ReadDocumentSliceResult> = obj({
  sliceText: str(),
  byteOffset: natural,
  nextByteOffset: union([natural, nul()]),
  totalBytes: natural,
  seq: positive,
});
