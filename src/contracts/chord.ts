// PLAN §§2–4, 2.1.1.10. Chord routes each versioned RPC to the host that owns its state.
// CatalogContract hosts the worker-free PostgreSQL Read Plane; SessionContract hosts Execution-Plane mutations.
import { arr, bool, hostKind, int, map, method, nul, num, obj, oneOf, opt, remote,
  str, union, unknown, type Schema } from "@earendil-works/chord";
import type { ConversationView, Cursor, EntryRecord, Page, TaskGraph } from "@earendil-works/pi-durable";
import type {
  CompactionSummaryItem,
  ContextInventory,
  MigrationReport,
  ReadConversationResult,
  StandingSummaryRead,
  UsageWindowRead,
} from "./models/types.ts";
import type { HostGuidanceRoots, SessionKindTag } from "./host-types.ts";
import { CreateChannelOptionsSchema, MuxChannelDocSchema, MuxMessageDocSchema,
  MuxSeatRecordSchema, RegisterSeatInputSchema, SeatFaultRecordSchema,
  MuxDeliveryModeSchema, MuxDispositionSchema, MuxArtifactViewSchema } from "pi-multiplex/schemas";
import { AbortEpochInputSchema, AbortEpochResultSchema, ActorSummarySchema, AnswerApprovalInputSchema,
  AnswerQuestionInputSchema, ArtifactListSchema, ArtifactReadSchema, RoomReadResultSchema,
  chordRecords, ArtifactMutationResultSchema, ArtifactMutationSchema, ConfigStateSchema,
  CatalogActorEventsInputSchema, CutoffActorsInputSchema, CutoffActorsResultSchema, ReadActorEventsInputSchema, ReadActorEventsResultSchema,
  CurateWindowDirectInputSchema, CurateWindowDirectResultSchema, EditQueuedSubmissionInputSchema,
  EditQueuedSubmissionResultSchema, EnsureActorInputSchema, EnsureActorOutputSchema, ForkResultSchema,
  HoldsDocSchema, HostActorHeldEventSchema, HostGuidanceOverlayResultSchema, HostModelDefaultSchema,
  HostModelInfoSchema, HostModelResolvedSchema, HostToolCallSchema, HostToolResultSchema, HostToolSpecSchema,
  HotSwapModelInputSchema, HotSwapModelResultSchema, HumanGateResolveOutcomeSchema,
  JoinStandingActorsInputSchema, JoinStandingActorsResultSchema, MultiplexQuerySchema, MultiplexSummarySchema,
  PendingApprovalViewSchema, PendingQuestionViewSchema, ReadDocumentSliceInputSchema, ReadDocumentSliceResultSchema,
  ReadEventsInputSchema, ReadEventsResultSchema, RoomMessageSchema, RoomSummarySchema,
  RphDrainStageOptionsSchema, RphReadMultiplexViewResultSchema, ScopedHoldInputSchema,
  ScopedHoldResultSchema, SessionBranchSchema, SessionForkSchema, WaitGraphDocSchema,
  WakeActorNowInputSchema, WakeActorNowResultSchema, WakeStandingActorsInputSchema, WakeStandingActorsResultSchema,
  WithdrawQueuedSubmissionInputSchema, WithdrawQueuedSubmissionResultSchema } from "./models/schemas.ts";

export const ServerKind = hostKind("rph.server", {});
export const SessionKind = hostKind("rph.session", { id: str() });
const server = { version: 1, params: {}, hostAddress: () => ServerKind({}) } as const;
const worker = ({ id }: { id: string }) => SessionKind({ id });
const empty = obj({});
const byId = obj({ id: str() });
export const sessionKindTag = str<SessionKindTag>({ min: 1 });
const scope = map(str());
const fields = { kind: sessionKindTag, title: str(), scope, archived: bool() };
const summary = obj({
  id: str(),
  ...fields,
  createdAt: num(),
  updatedAt: num(),
  conversationId: opt(int()),
  preview: opt(str()),
});
const status = obj({ status: oneOf("starting", "running", "failed", "stopped"),
  pid: opt(int()), startedAt: opt(num()), error: opt(str()) });
