// PLAN §§3–4,6, 2.1.1.10. Shared API for headless clients, Read Plane, and host slots.
// Chord schemas define RPC inputs; Pi Durable owns transcript gaps, live views, entries and task graphs.
import type { Implementation, Static } from "@earendil-works/chord";
import type { ConversationView, EntryRecord, TaskGraph, TranscriptItem, TranscriptView,
  UsageState } from "@earendil-works/pi-durable";
import type { CatalogContract, SessionContract, sendInput, windowOperation } from "../chord.ts";
import type { ActorLimits, ActorSampling, Effort, HostModelInfo, JsonObject } from "../host-types.ts";
import type { MultiplexSummarySchema } from "./schemas.ts";
import type { MuxChannelArchetype, MuxDeliveryMode, MuxArtifactDoc, MuxArtifactPartDoc } from "pi-multiplex/schemas";

type Catalog = Implementation<typeof CatalogContract>;
type Session = Implementation<typeof SessionContract>;
export type SessionSummary = Catalog["sessions"]["value"][number];
export type SessionKindType = SessionSummary["kind"];
export type WorkerStatusRecord = Catalog["workers"]["value"][string];
export type WorkerStateStatus = WorkerStatusRecord["status"];
export type ActorSummary = {
  id: string;
  role?: string;
  name: string;
  conversationId: number;
  standing?: boolean;
  model?: { provider: string; modelId: string };
  thinkingLevel?: Effort;
  sampling?: ActorSampling;
  limits?: ActorLimits;
};
export type MultiplexSummary = Static<typeof MultiplexSummarySchema>;
export type RoomSummary = { id: string; members: string[]; observers?: string[]; parts: Record<string, string>; archetype?: MuxChannelArchetype;
  revision: number; messageCount: number };
export type RoomMessage = { id: number; roomId: string; actorId: string; text: string; at: number;
  delivery?: MuxDeliveryMode; stage?: string };
export type PendingApproval = { taskId: number; key: string; digest: string; tool: string; args: unknown; conversationId?: number; preview?: JsonObject };
export type PendingQuestion = { taskId: number; key: string; question: string; choices?: string[]; conversationId?: number };
export type AttachmentFidelityState = "required_read" | "required_outlined" | "reference" | "missing";

export type ContextWindowItem = {
  entryId: number;
  kind: string;
  role?: string;
  tool?: string;
  inContext: boolean;
  omitted: boolean;
  tokens?: number;
  attachment?: AttachmentFidelityState;
  preview: string;
};
export type ContextInventory = { items: ContextWindowItem[]; tokens?: number; capacity?: number };

export type EntryProvenance = {
  actorName?: string;
  provider?: string;
  connectionName?: string;
  model?: string;
  effort?: string;
  timestamp?: number;
  durationMs?: number;
};

export type ReadConversationResult = {
  session: SessionSummary;
  conversationId: number;
  view: ConversationView;
  entries: EntryRecord[];
  hasEarlier: boolean;
  taskGraph: TaskGraph;
  actors: ActorSummary[];
  rooms: RoomSummary[];
  pendingApprovals: PendingApproval[];
  pendingQuestions: PendingQuestion[];
  contextInventory: ContextInventory;
  activeRun: boolean;
  provenance?: Record<string, EntryProvenance>;
  multiplexSummary?: MultiplexSummary;
};

export type StandingSummaryRead = {
  session: SessionSummary;
  conversationId: number;
  actor: { id: string; name: string; standing: boolean; stretch: number };
  model?: { provider: string; modelId: string; connectionName?: string };
  effort?: string;
  activeRun: boolean;
  contextInventory: ContextInventory;
  usage?: UsageState;
  latestEntries: EntryRecord[];
};

export type CompactionSummaryItem = {
  entryId: number;
  conversationId: number;
  head?: number;
  at: number;
  summary: string;
  tokens?: number;
  kind: string;
};

export type UsageWindowRead = {
  sessionId: string;
  conversationId: number;
  usage?: UsageState;
  contextInventory: ContextInventory;
};

export type RoomReadResult = {
  rooms: RoomSummary[];
  messages?: RoomMessage[];
};

export type ArtifactMeta = { id: string; kind: string; revision: number; locked: boolean };
export type EffectiveObligation = {
  id: string;
  kind: string;
  mustLock?: boolean;
  before?: string[];
  when?: { field: string; op: "gt" | "gte" | "eq" | "lt" | "lte"; value: number | string | boolean };
  active: boolean;
  satisfied: boolean;
  currentRevision?: number;
  locked?: boolean;
};
export type ArtifactListView = {
  items: ArtifactMeta[];
  total: number;
  workflow: string | null;
  turnId: string | null;
  facts: Record<string, number | string | boolean>;
  obligations: EffectiveObligation[];
};
export type ArtifactReadView = ArtifactMeta & {
  text: string;
  history?: { revision: number; text: string }[];
};
export type ArtifactMutationResult = {
  ok: boolean;
  item?: ArtifactMeta;
  artifact?: MuxArtifactDoc;
  part?: MuxArtifactPartDoc;
  currentRevision?: number;
  error?: string;
};

