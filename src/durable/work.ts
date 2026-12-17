// An agent's work on a seat (build 2's design, §2; task 4.85): what the runner holds of its agent's
// conversation, whose run is Pi Durable's generation, one run for a stretch of work with every try of
// a call inside it. It is no loop: nothing here starts a second run after a failure or a cut. The
// runner's steps are the harness's extension of that generation, asked by the seat's hooks: its
// request hook lays out each request (Pi's `beforeRequest`), the call is the connection's own stream
// with what the run asks of it (the seat's `Models` hands each request to the work whose provider
// session it names, `stream`), the end of a call is heard as its stream ends (Pi's hook after a
// response returns nothing, so nothing after the stream could change what follows), the decision
// after a failed try is the runner's, given to Pi through its `onFailedAttempt` (`failed`), and the
// end of a round and an answer ask the runner's `finishTurn` and place what it queued. Each tool call
// is Pi's own tool task, whose hooks before and after it and whose tool's `execute` ask the runner's
// steps for it (`LoopCalls`), for an agent's own call, a found tool's and a script's alike. The calls
// of one answer are Pi's to order: each is asked about at once, and a tool that runs alone makes its
// whole round run one call after another.
//
// The agent's own work as the runner sees it (`state.messages`) is the work's; what each request
// carries is Pi's context of the conversation (`Conversation.context`), laid by the request hook in
// the runner's opening and words (`context.ts`, `requestLaid`). Before each request, at the gate,
// the runner's steps that change what it carries are done, and whatever they put in place that the
// record does not hold yet is written there (`Seat.sync`): edits of the entries it changed (a thing let
// go, brought back, a span the point gave), and what stands after the work as entries of its own
// (the owner's words, a change told, a tool loaded). The gate then waits for Pi to place that write,
// and the request is laid from the record alone, which is what the runner's copy holds: the request
// a session that lets nothing go sends is the same, and a restart finds every change where it was
// made. The messages given at work are Pi's inputs (a steer steers the run, a follow-up waits for
// the next run or the answer), joined to the runner's copy where Pi placed them. The events the
// runner hears (`AgentEvent`) are told in the order the work does each thing, so that the runner
// reads one shape from first to last.
//
// Waits a hook still holds, each of a task that parks it in Pi: the owner's hold (the gate before a
// request) and a judge's answer and the reply's hooks before release (the end of a round or an
// answer) are 4.89's; the run's point, which may make room in the request hook and after a request
// refused as too long, is 4.86's.
import type { AgentEvent, AgentToolResult, AgentTurnDecision, BeforeCompactDecision, BeforeCompactInput, LoopOpening, NetCompactInfo, NetCompactPlan, OpeningSection } from "../loop/types";
import { createAssistantMessageEventStream, normalizeContext, type Api, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type DeferredFetchOptions, type DeferredHandle, type Message, type Model, type SimpleStreamOptions, type SystemMessage, type TextContent, type Tool, type ToolCall, type ToolResultMessage, type TranscriptContext, type Usage as PiUsage, type UserMessage, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { EstimateOptions } from "@earendil-works/pi-ai/utils/estimate";
import { type AgentWork, type FoundCall, type KeptDocs, type KeptHeld, type RepeatsKept, type CallBefore, type CallEnding, type CallPass, type CallRecorded, CUT_OFF, type GateHold, type HelperSubmit, type LoopCalls, type LoopHeldTool, type LoopOptions, type PiCall, type SpentAside } from "../loop/types";
import type { CompactionSettings, ConversationId, EntryRecord, JsonObject, RetryDecision, SubmissionId, TaskId, ToolExecutionResult, ToolPark } from "@earendil-works/pi-durable";
import { playerStarted } from "../agents/player";
import { keepRecentFor } from "../sessions/compact";
import { CUT_RESULTS, resultOf } from "./view";
import { inboxEntryOf, type SaidData } from "./said";
import { inboxText } from "../standing/inbox";
import type { JsonValue, ToolContent } from "../contract";
import type { PromptPart } from "../files/api";
import type { TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { AgentSpan } from "../loop/telemetry";
import type { Seat } from "./seat";
import type { NoResultWords, OpeningKey } from "./context";

/** One call of the round under way, as it ended: its result message, and whether it asked to end the work. */
interface Ended {
  message: ToolResultMessage;
  terminate: boolean;
}

/** What the runner's request hook chose for the request being made, which the stream makes it with. */
interface Prepared {
  context: TranscriptContext;
  model: Model<Api>;
  thinkingLevel: ModelThinkingLevel;
}

/** A message given to the agent as Pi's input: its submission once admitted, and whether it waits for a run's start (`passive`, `startsRun: false`), or none where it could not be stored; and how it was given. */
interface Given {
  id: Promise<{ id: SubmissionId; passive: boolean } | undefined>;
  message: Message;
  kind: "steer" | "follow-up" | "queued";
  /** How it was given, as its entry says (`data.as`). */
  as: string;
}

export class SeatWork implements AgentWork {
  readonly conversation: ConversationId;
  readonly kept: KeptDocs;
  /** Its conversation's provider session, by which the seat's model finds the work a request is for. */
  provider: string | undefined;
  /** The owner's hold on its run, as its runner answers it, asked by its seat's gate before each request. */
  heldAt: (() => GateHold | undefined) | undefined;
  /** The child's place gate (`limits.turn.agentsAtOnce` and `limits.chat.agentsAtOnce`), asked at `beforeTurn`. */
  placeAt: (() => { until: Promise<void> } | undefined) | undefined;
  /** Resumes live parked helper calls of this conversation when a run left parked by a restart is taken up. */
  resumeParked: (() => Promise<void>) | undefined;
  /** Cleans up a parked tool call of this conversation if aborted while parked. */
  cancelParked: ((callId: string, tool: string, taskId: TaskId, checkpoint: JsonValue | undefined) => Promise<void>) | undefined;
  /** `.prompts/inbox.md` part for grouping `rph.said` entries in `requestLaid` and adopting externally steered `rph.said` entries. */
  inboxPart: PromptPart | undefined;
  /** The session recorder's outstanding start marker for a protected request. */
  sessionStart?: () => Promise<void>;
  /** Called when Pi places externally admitted `rph.said` entries during a busy run. */
  onExternalSaid: ((items: readonly SaidData[]) => void) | undefined;
  /** `rph.said` entry ids already accounted for in `this.#messages`. */
  readonly #seenSaid = new Set<number>();
  /** `rph.said` item ids (`SaidData.id`) already accounted for in `this.#messages`, including re-placed carry entries. */
  readonly #seenSaidIds = new Set<string>();
  readonly #seat: Seat;
  onSeat(seat: Seat): boolean { return this.#seat === seat && !seat.closing; }
  readonly #o: LoopOptions;
  readonly #tools: LoopHeldTool[];
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  /** What was given to its agent before this work was made that its record does not hold yet in this build's form (an earlier build's untaken messages, carried at its first run): it joins first at its next run, in the order given. */
  readonly #left: Message[] = [];
  /** What was given to its agent as Pi's inputs that Pi has not placed yet, in the order given: each joins the work where Pi places it (`#placeGiven`). `kind`: a steer, a follow-up, or what was left queued before this work was made. */
  readonly #given: Given[] = [];
  /** The write the gate submitted last, which Pi places as the gate next lets the request go (`gate`). */
  #synced = false;
  /** True after mid-work net compaction was armed so `beforeTurn` parks once and `GenerationTask.prepare` re-resolves `AgentDoc.compaction`. */
  #netArmed = false;
  /** The last Pi `CompactionEntry` head ID already adopted into the runner, so each compaction is adopted once. */
  #adoptedHead: number | undefined;
  /** How many requests this loop has laid so far, so `opening.current` runs on Call 2+ (or Call 1 when `checkFirst` is set). */
  #requests = 0;
  /** The opening's configuration, desired sections, section keys' meanings and notices part for Pi's `SystemEntry` sections. */
  readonly #opening: LoopOpening;
  #desired: Map<string, string>;
  #desiredOrder: string[];
  readonly #keys = new Map<string, OpeningKey>();
  readonly #persistedKeys = new Set<string>();
  #notices: PromptPart | undefined;
  /** Memoized baseline opening message and section update messages so object identity holds across calls. */
  #laidOpening: { key: string; message: SystemMessage } | undefined;
  readonly #laidUpdates = new Map<number, { key: string; message: SystemMessage }>();
  readonly #pending = new Set<string>();
  readonly #round = new Map<string, Ended>();
  /** The calls of the round under way that have begun (`tool_execution_start` given), and when each one's tool began to run. */
  /** How many pictures each call in flight gave, by its id, until its steps after it have run. */
  readonly #pictures = new Map<string, number>();
  readonly #begun = new Map<string, number | undefined>();
  /** The calls scripts made that have begun and not ended, by id: each begins once, whatever wakes it. */
  readonly #scriptBegun = new Set<string>();
  /** Settles once a run of its work has begun in this process: a call a restart left to run again waits for it. */
  readonly #running = Promise.withResolvers<void>();
  /** Whether a run of this work has begun in this process (after `agent_start`). */
  #started = false;
  #messages: Message[];
  #model: Model<Api>;
  #thinkingLevel: ModelThinkingLevel;
  #streaming = false;
  #prepared: Prepared | undefined;
  /** Aborts the call in flight at once, so a stop does not wait on pi durable's own abort, and a rule's cut ends that call alone (`cut`). */
  #call: AbortController | undefined;
  /** The call in flight was ended by a rule's cut (`cut`), not by a stop of the run: its answer is marked so (`CUT`). */
  #cutting = false;
  /** The messages this run added, for its `agent_end`. */
  #added: Message[] = [];
  /** Set by `abort`: the run under way ends, and nothing it queued is placed. */
  #aborted = false;
  /** Set when `afterTools` asked Pi to end the run (`terminate: true`: a question, a limit). */
  #terminated = false;
  /** What threw before a request (`fail`): the request is not made, and the run fails with it, whole. */
  #failed: { error: unknown } | undefined;
  /** Pending net compaction metadata armed for the next `beforeCompact` hook (`4.51 (e)`). */
  #pendingNet: NetCompactInfo | undefined;
  /** The runner's steps around each call. */
  readonly #calls: LoopCalls;
  /** Its conversation configured to the model its runner last gave it (`configure`): a run starts once it is. */
  configured: Promise<void> = Promise.resolve();
  /** The model its runner last configured its conversation to (`configure`), which pi durable may ask the seat for though the user's models no longer list it; before any, the one it was made with. */
  configuredModel: Model<Api>;

  /** How each run of its work is made in its agent's span (`rph.agent`), where its seat keeps telemetry. */
  readonly span: AgentSpan | undefined;

  constructor(seat: Seat, conversation: ConversationId, options: LoopOptions, tools: readonly LoopHeldTool[], view: Message[], calls: LoopCalls, kept: KeptDocs, left: readonly Message[] = [], queued: readonly { id: SubmissionId; message: Message; passive: boolean; as: string }[] = [], span?: AgentSpan) {
    this.#seat = seat;
    this.kept = kept;
    this.span = span;
    this.conversation = conversation;
    this.#o = options;
    this.#tools = [...tools];
    this.#messages = view;
    this.#calls = calls;
    // What was given to it and went into no request before this work was made: an earlier build's, carried as inputs at its next run and joined first there; Pi's queued inputs, joined as Pi places them (at its next run's start).
    this.#left.push(...left);
    for (const one of queued) this.#given.push({ id: Promise.resolve({ id: one.id, passive: one.passive }), message: one.message, kind: "queued", as: one.as });
    this.#model = options.model;
    this.configuredModel = options.model;
    this.#thinkingLevel = options.thinkingLevel ?? "off";
    this.#opening = options.opening ?? { first: true, baseline: [] };
    this.#desired = new Map(this.#opening.baseline.map((s) => [s.key, s.text]));
    this.#desiredOrder = this.#opening.baseline.map((s) => s.key);
    for (const s of this.#opening.baseline) if (s.of !== undefined) this.#keys.set(s.key, s.of);
    this.#notices = this.#opening.notices;
  }

  /** Whether this agent's opening comes first in its requests (false for a writer whose prompt precedes its opening). */
  get openingFirst(): boolean {
    return this.#opening.first;
  }

  /** Whether a continuing conversation's existing baseline `SystemEntry` should be replaced (a talk whose opening was made afresh). */
  get replaceBaseline(): boolean {
    return this.#opening.replaceBaseline === true;
  }

  /** The baseline sections that open a fresh context for this agent. */
  openingBaseline(): readonly OpeningSection[] {
    return this.#opening.baseline;
  }

  /** Current ordered keys of the desired opening sections registered as Pi `PromptSection`s. */
  openingKeys(): readonly string[] {
    return this.#desiredOrder;
  }

  /** Current desired text of opening section `key`, or `undefined` when switched off. */
  sectionText(key: string): string | undefined {
    return this.#desired.get(key);
  }

  /** What opening section `key` stands for, for wording updates (`file_changed`, `file_off`, `skills_changed`, `workflows_changed`). */
  keyOf(key: string): OpeningKey | undefined {
    return this.#keys.get(key);
  }

  /** Seeds section key meanings persisted in the conversation's record (survives restarts and forks even for sections later switched off). */
  seedOpeningKeys(keys: Readonly<Record<string, OpeningKey>>): void {
    for (const [key, value] of Object.entries(keys)) {
      this.#persistedKeys.add(key);
      if (!this.#keys.has(key)) this.#keys.set(key, value);
    }
  }

  /** Section key meanings not yet written to the conversation's record, or `undefined` when all are persisted. */
  unpersistedOpeningKeys(): Record<string, OpeningKey> | undefined {
    const missing: Record<string, OpeningKey> = {};
    let any = false;
    for (const [key, value] of this.#keys) {
      if (this.#persistedKeys.has(key)) continue;
      missing[key] = value;
      any = true;
    }
    return any ? missing : undefined;
  }

  /** Marks `keys` as persisted in the conversation's record. */
  markOpeningKeysPersisted(keys: readonly string[]): void {
    for (const key of keys) this.#persistedKeys.add(key);
  }

  /** Current notices part for wording updates of the opening. */
  openingNotices(): PromptPart | undefined {
    return this.#notices;
  }

  /** Refreshes desired opening sections from the files when due (Call 2+, or Call 1 if `checkFirst`), returning the current section key order. */
  async refreshOpening(): Promise<readonly string[]> {
    const current = this.#opening.current;
    if (current !== undefined && (this.#requests > 0 || this.#opening.checkFirst === true)) {
      const next = await current();
      this.#desired = new Map(next.sections.map((s) => [s.key, s.text]));
      this.#desiredOrder = next.sections.map((s) => s.key);
      for (const s of next.sections) if (s.of !== undefined) this.#keys.set(s.key, s.of);
      if (next.notices !== undefined) this.#notices = next.notices;
    }
    return this.#desiredOrder;
  }

  /** Stable object reference for the baseline opening message laid from Pi's `SystemEntry`, telling the runner too. */
  memoOpening(message: SystemMessage | undefined, mark?: (message: SystemMessage) => void): SystemMessage | undefined {
    if (message === undefined) {
      this.#o.laidOpening?.(undefined);
      return undefined;
    }
    const key = JSON.stringify([message.content, message.toolsAdded ?? null]);
    if (this.#laidOpening?.key !== key) {
      mark?.(message);
      this.#laidOpening = { key, message };
    }
    this.#o.laidOpening?.(this.#opening.first ? this.#laidOpening.message : undefined);
    return this.#laidOpening.message;
  }

  /** Stable object reference for a worded section update laid from a later Pi `SystemEntry`. */
  memoUpdate(entryId: number, message: SystemMessage, mark?: (message: SystemMessage) => void): SystemMessage {
    const key = JSON.stringify([message.content, message.toolsAdded ?? null, message.toolsRemoved ?? null]);
    const prev = this.#laidUpdates.get(entryId);
    if (prev?.key === key) return prev.message;
    mark?.(message);
    this.#laidUpdates.set(entryId, { key, message });
    return message;
  }

  /** The count its agent's requests are made at, as its runner has it now: what the seat gives Pi Durable with the model its conversation is configured to. None where its runner gave none. */
  estimate(): EstimateOptions | undefined {
    return this.#o.estimate?.();
  }

  /** Whether this agent's conversation compacts on Pi Durable (`4.86`). False on uncompacted runs (`Q9`). */
  get hasCompaction(): boolean {
    return this.#o.compaction !== undefined;
  }

  /** Pending net compaction metadata armed for the next `beforeCompact` hook (`4.51 (e)`). */
  get pendingNet(): NetCompactInfo | undefined {
    return this.#pendingNet;
  }

  setPendingNet(info: NetCompactInfo | undefined): void {
    this.#pendingNet = info;
  }

  /** Arms a blocking net compaction on Pi Durable for the next `GenerationTask.prepare` (`4.51 (e)`, mid-work). */
  armNet(plan: NetCompactPlan): Promise<boolean> {
    return this.#seat.armNet(this, plan);
  }

  /** Runs an idle net compaction on Pi Durable (`4.51 (e)`, at close). */
  compactNet(plan: NetCompactPlan): Promise<boolean> {
    return this.#seat.compactNet(this, plan);
  }

  /** The last Pi `CompactionEntry` head ID adopted into this loop. */
  get adoptedHead(): number | undefined {
    return this.#adoptedHead;
  }

  set adoptedHead(id: number | undefined) {
    this.#adoptedHead = id;
  }

  /** Pi Durable `CompactionSettings` for this conversation on `model`, applying `keepRecentShare` via `modelOverrides` (`Q6`, `Q9`). */
  compactionPolicy(model: Model<Api> = this.configuredModel): CompactionSettings {
    const compaction = this.#o.compaction;
    if (compaction === undefined) return { enabled: false };
    const { terms } = compaction;
    const reserveTokens = Math.max(0, Math.floor(terms.reserveTokens));
    const keepRecentTokens = Math.max(0, Math.floor(terms.keepRecentTokens));
    const backgroundTokens = Math.max(0, Math.floor(terms.backgroundTokens));
    const window = model.contextWindow > 0 ? model.contextWindow : undefined;
    const modelKey = `${model.provider}/${model.id}`;
    return {
      enabled: true,
      reserveTokens,
      keepRecentTokens,
      backgroundTokens,
      ...(window !== undefined ? { modelOverrides: { [modelKey]: { keepRecentTokens: keepRecentFor(window, terms) } } } : {}),
    };
  }

  /** Handles Pi Durable's `CompactionTask.beforeCompact`: always returns a decision (`decline` or `summary`), never `undefined`. */
  async beforeCompact(input: BeforeCompactInput): Promise<BeforeCompactDecision> {
    const compaction = this.#o.compaction;
    if (compaction === undefined) return { kind: "decline" };
    return await compaction.beforeCompact(input);
  }

  /** Adopts a newly placed `CompactionEntry` into the runner and its window (`Q3`, `Q11`), marking any active `rph.said` entries already included in `info.work` as seen. */
  adoptCompaction(info: { headId: number; fixed: Message[]; work: Message[]; data: JsonObject; saidEntries?: readonly { entryId: number; data: SaidData }[] }): void {
    this.#adoptedHead = info.headId;
    if (info.saidEntries !== undefined && info.saidEntries.length > 0) {
      const fresh: SaidData[] = [];
      for (const one of info.saidEntries) {
        const unseen = !this.#seenSaid.has(one.entryId) && !this.#seenSaidIds.has(one.data.id);
        this.#seenSaid.add(one.entryId);
        this.#seenSaidIds.add(one.data.id);
        if (unseen) fresh.push(one.data);
      }
      if (fresh.length > 0) this.onExternalSaid?.(fresh);
    }
    this.#o.compaction?.adopted(info);
  }

  /** Reports a background compaction dropped stale without being placed (`Q5`). */
  compactionUnplaced(info: { reason: "background"; of: "turns" | "run"; before: number }): void {
    this.#o.compaction?.unplaced(info);
  }

  /** Run, scope, agent, operation, connection and opening size carried by this work's runner, where given. */
  get stamp(): LoopOptions["stamp"] {
    return this.#o.stamp;
  }

  /** Highest sequential call number stored in Pi's conversation record for `agent` under `run`. */
  stampedCalls(run: string, agent: string): Promise<number> {
    return this.#seat.stampedCalls(this.conversation, run, agent);
  }

  get state(): AgentWork["state"] {
    const work = this;
    return {
      get messages() {
        return work.#messages;
      },
      set messages(messages: Message[]) {
        work.#messages = [...messages];
      },
      get model() {
        return work.#model;
      },
      get thinkingLevel() {
        return work.#thinkingLevel;
      },
      get isStreaming() {
        return work.#streaming;
      },
      get pendingToolCalls() {
        return work.#pending;
      },
    };
  }

  /** The tools it holds, as its agent holds them, in its definition's order. */
  get tools(): readonly LoopHeldTool[] {
    return this.#tools;
  }

  /** Whether this work's runner provides `restoreLoadedTools` to hydrate persisted `AgentDoc.modelTools` on resume. */
  get hasRestoreLoadedTools(): boolean {
    return this.#o.restoreLoadedTools !== undefined;
  }

  /** Hydrates previously loaded tools (`AgentDoc.modelTools`) into the runner when continuing an existing conversation. */
  restoreLoadedTools(names: readonly string[]): Promise<readonly LoopHeldTool[]> {
    return this.#o.restoreLoadedTools?.(names) ?? Promise.resolve([]);
  }

  /** The tools its conversation offers, as Pi resolves them, each as a request declares it: what its requests open with. */
  declared(): Promise<Tool[]> {
    return this.#seat.declared(this);
  }

  /**
   * A call of the round under way that pi durable ended itself without its tool finishing (the process
   * stopped while it ran, or the work was stopped): answered in the runner's words for a call cut off,
   * never run again, and ended so in the trace (`CUT_OFF`). Its result joins the work with the round's others.
   */
  cutOff(callId: string): Ended {
    const found = this.#answerOf(callId);
    const tool = found?.call.name ?? "";
    const text = this.#calls.unfinished(tool);
    const content: TextContent[] = text !== undefined && text !== "" ? [{ type: "text", text }] : [];
    const message: ToolResultMessage = { role: "toolResult", toolCallId: callId, toolName: tool, content, isError: true, timestamp: Date.now() };
    const ended = { message, terminate: false };
    this.#begin(callId, tool, found?.call.arguments ?? {});
    this.#round.set(callId, ended);
    this.#pending.delete(callId);
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: { content: [...content], details: { [CUT_OFF]: true } }, isError: true });
    return ended;
  }

  /** A call begins, once: the event the runner hears it begin by, before anything is asked about it. */
  #begin(callId: string, tool: string, args: unknown, restoredPlayer = false): void {
    if (this.#begun.has(callId)) return;
    this.#begun.set(callId, undefined);
    this.#pending.add(callId);
    if (restoredPlayer) return;
    this.#emit({ type: "tool_execution_start", toolCallId: callId, toolName: tool, args });
  }

  /**
   * Before a call (Pi's `beforeTool`): it begins, and the runner's steps before it decide whether it
   * runs, and with what arguments. A block's mark is the harness's own; the words for it are given after.
   */
  async before(callId: string, tool: string, args: JsonObject, pass: CallPass, signal: AbortSignal | undefined): Promise<Decided> {
    this.#begin(callId, tool, args);
    return decidedOf(await this.#calls.before(callId, tool, args, signal, pass));
  }

  /** How a question of a call the work's end cut off is taken down: `stopped` where the work was stopped, else `ended`. */
  takenDown(): "stopped" | "ended" {
    return this.#calls.takenDown();
  }

  /** Settles once a run of its work has begun in this process: what a call a restart left waits for, past its work's making, before its steps are asked. */
  begun(): Promise<void> {
    return this.#running.promise;
  }

  /** Whether a run of this work has begun in this process (`#run` resolved `#running`). */
  get started(): boolean {
    return this.#started;
  }

  /** A call's tool (Pi's `execute`), with its arguments as Pi hands them, once a run of its work has begun in this process (one a restart left to run again waits for it). */
  async execute(callId: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<ToolExecutionResult | ToolPark> {
    await this.#running.promise;
    let restoredPlayer = false;
    if (!this.#begun.has(callId) && tool === "say" && typeof args.to === "string" &&
        args.to.trim() === "@player" && args.wait === true && this.stamp) {
      const pi = this.piCall();
      if (pi?.api.conversationId === this.conversation) restoredPlayer = await playerStarted(pi, this.stamp, callId);
    }
    this.#begin(callId, tool, args, restoredPlayer);
    if (this.#begun.get(callId) === undefined) this.#begun.set(callId, Date.now());
    const ran = await this.#calls.execute(callId, tool, args, signal);
    // A carrier that started its found tool's call waits on it, holding nothing, and runs again once it has ended.
    if (ran.parked !== undefined) return { kind: "wait", on: [ran.parked as TaskId], policy: "allSettled" };
    // A call that parked on Pi Durable signals/tasks holds no invocation until woken.
    if (ran.park !== undefined) return ran.park;
    // How many pictures it gave, for what is said of them once they are fitted to the model.
    const pictures = ran.content.filter((part) => part.type === "image").length;
    if (pictures > 0) this.#pictures.set(callId, pictures);
    // A search's tools loaded for its agent are offered to its model from its next request, as Pi offers tools a tool loads; a handoff the call asked is Pi's own, a new context of the conversation from the round's end on.
    const loaded = ran.load?.map((one) => one.name) ?? [];
    return { output: ran.content, ...(ran.error === true ? { isError: true } : {}), ...(ran.data !== undefined ? { structuredOutput: ran.data } : {}), ...(ran.usage !== undefined ? { usage: ran.usage } : {}), ...(loaded.length > 0 || ran.handoff !== undefined ? { control: { ...(loaded.length > 0 ? { addTools: loaded } : {}), ...(ran.handoff !== undefined ? { handoff: ran.handoff } : {}) } } : {}) };
  }

  /**
   * After a call (Pi's `afterTool`), however it ended: `code`, the diagnostic Pi ended it with where
   * it ran no tool of its own or cut it off. One cut off is answered in the runner's words for that;
   * any other is put through the runner's steps after it. What the model reads replaces Pi's result
   * whole, with no diagnostic of Pi's; its result message joins the work with the round's others.
   */
  async after(callId: string, tool: string, args: JsonObject, result: ToolExecutionResult, code: string | undefined, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    if (code === "interrupted" || code === "restart_limit" || code === "aborted" || code === "abandoned") {
      // A tool a restart cut off may have done its work: a write of it breaks the row of the same call.
      if (code === "interrupted" || code === "restart_limit") await this.#calls.cut(callId, tool);
      const ended = this.cutOff(callId);
      return { output: ended.message.content, isError: true };
    }
    this.#begin(callId, tool, args);
    const given = this.#pictures.get(callId);
    this.#pictures.delete(callId);
    const answer = await this.#calls.after(callId, tool, args, endingOf(result, code, given), signal);
    const began = this.#begun.get(callId);
    const durationMs = began === undefined ? undefined : Date.now() - began;
    this.#pending.delete(callId);
    const made: AgentToolResult<unknown> = { content: [...answer.content], details: answer.details };
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: made, isError: answer.isError, ...(durationMs !== undefined ? { durationMs } : {}) });
    // The result message is made after its end is heard: the runner may change what the model reads of it there.
    const message: ToolResultMessage = {
      role: "toolResult",
      toolCallId: callId,
      toolName: tool,
      content: made.content,
      details: answer.details,
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      isError: answer.isError,
      ...(durationMs !== undefined ? { durationMs } : {}),
      timestamp: Date.now(),
    };
    this.#round.set(callId, { message, terminate: answer.terminate });
    const control = result.control !== undefined || answer.terminate ? { ...result.control, ...(answer.terminate ? { terminate: true as const } : {}) } : undefined;
    const storedDetails = withRecorded(answer.details, answer.recorded);
    return {
      output: message.content,
      isError: answer.isError,
      ...dataOf(result, answer.isError),
      ...(storedDetails !== undefined ? { details: storedDetails } : {}),
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
      ...(control !== undefined ? { control } : {}),
    };
  }

  /** Runs a tool found through `tool_use` as a call nested under the carrier's call `callId` (Pi's `executeTool`); settles once it ended. */
  found(callId: string, tool: LoopHeldTool, args: JsonObject): Promise<FoundCall> {
    return this.#seat.found(this, callId, tool, args);
  }

  load(tools: readonly LoopHeldTool[]): Promise<Tool[]> {
    return this.#seat.load(this, tools);
  }

  offer(names: readonly string[]): Promise<void> {
    return this.#seat.offer(this, names);
  }

  repeats(run: string, agent: string): RepeatsKept {
    return this.#seat.repeats(run, agent);
  }

  /** Before a found tool's call nested under the carrier's call `parent` (Pi's `beforeTool`): the runner's steps before it, under the carrier's call. */
  async beforeFound(parent: string, tool: string, args: JsonObject, pass: CallPass, signal: AbortSignal | undefined): Promise<Decided> {
    return decidedOf(await this.#calls.before(parent, tool, args, signal, pass));
  }

  /** A found tool's call nested under the carrier's call `parent` (Pi's `execute`): its tool, in the carrier's place. */
  async executeFound(parent: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<ToolExecutionResult | ToolPark> {
    await this.#running.promise;
    const ran = await this.#calls.execute(parent, tool, args, signal);
    if (ran.park !== undefined) return ran.park;
    return { output: ran.content, ...(ran.error === true ? { isError: true } : {}), ...(ran.data !== undefined ? { structuredOutput: ran.data } : {}), ...(ran.usage !== undefined ? { usage: ran.usage } : {}) };
  }

  /** After a found tool's call nested under the carrier's call `parent` (Pi's `afterTool`): the runner's steps after it, under the carrier's call, whose answer the carrier gives. */
  async afterFound(parent: string, tool: string, args: JsonObject, result: ToolExecutionResult, code: string | undefined, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    if (code === "interrupted" || code === "restart_limit") await this.#calls.cut(parent, tool);
    const answer = await this.#calls.after(parent, tool, args, endingOf(result, code), signal);
    // What the model reads of it is kept with its record too, where its carrier, run again after a restart, reads it.
    return { output: answer.content, isError: answer.isError, ...dataOf(result, answer.isError), details: { [FOUND_READ]: answer.content as unknown as JsonValue, [FOUND_FAILED]: answer.isError, ...(answer.details !== undefined ? { [FOUND_DETAILS]: answer.details } : {}) } };
  }

  /**
   * Before a call a script of the codemode call `codemode` made (Pi's `beforeTool` of a call nested
   * under it, by a key other than a found tool's, as Pi's record of its parent says): it begins, once, traced as the script's (`via: "codemode"`), and the
   * runner's steps before it decide whether it runs, under its own id, as for a call of the agent's own.
   */
  async beforeScript(callId: string, codemode: string, tool: string, args: JsonObject, pass: CallPass, signal: AbortSignal | undefined): Promise<Decided> {
    this.#calls.script(callId, codemode);
    if (!this.#scriptBegun.has(callId)) {
      this.#scriptBegun.add(callId);
      this.#emit({ type: "tool_execution_start", toolCallId: callId, toolName: tool, args });
    }
    return decidedOf(await this.#calls.before(callId, tool, args, signal, pass));
  }

  /** A call a script made (Pi's `execute` of the nested call): its tool, run by the runner as a call of the agent's own. */
  async executeScript(callId: string, codemode: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<ToolExecutionResult | ToolPark> {
    await this.#running.promise;
    this.#calls.script(callId, codemode);
    const ran = await this.#calls.execute(callId, tool, args, signal);
    if (ran.park !== undefined) return ran.park;
    return { output: ran.content, ...(ran.error === true ? { isError: true } : {}), ...(ran.data !== undefined ? { structuredOutput: ran.data } : {}), ...(ran.usage !== undefined ? { usage: ran.usage } : {}) };
  }

  /**
   * After a call a script made (Pi's `afterTool` of the nested call), however it ended: the runner's
   * steps after it, whose answer the script gets; it never joins the round, since the model reads no
   * answer of a script's calls. One a restart or a stop cut off is answered in the runner's words for
   * a call cut off, which the script gets as a failure.
   */
  async afterScript(callId: string, codemode: string, tool: string, args: JsonObject, result: ToolExecutionResult, code: string | undefined, signal: AbortSignal | undefined): Promise<ToolExecutionResult> {
    this.#calls.script(callId, codemode);
    let answer: { content: ToolContent[]; isError: boolean; details?: JsonValue };
    if (code === "interrupted" || code === "restart_limit" || code === "aborted" || code === "abandoned") {
      // A tool a restart cut off may have done its work: a write of it breaks the row of the same call.
      if (code === "interrupted" || code === "restart_limit") await this.#calls.cut(callId, tool);
      const text = this.#calls.unfinished(tool);
      answer = { content: text !== undefined && text !== "" ? [{ type: "text", text }] : [], isError: true, details: { [CUT_OFF]: true } };
    } else answer = await this.#calls.after(callId, tool, args, endingOf(result, code), signal);
    this.#scriptBegun.delete(callId);
    this.#emit({ type: "tool_execution_end", toolCallId: callId, toolName: tool, result: { content: [...answer.content], details: answer.details }, isError: answer.isError });
    this.#calls.script(callId, undefined);
    // A failure's words are what the script's call rejects with: Pi reads a tool that gives data by its diagnostics, never its text.
    const said = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { output: answer.content, isError: answer.isError, ...dataOf(result, answer.isError), ...(answer.details !== undefined ? { details: answer.details } : {}), ...(result.usage !== undefined ? { usage: result.usage } : {}), ...(answer.isError && said !== "" ? { diagnostics: [{ severity: "error" as const, code: SCRIPT_FAILED, message: said }] } : {}) };
  }

  /** The runner's words for a call with no result that Pi made one up for, or ended as cut off: what the seat lays them in. */
  words(): NoResultWords {
    return { unfinished: ({ tool }) => this.#calls.unfinished(tool) };
  }

  /** What its agent's window kept whole since this was last asked, taken out: what the seat keeps in its conversation's record. */
  keptWindow(): KeptHeld | undefined {
    return this.#o.kept?.();
  }

  /** The runner's words for the arguments a call sent that its tool was handed without (`left_out`); none says nothing. */
  leftOut(tool: string, names: readonly string[]): string | undefined {
    return this.#calls.leftOut(tool, names);
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event: AgentEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  /** One run of its conversation, Pi's, for a stretch of work: `messages` written first where given, else a run on the context as it is. */
  async run(messages?: Message[], submit?: HelperSubmit): Promise<void> {
    const checkpoint = this.#seat.activity?.begin("uncheckpointed");
    try {
      await this.#run(messages, submit, checkpoint);
    } finally {
      checkpoint?.();
    }
  }

  /** A message for it while it works: Pi's input, which steers the run under way at its next boundary (where none is under way, it waits for the next run), stored at once so that a crash before a request carries it does not lose it. */
  steer(message: Message): void {
    this.#given.push({ id: this.#seat.input(this, message, "steer"), message, kind: "steer", as: "steer" });
  }

  /** A message for it once it would end: Pi's input that waits for the next run (`startsRun: false`), or is taken back to go on with this one at its answer (`onYield`). */
  followUp(message: Message): void {
    this.#given.push({ id: this.#seat.input(this, message, "follow-up"), message, kind: "follow-up", as: "follow-up" });
  }

  abort(status?: "limit" | "failed" | "stopped"): void {
    this.#aborted = true;
    this.#call?.abort();
    this.#seat.abort(this.conversation, status);
  }

  /**
   * A rule's cut: the call in flight ends at once, and the run does not. Its answer, ended `aborted`
   * while the run was not, is a failed try of Pi's, marked a cut (`CUT`), and the decision after it
   * (`failed`) goes on under the rule's line.
   */
  cut(): void {
    this.#cutting = true;
    this.#call?.abort();
  }

  /**
   * Pi's decision after a failed try of its run (`onFailedAttempt`): the runner's, from what it knows
   * of the try and the tries before it in this row, as Pi's record of the run keeps them (`earlier`,
   * oldest first). A request whose hook failed (`fail`), or a run stopped, is made no more.
   */
  async failed(earlier: readonly AssistantMessage[], compactable: boolean, failureMessage?: string): Promise<RetryDecision> {
    if (this.#aborted) return { retry: false };
    let decision: RetryDecision = { retry: false };
    if (this.#failed === undefined) {
      try {
        decision = (await this.#o.failedAttempt?.(earlier, compactable)) ?? { retry: false };
      } catch (error) {
        this.#failed = { error };
        decision = { retry: false };
      }
    }
    if (!decision.retry) {
      const why =
        this.#failed !== undefined
          ? this.#failed.error instanceof Error
            ? this.#failed.error.message
            : String(this.#failed.error)
          : (failureMessage?.trim() || earlier[earlier.length - 1]?.errorMessage?.trim());
      if (why !== undefined && why !== "") {
        await this.#seat.signalRunStatus(this.conversation, "failed", "", undefined, why).catch(() => undefined);
      }
    }
    return decision;
  }

  /**
   * Something threw before a request (its hook: the run's point, the runner's request hook, the
   * seat's record of the work): the request is not made, pi durable ends the run as it ends one whose
   * call failed, and the run fails with this cause, whole, as it does off a seat.
   */
  fail(error: unknown): void {
    this.#failed = { error };
    this.#prepared = undefined;
  }

  /** One run of its conversation: what it starts with joined first (`join`), then a run on the context as it is; a run already under way (after a reopen) is waited for instead. Every try of every call of it is inside it. */
  async #run(given: Message[] | undefined, submit?: HelperSubmit, checkpoint?: () => void): Promise<void> {
    let messages = given;
    // A run taken up whose calls still work (one a restart left waiting on the owner's word) is told what it starts with at its next request, after those calls' answers, as a steer is.
    if (messages !== undefined && messages.length > 0 && (await this.#seat.callsUnderWay(this.conversation, this.#seat.own)).size > 0) {
      for (const message of messages) this.steer(message);
      messages = undefined;
    }
    this.#aborted = false;
    this.#terminated = false;
    this.#failed = undefined;
    this.#synced = false;
    this.#netArmed = false;
    this.#added = [];
    this.#started = true;
    this.#running.resolve();
    this.#emit({ type: "agent_start" });
    let thrown: { error: unknown } | undefined;
    try {
      if (this.sessionStart) await this.sessionStart();
      await this.#seat.run(this, messages, submit, checkpoint);
    } catch (error) {
      thrown = { error };
    } finally {
      this.#streaming = false;
      // A stopped round never reaches its end: the calls of it that ended keep their answers in the work, in the order of the calls, as each was answered.
      if (this.#aborted) this.#placeRound();
      this.#emit({ type: "agent_end", messages: this.#added });
    }
    // What threw before a request is the run's failure, over whatever pi durable made of the call it ended.
    const failed = this.#failed ?? thrown;
    this.#failed = undefined;
    if (failed !== undefined) throw failed.error;
  }

  /**
   * What a run of its conversation starts with joins its work, as Pi's context will hold it
   * (`Seat.run`, before the run is made): what was left before this work was made (an earlier build's
   * untaken messages, carried), then, where the run is a new one (`starts`), everything given that
   * Pi keeps queued for it, which Pi places at its start, then `messages`. A follow-up given before
   * the run starts waits for it to end, as one given at work does: it is taken out of Pi's queue
   * before the start places it, and queued again once the run is under way (`requeue`, with what
   * this gives as `held`). How many of Pi's queued inputs joined: the run's own messages are queued
   * after them, so Pi places them in this order.
   */
  async join(messages: readonly Message[], starts: boolean): Promise<{ joined: number; held: Given[] }> {
    this.#place(this.#left.splice(0));
    let joined = 0;
    const held: Given[] = [];
    if (starts) {
      const queued = this.#given.splice(0);
      for (const one of queued) {
        const admitted = await one.id;
        if (one.kind === "follow-up" && admitted !== undefined && (await this.#seat.withdraw(admitted.id)) === "aborted") held.push(one);
        else joined += this.#place([one.message]).length;
      }
    }
    this.#place([...messages]);
    return { joined, held };
  }

  /** What `join` held back, queued again once its run is under way: it waits for the run's answer, or the next run. */
  requeue(held: readonly Given[]): void {
    for (const one of held) {
      one.id = this.#seat.input(this, one.message, one.as, true);
      this.#given.push(one);
    }
  }

  /** The run's fixed context and the agent's work as the runner lays them now, without the opening and what follows them for one request alone: what the record must hold. */
  laidNow(): { fixed: readonly Message[]; work: readonly Message[]; after: readonly Message[] } {
    return this.#o.laid?.() ?? { fixed: [], work: this.#messages, after: [] };
  }

  /** Marks `rph.said` entry ids (and optional item `data.id`s) as already accounted for in `this.#messages`. */
  markSaidSeen(ids: Iterable<number>, dataIds?: Iterable<string>): void {
    for (const id of ids) this.#seenSaid.add(id);
    if (dataIds !== undefined) for (const id of dataIds) this.#seenSaidIds.add(id);
  }

  /** Adopts any newly placed active `rph.said` entries (e.g. urgent steers placed at `postTools` or `placeAfterGate`), applying the attachment door when `allowDoor` is true (at `gate`, before `Seat.sync`) and any attachment exceeds `results.doorTokens` (`4.51`). */
  async #adoptExternalSaid(allowDoor: boolean): Promise<void> {
    const { groups } = await this.#seat.newSaidEntries(this.conversation, this.#seenSaid, this.#seenSaidIds);
    if (groups.length === 0) return;
    const allFresh: SaidData[] = [];
    for (const { fresh, prefix } of groups) {
      for (const one of fresh) {
        this.#seenSaid.add(one.entryId as number);
        this.#seenSaidIds.add(one.data.id);
        allFresh.push(one.data);
      }
      const grouped = [...prefix, ...fresh];
      const entries = grouped.map((one) => inboxEntryOf(one.data));
      const hasAttached = entries.some((entry) => entry.attached.length > 0);
      const doored = allowDoor && hasAttached && this.#o.doorSaid !== undefined ? await this.#o.doorSaid(entries, this.inboxPart, grouped[0]!.timestamp) : undefined;
      const message: Message | undefined =
        doored !== undefined
          ? doored
          : (() => {
              const text = inboxText(this.inboxPart, entries);
              return text !== "" ? { role: "user", content: text, timestamp: grouped[0]!.timestamp } : undefined;
            })();
      if (message !== undefined) {
        if (prefix.length > 0 && this.#messages.at(-1)?.role === "user") {
          // Coalesce into the preceding user message laid from `prefix` so `this.#messages` matches `requestLaid`'s grouped `rph.said` message.
          this.#messages[this.#messages.length - 1] = message;
          if (this.#added.length > 0 && this.#added.at(-1)?.role === "user") this.#added[this.#added.length - 1] = message;
        } else {
          this.#place([message]);
        }
      }
    }
    if (allFresh.length > 0) this.onExternalSaid?.(allFresh);
  }

  /**
   * The gate before each request (the seat's `beforeTurn`, after its own checks): what Pi placed of
   * what was given joins the work, the runner's steps that change what the request carries run, and
   * what they put in place that the record does not hold is written there (`Seat.sync`). True where a
   * write was submitted: the gate waits for Pi to place it, and the next time it is asked it passes
   * with nothing more done, as Pi places that write then. What throws fails the request (`fail`).
   */
  async gate(): Promise<boolean> {
    if (this.#netArmed) {
      this.#netArmed = false;
      return false;
    }
    if (this.#synced) {
      this.#synced = false;
      if ((await this.#o.checkNet?.()) === true) {
        this.#netArmed = true;
        return true;
      }
      return false;
    }
    if (this.#failed !== undefined || this.#aborted) return false;
    try {
      await this.#seat.syncCarry(this);
      await this.#placeGiven();
      await this.#seat.adoptCompaction(this);
      await this.#adoptExternalSaid(true);
      await this.#o.gate?.();
      this.#synced = await this.#seat.sync(this);
      if (this.#synced) return true;
      if ((await this.#o.checkNet?.()) === true) {
        this.#netArmed = true;
        return true;
      }
      return false;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  /** What Pi placed of what was given to it joins its work, in the order Pi placed it; one Pi took back joins nothing, and one that could not be stored joins now (the gate writes it). */
  async #placeGiven(): Promise<void> {
    if (this.#given.length === 0) return;
    const placed: { entry: number; message: Message }[] = [];
    for (const one of [...this.#given]) {
      const admitted = await one.id;
      const record = admitted === undefined ? undefined : await this.#seat.submitted(admitted.id);
      if (record?.status === "queued") continue;
      this.#given.splice(this.#given.indexOf(one), 1);
      if (admitted === undefined) placed.push({ entry: Number.POSITIVE_INFINITY, message: one.message });
      else if (record?.entry !== undefined) placed.push({ entry: record.entry, message: one.message });
    }
    placed.sort((a, b) => a.entry - b.entry);
    this.#place(placed.map(({ message }) => message));
  }

  /** Its run ends at an answer with a steer still queued, which would start another: each such is queued again to wait for the next run, as a follow-up does. */
  async #defer(): Promise<void> {
    for (const one of this.#given) {
      const admitted = await one.id;
      if (admitted === undefined || admitted.passive) continue;
      if ((await this.#seat.withdraw(admitted.id)) === "aborted") one.id = this.#seat.input(this, one.message, one.as, true);
    }
  }

  /**
   * Its run is one a restart left, taken up (`Seat.run`), which starts no more: what Pi keeps
   * queued for the next run's start is given to it as steers instead, so that it goes in at its
   * next request, as a run's own start would have placed it, after what the run is given now.
   */
  async steerQueued(promoted = false): Promise<void> {
    for (const one of this.#given) {
      const admitted = await one.id;
      if (admitted === undefined || !admitted.passive) continue;
      if (promoted && one.kind === "queued") one.id = Promise.resolve({ id: admitted.id, passive: false });
      else if ((await this.#seat.withdraw(admitted.id)) === "aborted") one.id = this.#seat.input(this, one.message, one.as, false);
    }
  }

  configure(model: Model<Api>, thinkingLevel: ModelThinkingLevel | null): Promise<void> {
    this.configuredModel = model;
    const change = { model: { provider: model.provider, modelId: model.id }, thinkingLevel, compaction: this.compactionPolicy(model) };
    this.configured = this.configured.catch(() => undefined).then(() => this.#seat.configure(this, change));
    return this.configured;
  }

  /**
   * Before each request (pi durable's `beforeRequest`), after the gate: what Pi placed since joins
   * the work, the runner's request hook chooses the call's model and effort, and the request is Pi's
   * context as the seat lays it in the runner's opening and words (`Seat.laid`), then what follows it
   * for this request alone (a prefilled start).
   */
  async beforeRequest(restart?: { partial?: AssistantMessage }, on?: Pick<Prepared, "model" | "thinkingLevel">): Promise<Message[]> {
    // A request a restart cut, made again now: told first, before anything of the request is laid.
    if (restart !== undefined) this.#o.restarted?.(restart.partial);
    if (this.#failed !== undefined) throw this.#failed.error;
    await this.#placeGiven();
    await this.#seat.adoptCompaction(this);
    await this.#adoptExternalSaid(false);
    const update = await this.#o.prepareRequest?.({ context: { messages: this.#messages }, model: this.#model, thinkingLevel: this.#thinkingLevel });
    if (update?.model !== undefined) this.#model = update.model;
    if (update?.thinkingLevel !== undefined) this.#thinkingLevel = update.thinkingLevel;
    // The owner's choice is above the per-call settings, after the runner's normal hook.
    if (on) {
      this.#model = on.model;
      this.#thinkingLevel = on.thinkingLevel;
    }
    const laid = [...(await this.#seat.laid(this))];
    const now = this.laidNow();
    if (!this.openingFirst && this.#laidOpening !== undefined) {
      const at = laid.indexOf(this.#laidOpening.message);
      const target = Math.min(now.fixed.length, laid.length - 1);
      if (at > target) {
        laid.splice(at, 1);
        laid.splice(target, 0, this.#laidOpening.message);
      }
    }
    const context = [...laid, ...now.after];
    this.#requests += 1;
    this.#prepared = { context: normalizeContext({ messages: context }), model: this.#model, thinkingLevel: this.#thinkingLevel };
    return [...this.#prepared.context.messages];
  }

  /** The request pi durable makes (the seat's `Models`): the runner's own model call, with what its request hook chose, its events told as the answer comes. */
  spent(usage: PiUsage, aside: SpentAside): void {
    this.#seat.spent(this, usage, aside);
  }

  /** The Pi tool call being run here, on this work's seat. */
  piCall(): PiCall | undefined {
    return this.#seat.current();
  }

  callTelemetry(): TelemetrySpan | undefined {
    return this.#seat.telemetry !== undefined ? this.#seat.current()?.context.telemetry : undefined;
  }

  stream(options: Pick<SimpleStreamOptions, "signal" | "telemetry" | "deferred"> | undefined): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    const prepared = this.#prepared;
    if (prepared === undefined) {
      // A request whose hook failed is not made: it ends as a call that failed, with the cause whole, so pi durable ends the run, and the run fails with that cause (`#run`).
      if (this.#failed !== undefined) void this.#pump(Promise.reject(this.#failed.error), out, this.#thinkingLevel);
      else out.end();
      return out;
    }
    this.#prepared = undefined;
    const call = new AbortController();
    this.#call = call;
    this.#cutting = false;
    const outer = options?.signal;
    if (outer !== undefined) {
      if (outer.aborted) call.abort();
      else outer.addEventListener("abort", () => call.abort(), { once: true });
    }
    if (this.#aborted) call.abort();
    const o = this.#o;
    const reasoning = prepared.thinkingLevel === "off" ? undefined : prepared.thinkingLevel;
    const made: SimpleStreamOptions = {
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(o.sessionId !== undefined ? { sessionId: o.sessionId } : {}),
      ...(o.identity !== undefined ? { identity: o.identity } : {}),
      ...(options?.deferred === false ? { deferred: false } : {}),
      // pi-ai's span of the call goes under the span Pi made the request in.
      ...(options?.telemetry !== undefined ? { telemetry: options.telemetry } : {}),
      signal: call.signal,
    };
    void this.#pump(Promise.resolve(o.streamFn(prepared.model, prepared.context, made)), out, prepared.thinkingLevel);
    return out;
  }

  /** Deferred wait policy for Pi Durable's `poll` phase, read from the runner's current terms (`4.111`). */
  deferredPolicy(): { maxWaitMs?: number; pollIntervalMs?: number } | undefined {
    return this.#o.deferred?.policy?.();
  }

  /** Notifies the runner when a timed-out deferred wait falls back to an immediate request (`4.111 (c)`). */
  async deferredFallback(info: { waitedMs: number; reason: "wait" | "expired" }): Promise<void> {
    await this.#o.deferred?.onFallback?.(info);
  }

  /** Polls a deferred provider handle inside this work's lifecycle so terminal answers flow through the runner (`4.111`). */
  fetchDeferred(_model: Model<Api>, _handle: DeferredHandle, options: DeferredFetchOptions | undefined, poll: (options: DeferredFetchOptions | undefined) => AssistantMessageEventStream): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    void (async () => {
      try {
        const cleaned = options?.sessionId !== undefined ? (({ sessionId: _ignored, ...rest }) => rest)(options) : options;
        const response = poll(cleaned);
        const buffered: AssistantMessageEvent[] = [];
        for await (const event of response) buffered.push(event);
        const ended = await response.result();
        if (ended.stopReason === "deferred") {
          for (const event of buffered) out.push(event);
          out.end(ended);
          return;
        }
        const message: AssistantMessage = { ...ended, thinkingLevel: this.#thinkingLevel };
        await this.#o.deferred?.onResolved?.(message);
        this.#emit({ type: "message_start", message: { ...message } });
        this.#messages.push(message);
        this.#added.push(message);
        this.#emit({ type: "message_end", message });
        if (message.stopReason === "error" || message.stopReason === "aborted") {
          await this.#o.finishTurn?.({ message, toolResults: [], context: { messages: this.#messages }, newMessages: this.#added });
          this.#emit({ type: "turn_end", message, toolResults: [] });
        }
        for (const event of buffered) out.push(event.type === "done" ? { ...event, message } : event.type === "error" ? { ...event, error: message } : event);
        out.end(message);
      } catch (error) {
        const message: AssistantMessage = {
          role: "assistant",
          content: [],
          api: this.#model.api,
          provider: this.#model.provider,
          model: this.#model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
          timestamp: Date.now(),
        };
        await this.#o.deferred?.onResolved?.(message);
        this.#emit({ type: "message_start", message: { ...message } });
        this.#messages.push(message);
        this.#added.push(message);
        this.#emit({ type: "message_end", message });
        await this.#o.finishTurn?.({ message, toolResults: [], context: { messages: this.#messages }, newMessages: this.#added });
        this.#emit({ type: "turn_end", message, toolResults: [] });
        out.push({ type: "error", reason: "error", error: message } as AssistantMessageEvent);
        out.end(message);
      }
    })();
    return out;
  }

  async #pump(source: Promise<AssistantMessageEventStream>, out: AssistantMessageEventStream, thinkingLevel: ModelThinkingLevel): Promise<void> {
    this.#streaming = true;
    let started = false;
    let pendingStart: AssistantMessage | undefined;
    const ensureStarted = (partial: Message): void => {
      if (started) return;
      started = true;
      pendingStart = undefined;
      this.#emit({ type: "message_start", message: { ...partial } });
    };
    try {
      const response = await source;
      for await (const event of response) {
        if (event.type === "start") {
          pendingStart = event.partial;
        } else if (event.type !== "done" && event.type !== "error") {
          ensureStarted(pendingStart ?? event.partial);
          this.#emit({ type: "message_update", message: event.partial, assistantMessageEvent: event });
        }
        out.push(event);
      }
      const ended: AssistantMessage = Object.assign(await response.result(), { thinkingLevel });
      if (ended.stopReason === "deferred") {
        this.#streaming = false;
        await this.#o.deferred?.onDeferred?.(ended);
        out.end(ended);
        return;
      }
      // A call a rule's cut ended is marked so on its answer, which Pi keeps among the run's tries: the tries counted from that record pass over it.
      const message: AssistantMessage = this.#cutting && ended.stopReason === "aborted" ? { ...ended, diagnostics: [...(ended.diagnostics ?? []), { type: CUT, timestamp: ended.timestamp }] } : ended;
      ensureStarted(pendingStart ?? message);
      this.#streaming = false;
      this.#messages.push(message);
      this.#added.push(message);
      this.#emit({ type: "message_end", message });
      // An answer that failed or was stopped asks the runner's `finishTurn` as an answer does; what follows it is the decision after a failed try (`failed`).
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        await this.#o.finishTurn?.({ message, toolResults: [], context: { messages: this.#messages }, newMessages: this.#added });
        this.#emit({ type: "turn_end", message, toolResults: [] });
      }
      out.end(message);
    } catch (error) {
      this.#streaming = false;
      const message: AssistantMessage = {
        role: "assistant",
        content: [],
        api: this.#model.api,
        provider: this.#model.provider,
        model: this.#model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "error",
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now(),
      };
      this.#messages.push(message);
      this.#added.push(message);
      this.#emit({ type: "message_end", message });
      out.push({ type: "error", reason: "error", error: message } as AssistantMessageEvent);
      out.end(message);
    } finally {
      this.#call = undefined;
      this.#cutting = false;
    }
  }

  /** The assistant message of its work that made `callId`. */
  #answerOf(callId: string): { message: AssistantMessage; call: ToolCall } | undefined {
    for (let at = this.#messages.length - 1; at >= 0; at -= 1) {
      const message = this.#messages[at];
      if (message?.role !== "assistant") continue;
      const call = message.content.find((part): part is ToolCall => part.type === "toolCall" && part.id === callId);
      if (call !== undefined) return { message, call };
    }
    return undefined;
  }

  /** Whether the run under way was explicitly aborted (`abort`) or ended aborted by Pi Durable. */
  get aborted(): boolean {
    return this.#aborted;
  }

  /** Records that the run under way was ended by an external/cascaded abort in Pi Durable. */
  markAborted(): void {
    this.#aborted = true;
  }

  /** Whether the run under way was stopped or asked to terminate at a round's end (a question, a limit). */
  get ended(): boolean {
    return this.#aborted || this.#terminated;
  }

  /**
   * A round's tools are done (pi durable's `afterTools`): their results join its work in the order
   * of the calls, and the runner's `finishTurn` is asked. A call whose end this work never heard (Pi
   * ended it at an open, before this work was made: `results`, the round's result entries) is
   * answered as Pi's entry holds it, in the runner's words for a call cut off where Pi ended it so.
   * What was steered in meanwhile is admitted before the hook returns, so Pi places it at this
   * round's end; it joins the work at the gate. Whether the work ends here.
   */
  async afterTools(results: readonly EntryRecord[] = []): Promise<boolean> {
    const last = this.#messages.findLast((message) => message.role === "assistant");
    if (last?.role !== "assistant") return false;
    for (const part of last.content) {
      if (part.type !== "toolCall" || this.#round.has(part.id) || this.#messages.some((message) => message.role === "toolResult" && message.toolCallId === part.id)) continue;
      const entry = results.find((one) => one.model?.[0]?.role === "toolResult" && one.model[0].toolCallId === part.id);
      const read = entry !== undefined ? resultOf(entry) : undefined;
      if (read === undefined) continue;
      if (CUT_RESULTS.has(read)) {
        this.cutOff(part.id);
        continue;
      }
      this.#begin(part.id, part.name, part.arguments);
      this.#pending.delete(part.id);
      this.#emit({ type: "tool_execution_end", toolCallId: part.id, toolName: part.name, result: { content: [...read.content], details: read.details }, isError: read.isError });
      this.#round.set(part.id, { message: read, terminate: false });
    }
    const placed = this.#placeRound();
    const decision: AgentTurnDecision | undefined = (await this.#o.finishTurn?.({ message: last, toolResults: placed, context: { messages: this.#messages }, newMessages: this.#added })) ?? undefined;
    this.#emit({ type: "turn_end", message: last, toolResults: placed });
    await Promise.all(this.#given.map((one) => one.id));
    if (decision?.action === "end" || this.#aborted) {
      this.#terminated = true;
      return true;
    }
    return false;
  }

  /** The results of the round under way's calls that ended, into its work, in the order of the calls; the round is done with. */
  #placeRound(): ToolResultMessage[] {
    const last = this.#messages.findLast((message) => message.role === "assistant");
    const results: ToolResultMessage[] = [];
    if (last?.role === "assistant") {
      for (const part of last.content) {
        if (part.type !== "toolCall") continue;
        const ended = this.#round.get(part.id);
        if (ended === undefined) continue;
        results.push(ended.message);
        this.#messages.push(ended.message);
        this.#added.push(ended.message);
        this.#emit({ type: "message_start", message: ended.message });
        this.#emit({ type: "message_end", message: ended.message });
      }
    }
    this.#round.clear();
    this.#begun.clear();
    return results;
  }

  /**
   * An answer (pi durable's `onYield`), the end of a round of the work: the calls of an answer
   * cut at its length limit are never run, each answered as not run (the runner words it); then the
   * runner's `finishTurn`. The run goes on after such calls, with what was steered (Pi places a
   * steer queued at this answer and goes on with it: no continuation is given), else, where nothing
   * was steered and no call was cut, with what was followed up (taken back from Pi's queue, and
   * given as the continuation), or where the runner asked it to. A run that ends here queues what was
   * steered again for its next run (`#defer`). The content pi durable writes for its record; the
   * messages themselves are this work's own.
   */
  async onYield(answer: AssistantMessage): Promise<UserMessage["content"] | undefined> {
    const last = this.#messages.at(-1) ?? answer;
    const message = last.role === "assistant" ? last : answer;
    const cut = message.stopReason === "length" ? message.content.filter((part): part is ToolCall => part.type === "toolCall") : [];
    const results = cut.map((call) => this.#unrun(call));
    const decision: AgentTurnDecision | undefined = (await this.#o.finishTurn?.({ message, toolResults: results, context: { messages: this.#messages }, newMessages: this.#added })) ?? undefined;
    this.#emit({ type: "turn_end", message, toolResults: results });
    if (this.#aborted) return undefined;
    if (decision?.action === "end") {
      await this.#defer();
      return undefined;
    }
    const admitted = await Promise.all(this.#given.map(async (one) => ({ one, admitted: await one.id })));
    for (const { admitted: steered } of admitted) if (steered !== undefined && !steered.passive && (await this.#seat.submitted(steered.id))?.status === "queued") return undefined;
    const followed: Message[] = [];
    if (results.length === 0) {
      for (const { one, admitted: kept } of admitted) {
        if (kept === undefined || (await this.#seat.withdraw(kept.id)) !== "aborted") continue;
        this.#given.splice(this.#given.indexOf(one), 1);
        followed.push(one.message);
      }
    }
    this.#place([...followed]);
    if (followed.length === 0 && results.length === 0 && decision?.action !== "continue") return undefined;
    return followed.flatMap((one) => (one.role === "user" ? (typeof one.content === "string" ? [{ type: "text" as const, text: one.content }] : one.content) : []));
  }

  /** A call of an answer cut at its length limit: never run, and answered so, with the events of a tool call for it; the runner gives its words. */
  #unrun(call: ToolCall): ToolResultMessage {
    this.#emit({ type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: call.arguments });
    const result: AgentToolResult<any> = { content: [], details: {} };
    this.#emit({ type: "tool_execution_end", toolCallId: call.id, toolName: call.name, result, isError: true });
    const message: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name, content: result.content, details: result.details, isError: true, timestamp: Date.now() };
    this.#messages.push(message);
    this.#added.push(message);
    this.#emit({ type: "message_start", message });
    this.#emit({ type: "message_end", message });
    return message;
  }

  /** Places what was queued into its work, every message at once (`steeringMode` and `followUpMode` "all"). */
  #place(queue: Message[]): Message[] {
    const placed = queue.splice(0, queue.length);
    for (const message of placed) {
      this.#emit({ type: "message_start", message });
      this.#emit({ type: "message_end", message });
      this.#messages.push(message);
      this.#added.push(message);
    }
    return placed;
  }
}

/** What the steps before a call decided, as the seat's hook gives it to Pi: a block (its mark the harness's own), the keys it waits on, or the arguments it runs with. */
export type Decided = { block?: string; sleep?: string[]; arguments?: JsonObject } | undefined;

function decidedOf(decided: CallBefore): Decided {
  if (decided === undefined) return undefined;
  if ("block" in decided) return { block: BLOCKED };
  if ("sleep" in decided) return { sleep: decided.sleep };
  return { arguments: decided.args };
}

/** How a call ended before the steps after it, from Pi's result and the diagnostic code it ended the call with (none where its tool ran); a call Pi cut off is a failure here, its words the runner's. */
/**
 * How a call ended, from Pi's result and the code it ended the call with. Where Pi's `fit-images`
 * fitted its pictures (its diagnostic `FITTED`), how many the result holds now, and how many of
 * those it gave (`given`, where this process ran it) were left out.
 */
function endingOf(result: ToolExecutionResult, code: string | undefined, given?: number): CallEnding {
  if (code === undefined) {
    const output = result.output ?? [];
    const fitted = result.diagnostics?.some((diagnostic) => diagnostic.code === FITTED) === true ? output.filter((part) => part.type === "image").length : undefined;
    return { ran: output, isError: result.isError === true, ...(fitted !== undefined ? { pictures: { fitted, left: given === undefined ? 0 : Math.max(0, given - fitted) } } : {}) };
  }
  return { not: code === "tool_unavailable" ? "unavailable" : code === "invalid_arguments" ? "invalid" : code === "blocked" ? "blocked" : "failed" };
}

/**
 * The data a tool's answer gave (Pi's `structuredOutput`), passed on beside what the steps after the
 * call made of its words, which never touch it; none where those steps made a failure of an answer its
 * tool did not fail.
 */
function dataOf(result: ToolExecutionResult, isError: boolean): { structuredOutput?: JsonValue } {
  if (result.structuredOutput === undefined || (isError && result.isError !== true)) return {};
  return { structuredOutput: result.structuredOutput };
}

/** What a found tool's call keeps of what the model read of it, with its record (`NestedToolExecutionResult.details`): the read, and the tool's own details. */
export const FOUND_READ = "rph.read";
/** Whether a found tool's call failed as the steps after it answered it, kept beside its read: what its carrier gives the model. */
export const FOUND_FAILED = "rph.failed";
export const FOUND_DETAILS = "rph.details";
/** The code of the diagnostic a script's call that failed carries its answer's words under, which the script's call rejects with (`afterScript`). */
export const SCRIPT_FAILED = "rph.scriptFailed";

/** The code of the diagnostic Pi's `fit-images` says a result's pictures were fitted with: its words are Pi's, and the runner says it in its own (`pictures_fitted`). */
export const FITTED = "image";

/** The code of the diagnostic a call's answer carries where a rule's cut ended it (`SeatWork.cut`): the harness's own, read by nobody but the harness. */
export const CUT = "rph.ruleCut";

/** Whether an answer is one a rule's cut ended (`CUT`). */
export function wasCut(answer: { diagnostics?: readonly { type: string }[] }): boolean {
  return answer.diagnostics?.some((diagnostic) => diagnostic.type === CUT) === true;
}

/** Key inside a `pi.tool-result` entry's `details` carrying RPH session metadata (`file`, `notKept`, `reports`, `text`, `tool`, `args`, `via`). */
export const RECORDED_DETAILS = "rph.recorded";

function withRecorded(details: JsonValue | undefined, recorded: CallRecorded | undefined): JsonValue | undefined {
  if (recorded === undefined) return details;
  if (typeof details === "object" && details !== null && !Array.isArray(details)) return { ...details, [RECORDED_DETAILS]: recorded as unknown as JsonValue };
  return { ...(details !== undefined ? { value: details } : {}), [RECORDED_DETAILS]: recorded as unknown as JsonValue };
}

/** Extracts `CallRecorded` from a `pi.tool-result` message's `details`, if present. */
export function recordedFromDetails(details: unknown): CallRecorded | undefined {
  if (typeof details !== "object" || details === null || Array.isArray(details) || !(RECORDED_DETAILS in details)) return undefined;
  const raw = (details as Record<string, unknown>)[RECORDED_DETAILS];
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as CallRecorded) : undefined;
}

/** The mark a call the runner's steps before it blocked is blocked with: the harness's own, never read by a model (its words are given after it). */
const BLOCKED = "rph.blocked";