const limit = opt(int({ min: 1 }));
export const sessionListScope = obj({
  chat: opt(str()),
  chatNone: opt(bool()),
  user: opt(str()),
  keyPrefix: opt(str()),
});
export const sessionList = obj({ kind: opt(sessionKindTag), archived: opt(bool()), limit,
  before: opt(obj({ updatedAt: num(), id: str() })), scope: opt(sessionListScope) });
export const sessionCreate = obj({ kind: opt(sessionKindTag), title: opt(str()), scope: opt(scope) });
export const sessionUpdate = obj({ id: str(), title: opt(str()), scope: opt(scope), archived: opt(bool()) });

const readTarget = { id: str(), conversationId: opt(int({ min: 1 })) };

export const CatalogContract = remote("rph.catalog", {
  ...server,
  state: { sessions: arr(summary), workers: map(status), ready: bool() },
  methods: {
    listSessions: method(sessionList, arr(summary)),
    getSession: method(byId, union([summary, nul()])),
    createSession: method(union([sessionCreate, obj({ parentSessionId: str(), fork: SessionBranchSchema })]), summary),
    updateSession: method(sessionUpdate, summary),
    archiveSession: method(obj({ id: str(), archived: opt(bool()) }), summary),
    deleteSession: method(byId, bool()),
    retryWorker: method(byId, bool()),
    migrateLegacy: method(empty, unknown() as Schema<MigrationReport>),
    readActorEvents: method(CatalogActorEventsInputSchema, ReadActorEventsResultSchema),
    // Worker-free PostgreSQL Read Plane (< 5 ms, 0 SessionWorker spawns)
    readConversation: method(obj({
      ...readTarget,
      limit,
      minEntryId: opt(int({ min: 1 })),
      maxEntryId: opt(int({ min: 1 })),
      order: opt(oneOf("ascending", "descending")),
    }), union([unknown() as Schema<ReadConversationResult>, nul()])),
    readContextInventory: method(obj({ ...readTarget }), union([unknown() as Schema<ContextInventory>, nul()])),
    readActors: method(byId, arr(ActorSummarySchema)),
    readRooms: method(obj({
      id: str(),
      actorId: opt(str()),
      roomId: opt(str()),
      before: opt(int()),
      limit,
    }), RoomReadResultSchema),
    readMultiplexView: method(MultiplexQuerySchema, union([RphReadMultiplexViewResultSchema, nul()])),
    readStandingSummary: method(obj({ ...readTarget }), union([unknown() as Schema<StandingSummaryRead>, nul()])),
    listCompactions: method(obj({ ...readTarget, limit }), unknown() as Schema<CompactionSummaryItem[]>),
    readUsageWindow: method(obj({ ...readTarget }), union([unknown() as Schema<UsageWindowRead>, nul()])),
    curateWindowDirect: method(CurateWindowDirectInputSchema, CurateWindowDirectResultSchema),
    readDocumentSlice: method(ReadDocumentSliceInputSchema, union([ReadDocumentSliceResultSchema, nul()])),
  },
});

const target = { conversationId: opt(int({ min: 1 })) };
const entryIds = arr(int({ min: 1 }));
const receipt = obj({ id: int(), conversationId: int() });
const model = obj({ provider: str(), modelId: str() });
export const windowOperation = obj({ ...target, action: oneOf("let_go", "bring_back", "handoff"),
  entryIds: opt(entryIds), text: opt(str()), housekeepingCheckpoint: opt(bool()), expectedHeadEntryId: opt(int({ min: 0 })) });
export const sendInput = obj({ ...target, text: str(), requestId: opt(str()), runEpochId: opt(str()),
  whenBusy: opt(oneOf("steer", "followUp", "reject")), onAbort: opt(oneOf("keep", "withdraw")) });