export type LegacySessionCandidate = SessionSummary & { dbPath: string; meta: Record<string, unknown> };
export type MigrationReport = {
  discovered: number;
  indexed: number;
  imported?: number;
  skipped?: number;
  errors: { path: string; code: string }[];
};
export type SendInput = Static<typeof sendInput>;
export type WindowOperation = Static<typeof windowOperation>;
export type SubmissionHandle = Awaited<ReturnType<Session["submit"]>>;
export type TranscriptGap = Extract<TranscriptItem, { kind: "gap" }>;
export interface RphTranscriptHandle {
  getSnapshot(): TranscriptView;
  subscribe(listener: () => void): () => void;
  loadEarlier(): Promise<TranscriptView>;
  fillGap(gap: TranscriptGap): Promise<TranscriptView>;
}
export type SessionTranscript = RphTranscriptHandle & { merge(view: ConversationView): TranscriptView };
export type SessionSnapshot = {
  id: string;
  multiplexSummary?: MultiplexSummary;
  pid: number;
  view: ConversationView;
  taskGraph: TaskGraph;
  actors: ActorSummary[];
  rooms: RoomSummary[];
  pendingApprovals: PendingApproval[];
  pendingQuestions: PendingQuestion[];
  contextInventory: ContextInventory;
  status: "connecting" | "live" | "disconnected" | "failed";
};

// Clients supply their own Chord context and own the lifetime of their watches.
type Methods<T> = { [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]:
  T[K] extends (args: infer A, ctx: infer _C) => infer R ? (args: A) => R : never };
export interface RphSessionClient extends Methods<Session> {
  readonly transcript: RphTranscriptHandle;
  getSnapshot(): SessionSnapshot;
  subscribe(listener: () => void): () => void;
  openChild(conversationId: number, transcript?: SessionTranscript): Promise<RphSessionClient>;
  listModels?(): Promise<HostModelInfo[]>;
  close(): Promise<void>;
}
export interface RphCatalogClient extends Methods<Catalog> {
  getSnapshot(): { sessions: SessionSummary[]; workers: Record<string, WorkerStatusRecord>; ready: boolean };
  subscribe(listener: () => void): () => void;
  openSession(id: string, transcript?: SessionTranscript): Promise<RphSessionClient>;
  listModels?(ask?: { sessionId?: string; scope?: Record<string, string> }): Promise<HostModelInfo[]>;
  close(): Promise<void>;
}
export const RAW_TITLE_RE = /^(?:(?:talk|chat|session|thread|conv|assistant)[-_]?[0-9a-f-]{6,}|st-[a-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isRawMachineTitle(title?: string | null): boolean {
  const trimmed = title?.trim() ?? "";
  return !trimmed || RAW_TITLE_RE.test(trimmed);
}

export function sessionKindLabel(kind: SessionKindType): string {
  switch (kind) {
    case "assistant": return "Assistant Thread";
    case "actor": return "Actor Session";
    case "standing": return "Standing Thread";
    default: return "Session";
  }
}

export function formatShortDate(timestamp?: number): string {
  const d = new Date(timestamp && Number.isFinite(timestamp) ? timestamp : Date.now());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}/${dd}/${d.getFullYear()}`;
}

export type RphChatMode = "assistant" | "actor" | "studio";
export interface RphUiSlots<TNode = unknown> {
  renderComposerAccessory?(session: SessionSnapshot): TNode;
  renderInspectorPanel?(session: SessionSnapshot): TNode;
  renderToolCard?(entry: EntryRecord, session: SessionSnapshot, pairedResults?: ReadonlyMap<string, EntryRecord>): TNode;
  renderApprovalPreview?(approval: PendingApproval, session: SessionSnapshot): TNode;
  renderHeaderBadges?(session: SessionSnapshot): TNode;
  renderRoomStage?(room: RoomSummary, session: SessionSnapshot): TNode;
  renderSidebarHeader?(): TNode;
}
export interface RphChatMountOptions<TNode = unknown> {
  client: RphSessionClient;
  theme?: string | Record<string, string>;
  slots?: RphUiSlots<TNode>;
  mode?: RphChatMode;
  speakerName?: string;
  models?: readonly HostModelInfo[];
}

export type RphExecEvent =
  | { type: "session_started"; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "tool_start"; taskId: number; tool: string; args: unknown }
  | { type: "tool_end"; taskId: number; result: unknown }
  | { type: "task_graph"; graph: TaskGraph }
  | { type: "approval_required"; approval: PendingApproval }
  | { type: "usage"; usage: UsageState }
  | { type: "done"; text: string }
  | { type: "error"; code: string; data?: unknown };
export const RPH_EXEC_EXIT = { DONE: 0, PARKED: 2, FAILED: 3 } as const;