export const approvalAnswer = AnswerApprovalInputSchema;
export const questionAnswer = AnswerQuestionInputSchema;
export const sessionConfiguration = obj({ ...target, model: opt(union([model, nul()])),
  thinkingLevel: opt(oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max")) });
export const SessionContract = remote("rph.session", {
  version: 1, params: { id: str() }, hostAddress: worker,
  state: {
    pid: num(),
    headEventSeq: int({ min: 0 }),
    view: unknown() as Schema<ConversationView>,
    taskGraph: unknown() as Schema<TaskGraph>,
    waitGraph: WaitGraphDocSchema,
    holds: HoldsDocSchema,
    actors: arr(ActorSummarySchema),
    rooms: arr(RoomSummarySchema),
    multiplexSummary: MultiplexSummarySchema,
    pendingApprovals: arr(PendingApprovalViewSchema),
    pendingQuestions: arr(PendingQuestionViewSchema),
    contextInventory: unknown() as Schema<ContextInventory>,
  },
  methods: {
    ping: method(empty, obj({ pid: int(), id: str(), conversationId: int() })),
    submit: method(sendInput, receipt),
    editQueuedSubmission: method(EditQueuedSubmissionInputSchema, EditQueuedSubmissionResultSchema),
    withdrawQueuedSubmission: method(WithdrawQueuedSubmissionInputSchema, WithdrawQueuedSubmissionResultSchema),
    wakeActorNow: method(WakeActorNowInputSchema, WakeActorNowResultSchema),
    wakeActors: method(WakeStandingActorsInputSchema, WakeStandingActorsResultSchema),
    joinActors: method(JoinStandingActorsInputSchema, JoinStandingActorsResultSchema),
    continueRun: method(obj({ ...target, requestId: opt(str()) }), receipt),
    abort: method(obj({ ...target, submissionId: opt(int()) }), bool()),
    abortEpoch: method(AbortEpochInputSchema, AbortEpochResultSchema),
    cutoffActors: method(CutoffActorsInputSchema, CutoffActorsResultSchema),
    readActorEvents: method(ReadActorEventsInputSchema, ReadActorEventsResultSchema),
    holdScope: method(ScopedHoldInputSchema, ScopedHoldResultSchema),
    hotSwapModel: method(HotSwapModelInputSchema, HotSwapModelResultSchema),
    readEvents: method(ReadEventsInputSchema, ReadEventsResultSchema),
    entries: method(obj({ ...target, minEntryId: opt(int()), maxEntryId: opt(int()), limit,
      order: opt(oneOf("ascending", "descending")), cursor: opt(map(unknown())) }),
      unknown() as Schema<Page<EntryRecord, Cursor>>),
    configure: method(sessionConfiguration, bool()),
    ensureActor: method(EnsureActorInputSchema, EnsureActorOutputSchema),
    invalidateGuidance: method(obj({ revision: str() }), bool()),
    fork: method(SessionForkSchema, ForkResultSchema),
    registerSeat: method(chordRecords(RegisterSeatInputSchema), MuxSeatRecordSchema),
    reportSeatFault: method(SeatFaultRecordSchema, int()),
    retrySeat: method(obj({ seatId: str({ min: 1 }) }), MuxSeatRecordSchema),
    createChannel: method(chordRecords(CreateChannelOptionsSchema), MuxChannelDocSchema),
    drainStage: method(RphDrainStageOptionsSchema, arr(MuxMessageDocSchema)),
    promoteArtifacts: method(obj({ fromSessionId: str(), artifactIds: arr(str()) }), arr(MuxArtifactViewSchema)),
    discardBranch: method(empty, MuxDispositionSchema),
    compact: method(obj({ ...target, instructions: opt(str()) }), obj({ taskId: int() })),
    windowOp: method(windowOperation, bool()),
    answerApproval: method(approvalAnswer, HumanGateResolveOutcomeSchema),
    answerQuestion: method(questionAnswer, HumanGateResolveOutcomeSchema),
    excise: method(obj({ ...target, actorId: str(), entryIds, replacement: opt(str()) }), bool()),
    setWorkflow: method(obj({
      ...target,
      workflow: opt(union([str(), nul()])),
      turnId: opt(union([str(), nul()])),
      required: opt(arr(obj({
        id: str(),
        kind: str(),
        mustLock: opt(bool()),
        requiresFreshLock: opt(str()),
        before: opt(arr(str())),
        when: opt(obj({ field: str(), op: oneOf("gt", "gte", "eq", "lt", "lte"), value: union([num(), str(), bool()]) })),
      }))),
      facts: opt(map(union([num(), str(), bool()]))),
    }), bool()),
    listArtifacts: method(obj({ ...target, limit }), ArtifactListSchema),
    readArtifact: method(obj({ ...target, id: str(), revision: opt(int()), includeHistory: opt(bool()), historyLimit: opt(int({ min: 1 })) }),
      union([ArtifactReadSchema, nul()])),
    mutateArtifact: method(ArtifactMutationSchema, ArtifactMutationResultSchema),
    listRoomsForActor: method(obj({ actorId: str() }), arr(RoomSummarySchema)),
  },
});

export const ConversationContract = remote("rph.conversation", {
  version: 1, params: { id: str(), conversationId: int({ min: 1 }) }, hostAddress: worker,
  state: {
    view: unknown() as Schema<ConversationView>,
    contextInventory: unknown() as Schema<ContextInventory>,
  },
  methods: {},
});

const member = obj({ actorId: str() });
const addMemberInput = obj({ actorId: str(), partitionKey: opt(str()) });
export const RoomContract = remote("rph.room", {
  version: 1, params: { id: str(), roomId: str() }, hostAddress: worker,
  state: { room: RoomSummarySchema },
  methods: {
    postMessage: method(obj({ actorId: str(), text: str(), to: opt(union([str(), arr(str())])), wake: opt(bool()),
      urgent: opt(bool()), delivery: opt(MuxDeliveryModeSchema), stage: opt(str({ min: 1 })) }), RoomMessageSchema),
    listMessages: method(obj({ before: opt(int()), limit, actorId: opt(str()) }), arr(RoomMessageSchema)),
    updatePart: method(obj({ part: str(), text: str(), revision: int(), actorId: opt(str()) }), bool()),
    addMember: method(addMemberInput, bool()),
    removeMember: method(member, bool()),
  },
});

export const ConfigContract = remote("rph.config", {
  ...server,
  state: ConfigStateSchema,
  methods: {
    getSettings: method(empty, ConfigStateSchema.settings),
    updateSettings: method(obj({ settings: ConfigStateSchema.settings }), ConfigStateSchema.settings),
    listProviders: method(empty, arr(str())),
    listModels: method(obj({ sessionId: opt(str()), scope: opt(scope) }), arr(HostModelInfoSchema)),
    listGuidance: method(empty, arr(str())),
  },
});

export const HostToolsContract = remote("rph.host.tools", {
  ...server,
  state: {},
  methods: {
    definitions: method(obj({ sessionId: str(), scope: opt(scope) }), arr(HostToolSpecSchema)),
    invoke: method(HostToolCallSchema, HostToolResultSchema),
    onActorHeld: method(HostActorHeldEventSchema, bool()),
  },
});

export const HostModelsContract = remote("rph.host.models", {
  ...server,
  state: {},
  methods: {
    resolve: method(obj({
      sessionId: str(),
      provider: str(),
      modelId: str(),
      scope: opt(scope),
    }), union([HostModelResolvedSchema, nul()])),
    listProviders: method(obj({ sessionId: str() }), arr(str())),
    listModels: method(obj({ sessionId: opt(str()), scope: opt(scope) }), arr(HostModelInfoSchema)),
    defaultModel: method(obj({
      sessionId: str(),
      kind: opt(sessionKindTag),
      scope: opt(scope),
    }), union([HostModelDefaultSchema, nul()])),
  },
});

export const hostGuidanceRoots: Schema<HostGuidanceRoots> = obj({
  shipped: opt(str()),
  global: opt(str()),
  workspace: opt(str()),
  session: opt(str()),
  roots: opt(map(str())),
  unreached: opt(arr(str())),
  allowedTopDirs: opt(map(arr(str()))),
});
export const HostGuidanceContract = remote("rph.host.guidance", {
  ...server,
  state: {},
  methods: {
    roots: method(obj({ sessionId: str(), scope: opt(scope) }), hostGuidanceRoots),
    overlay: method(
      obj({ sessionId: str(), scope: opt(scope), actorRole: opt(str()), knownRevision: opt(str()) }),
      union([HostGuidanceOverlayResultSchema, nul()]),
    ),
  },
});
