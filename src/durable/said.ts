// Words said between sessions as Pi Durable `input` submissions (`rph.said`, task 4.89 commits 6–8).
// Each `say`, `tell`, `tellWindow`, `agent_message` to a kept member, or late answer is admitted as
// a Pi `input` submission carrying `entry: { kind: "rph.said", data }`, `onAbort: "keep"`, and
// `startsRun: false` where the words do not wake. The request hook (`context.ts`) groups consecutive
// boundary-placed `rph.said` entries into one `inbox.md` message. `turnLeft` withdraws queued words
// of the left turn into `LEFT_SAID` (`rph.said` session document); `turnShown` re-submits them
// passively (`startsRun: false`).
import {
  defineDocFamily,
  defineSignal,
  defineTask,
  SubmissionSettled,
  type Conversation,
  type ConversationId,
  type Tx,
  type EntryRecord,
  type InputSubmissionDraft,
  type JsonObject,
  type SettledSubmissionRecord,
  type SubmissionNotify,
  type TaskId,
} from "@earendil-works/pi-durable";
import { arr, bool, lit, num, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { AgentRef, Receipt } from "../contract";
import type { CauseIds, DirectAnswer, Heard, InboxItem, ReverseMatch, SaidStatus, SayAnswer, SessionKey, Speaker } from "../standing/api";
import type { InboxEntry } from "../standing/inbox";

/** Entry kind for words said to a session, lead, helper, or kept member (`rph.said`). */
export const SAID = "rph.said";

/** What an `rph.said` entry's `data` holds: the speaker, text, attachments, turn, flags, and timestamp. */
export interface SaidData {
  id: string;
  to: SessionKey;
  from: Speaker;
  text: string;
  attached: { name: string; text: string }[];
  turn: string;
  wake: boolean;
  urgent: boolean;
  /** Whether someone was waiting on these words when they were said. */
  waits?: boolean;
  /** Whether these words are a late answer to words the recipient waited on earlier. */
  waitedBefore?: boolean;
  window?: string;
  /** True when the waking line came from a shared window created with `weighty: true`. */
  weighty?: true;
  purpose?: string;
  leave?: string[];
  cause?: CauseIds;
  /** The scope session where the words were said (used when a stretch begins for them). */
  session?: string;
  /** Whether these words are an answer coming back (triggers no early wait interruption). */
  answer?: boolean;
  at: number;
}

/** One queued `rph.said` submission withdrawn by `turnLeft`, kept until `turnShown` re-submits it passively. */
export interface LeftSaidItem {
  requestId: string;
  data: SaidData;
}

/** Queued words of a left turn, keyed by `${conversationId}:${turn}` (`rph.said` session document). */
export const LEFT_SAID = defineDocFamily<JsonObject, null>({
  kind: "rph.said",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ items: [] }),
  checkpointWhen: (value) => !Array.isArray(value["items"]) || value["items"].length === 0,
});

/** Reads `LeftSaidItem[]` from a `LEFT_SAID` document snapshot. */
export function leftSaidItemsOf(doc: Readonly<JsonObject> | undefined): LeftSaidItem[] {
  if (doc === undefined || !Array.isArray(doc["items"])) return [];
  return doc["items"] as unknown as LeftSaidItem[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Plain JSON copy for Pi Durable document and entry data. */
export function plainJson<T>(value: T): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

/** Extracts `SaidData` from an entry or inbox item's entry descriptor where its kind is `rph.said`. */
export function saidDataOf(entry: Pick<EntryRecord, "kind" | "data"> | { kind?: string; data?: unknown } | undefined): SaidData | undefined {
  if (entry?.kind !== SAID || !isObject(entry.data)) return undefined;
  const d = entry.data;
  if (typeof d["id"] !== "string" || typeof d["to"] !== "string" || !isObject(d["from"]) || typeof d["text"] !== "string" || typeof d["turn"] !== "string" || typeof d["wake"] !== "boolean" || typeof d["urgent"] !== "boolean" || typeof d["at"] !== "number") return undefined;
  const attached = Array.isArray(d["attached"])
    ? d["attached"].flatMap((one) => (isObject(one) && typeof one["name"] === "string" && typeof one["text"] === "string" ? [{ name: one["name"], text: one["text"] }] : []))
    : [];
  return {
    id: d["id"],
    to: d["to"],
    from: d["from"] as unknown as Speaker,
    text: d["text"],
    attached,
    turn: d["turn"],
    wake: d["wake"],
    urgent: d["urgent"],
    ...(d["waits"] === true ? { waits: true } : {}),
    ...(d["waitedBefore"] === true ? { waitedBefore: true } : {}),
    ...(typeof d["window"] === "string" ? { window: d["window"] } : {}),
    ...(d["weighty"] === true ? { weighty: true as const } : {}),
    ...(typeof d["purpose"] === "string" ? { purpose: d["purpose"] } : {}),
    ...(Array.isArray(d["leave"]) ? { leave: d["leave"].filter((one): one is string => typeof one === "string") } : {}),
    ...(isObject(d["cause"]) && typeof d["cause"]["run"] === "string" ? { cause: d["cause"] as unknown as CauseIds } : {}),
    ...(typeof d["session"] === "string" ? { session: d["session"] } : {}),
    ...(d["answer"] === true ? { answer: true } : {}),
    at: d["at"],
  };
}

/** Converts `SaidData` into an `InboxEntry` for `.prompts/inbox.md` layout. */
export function inboxEntryOf(data: SaidData, waits?: boolean): InboxEntry {
  return {
    from: data.from,
    text: data.text,
    attached: data.attached,
    wake: data.wake,
    urgent: data.urgent,
    waits: waits ?? data.waits === true,
    ...(data.waitedBefore === true ? { waitedBefore: true } : {}),
    ...(data.window !== undefined ? { window: data.window } : {}),
    at: data.at,
  };
}

/** Converts `SaidData` into an `InboxItem` for standing record APIs. */
export function inboxItemOf(data: SaidData): InboxItem {
  return {
    id: data.id,
    to: data.to,
    from: data.from,
    text: data.text,
    attached: data.attached.map((one) => ({ ...one })),
    turn: data.turn,
    wake: data.wake,
    urgent: data.urgent,
    ...(data.waits === true ? { waits: true } : {}),
    ...(data.window !== undefined ? { window: data.window } : {}),
    ...(data.weighty === true ? { weighty: true as const } : {}),
    ...(data.purpose !== undefined ? { purpose: data.purpose } : {}),
    ...(data.leave !== undefined ? { leave: [...data.leave] } : {}),
    ...(data.cause !== undefined ? { cause: { ...data.cause } } : {}),
    ...(data.answer === true ? { answer: true as const } : {}),
    at: data.at,
  };
}

/** Converts `SaidData` into a `Heard` item for `listen` and lead `waiting()`. */
export function heardOfSaid(data: SaidData): Heard {
  return {
    item: data.id,
    from: data.from,
    text: data.text,
    ...(data.attached.length > 0 ? { attached: data.attached.map((one) => ({ ...one })) } : {}),
    turn: data.turn,
    ...(data.window !== undefined ? { window: data.window } : {}),
    urgent: data.urgent,
    at: data.at,
  };
}

/** Builds a Pi Durable `input` submission draft for `SaidData`. */
export function saidDraft(
  data: SaidData,
  options: {
    requestId?: string;
    notify?: SubmissionNotify;
    /** Force passive (`startsRun: false`, queued without starting a run). Defaults to `!data.wake`. */
    passive?: boolean;
    whenBusy?: "steer" | "followUp" | "reject";
    whenIdle?: "reject";
  } = {},
): InputSubmissionDraft {
  const passive = options.passive ?? !data.wake;
  const entry = { kind: SAID, data: plainJson(data) };
  if (passive) {
    return {
      type: "input",
      content: data.text,
      startsRun: false,
      onAbort: "keep",
      entry,
      ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
      ...(options.notify !== undefined ? { notify: options.notify } : {}),
    };
  }
  return {
    type: "input",
    content: data.text,
    whenBusy: options.whenBusy ?? (data.urgent ? "steer" : "followUp"),
    ...(options.whenIdle !== undefined ? { whenIdle: options.whenIdle } : {}),
    onAbort: "keep",
    entry,
    ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
    ...(options.notify !== undefined ? { notify: options.notify } : {}),
  };
}

// ---------------------------------------------------------------- parked say / ask_author signals and reporter (Commit 7)

const ONE_ANSWER_SCHEMA = obj({
  by: str(),
  stretch: str(),
  status: str(),
  words: str(),
  why: opt(str()),
  back: opt(bool()),
});

/** Signal delivered to a parked `say` / `ask_author` tool task (`key: "said"`) when its target(s) settle or interrupt early (`asked`). */
export const SAID_SIGNAL = defineSignal({
  name: "rph.said",
  version: 1,
  schema: union([
    obj({ kind: lit("answered"), by: str(), stretch: str(), status: str(), words: str(), why: opt(str()), back: opt(bool()) }),
    obj({ kind: lit("window"), window: str(), answers: arr(ONE_ANSWER_SCHEMA) }),
    obj({ kind: lit("asked"), by: str(), words: str(), window: opt(str()) }),
    obj({ kind: lit("off"), why: union([lit("left"), lit("stopped"), lit("no-session")]) }),
  ]),
});

/** Signal delivered to `SAID_REPORTER` by `Standing` before aborting a pre-first-request retry or non-done stretch end. */
export const SAID_UPDATE = defineSignal({
  name: "rph.said-update",
  version: 1,
  schema: union([
    obj({ action: lit("retry"), nextKey: str(), nextConversation: opt(num()) }),
    obj({ action: lit("status"), status: union([lit("failed"), lit("limit"), lit("stopped")]), words: str(), stretch: opt(str()), why: opt(str()), back: opt(bool()) }),
  ]),
});

/** Durable checkpoint held on a parked `say` / `ask_author` `pi.tool` task while sleeping on `SAID_SIGNAL`. */
export interface ParkedSayCheckpoint {
  rphSay: 1;
  authenticated?: true;
  receipt?: Receipt;
  tool: "say" | "ask_author" | "delegate" | "agent_message";
  callId: string;
  caller: AgentRef;
  callerKey: SessionKey;
  /** Display address (`@key` or window name) passed to `#sayAnswer`. */
  to: string;
  window?: string;
  /** Assigned line id (`l1`, `l2`, …) when spoken into a shared window. */
  line?: string;
  /** Session keys waited on (used for early `asked` interruption matching). */
  waitingOn: SessionKey[];
  /** True when the wait has no new submission (target already received the words via early `asked`). */
  direct?: true;
  /** Background `SAID_REPORTER` task id, if one was created. */
  reporterTaskId?: number;
  reports: string[];
  /** Extra notices (`hear_nobody`, `said_not_laid`) appended to the tool's text when it wakes. */
  notices?: string[];
  nobody?: { who: SessionKey; near?: string[] }[];
}

export function isParkedSayCheckpoint(value: unknown): value is ParkedSayCheckpoint {
  return isObject(value) && value["rphSay"] === 1 && typeof value["callerKey"] === "string" && typeof value["to"] === "string" && Array.isArray(value["waitingOn"]);
}

/** Signal raised on parked `listen` tool tasks (`rph.heard`) whenever new words arrive, a window line lands, a session finishes a stretch, or a waited-on agent asks a question (`asked`). */
export const HEARD_SIGNAL = defineSignal({
  name: "rph.heard",
  version: 1,
  schema: obj({
    asked: opt(obj({ by: str(), words: str(), window: opt(str()) })),
  }),
});

/** Durable checkpoint held on a parked `listen` `pi.tool` task while sleeping on `HEARD_SIGNAL`. */
export interface ParkedListenCheckpoint {
  rphListen: 1;
  authenticated?: true;
  callId: string;
  caller: AgentRef;
  callerKey: SessionKey;
  from: SessionKey[];
  until: SessionKey[];
  /** Helper handles or piece names to wait for (`listen` with `until`). */
  untilHelpers?: string[];
  windows: string[];
  unfound: string[];
  /** Monotonic sleep sequence so each re-park uses a fresh `rph.heard` signal key (`heard:<seq>`). */
  seq: number;
}

export function isParkedListenCheckpoint(value: unknown): value is ParkedListenCheckpoint {
  const strings = (a: unknown) => Array.isArray(a) && a.every(v => typeof v === "string");
  return isObject(value) && value["rphListen"] === 1 && typeof value["callerKey"] === "string" &&
    typeof value["callId"] === "string" && isObject(value["caller"]) && typeof value["caller"]["id"] === "string" &&
    typeof value["seq"] === "number" && Number.isSafeInteger(value["seq"]) && value["seq"] >= 0 &&
    strings(value["from"]) && strings(value["until"]) && strings(value["windows"]) && strings(value["unfound"]) &&
    (value["untilHelpers"] === undefined || strings(value["untilHelpers"]));
}

export type ParkedSpeech = ParkedSayCheckpoint | ParkedListenCheckpoint;
export type ReverseGuard = (tx: Tx, wait: {
  task: TaskId;
  conversation: ConversationId;
  checkpoint: ParkedSpeech;
  selected: SessionKey;
}, source: ReverseMatch | DirectAnswer) => Promise<(() => boolean) | undefined>;

/** Pi keeps a signal sent before sleep. Arm the next key before polling so a change between poll and park is not lost. */
export function heardSequence(task: { state: { status: string; checkpoint?: unknown }; memos?: Readonly<Record<string, unknown>> }, onlyOpenBusy = false): number | undefined {
  const state = task.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
  const cp = isParkedListenCheckpoint(state?.checkpoint) ? state.checkpoint : undefined;
  if (task.state.status === "sleeping" && state?.phase === "parked" && cp !== undefined) {
    if (onlyOpenBusy && (cp.until.length > 0 || (cp.untilHelpers?.length ?? 0) > 0)) return undefined;
    return cp.seq;
  }
  if (task.state.status === "running" && state?.phase === "execute" && task.memos?.["rph.listening"] !== undefined) {
    if (onlyOpenBusy && task.memos["rph.listening"] !== "open") return undefined;
    return cp === undefined ? 0 : cp.seq + 1;
  }
  return undefined;
}

/** Extracts plain assistant text from a `pi.assistant` entry's model message. */
export function assistantTextOf(entry: EntryRecord | undefined): string {
  const message = entry?.model?.[0];
  if (message === undefined || message.role !== "assistant") return "";
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
}

/** Maps a Pi Durable `unanswered` submission reason to RPH's `SaidStatus` (`cut` is never emitted to a waiting speaker). */
export function mapUnansweredReason(reason: string): SaidStatus {
  if (reason === "reset") return "reset";
  if (reason === "nothing_to_answer") return "nothing_to_answer";
  if (reason === "aborted") return "stopped";
  if (reason === "turn_limit") return "limit";
  return "failed";
}

export interface SaidReporterTarget {
  key: SessionKey;
  conversation: ConversationId;
  signalKey: string;
  itemId: string;
}

export interface SaidReporterInput {
  /** A protected late answer requires its original writer on recovery too. */
  authenticated?: true;
  callerTaskId: TaskId;
  callerConversation: ConversationId;
  callerKey: SessionKey;
  turn: string;
  session: string;
  window?: string;
  targets: SaidReporterTarget[];
}

export interface SaidReporterAnswer {
  by: SessionKey;
  stretch: string;
  status: SaidStatus;
  words: string;
  why?: string;
  back?: true;
}

export interface SaidReporterState {
  phase: "wait";
  keys: string[];
  conversations?: ConversationId[];
  answers: Record<string, SaidReporterAnswer>;
  lateDelivered: Record<string, boolean>;
}

/** Definition name of a session key (`character:wren` -> `character`, `gm` -> `gm`). */
function definitionOfKey(key: SessionKey): string {
  const colon = key.indexOf(":");
  return colon < 0 ? key : key.slice(0, colon);
}

/**
 * Conversation-owned background reporter task (`rph.said`): wakes on `SubmissionSettled` (and
 * `SAID_UPDATE` for pre-first-request retries or RPH limit/failure statuses), collects every
 * target's answer into durable checkpoints, and delivers `SAID_SIGNAL` back to the parked caller.
 * If the caller already closed, aborted, or woke early, delivers each non-empty answer back to
 * `callerConversation` as a passive `rph.said` input with `waitedBefore: true`.
 */
export const saidReporter = (
  late?: (tx: Tx, input: SaidReporterInput, target: SaidReporterTarget) => Promise<(() => boolean) | undefined>,
) => defineTask<SaidReporterInput, SaidReporterState, null>({
  name: "rph.said",
  version: 1,
  initial: (input) => ({
    phase: "wait",
    keys: input.targets.map((target) => target.signalKey),
    conversations: input.targets.map((target) => target.conversation),
    answers: {},
    lateDelivered: {},
  }),
  phases: {
    wait: async (task, runtime, phaseContext) => {
      const input = task.input;
      const prev = task.state.checkpoint ?? {
        phase: "wait" as const,
        keys: input.targets.map((target) => target.signalKey),
        conversations: input.targets.map((target) => target.conversation),
        answers: {},
        lateDelivered: {},
      };
      const keys = [...prev.keys];
      const conversations: ConversationId[] = input.targets.map((target, idx) => prev.conversations?.[idx] ?? target.conversation);
      const answers: Record<string, SaidReporterAnswer> = { ...prev.answers };
      const lateDelivered: Record<string, boolean> = { ...prev.lateDelivered };

      for (let i = 0; i < input.targets.length; i += 1) {
        if (answers[String(i)] !== undefined) continue;
        const target = input.targets[i]!;
        // Follow any pre-first-request retry chain (`SAID_UPDATE` `retry`).
        for (let hops = 0; hops < 8; hops += 1) {
          const upd = await runtime.readSignal(SAID_UPDATE, keys[i]!, phaseContext);
          if (upd?.kind === "value" && upd.value.action === "retry") {
            keys[i] = upd.value.nextKey;
            if (upd.value.nextConversation !== undefined) conversations[i] = upd.value.nextConversation as ConversationId;
            continue;
          }
          break;
        }
        const earlyUpd = await runtime.readSignal(SAID_UPDATE, keys[i]!, phaseContext);
        if (earlyUpd?.kind === "value" && earlyUpd.value.action === "status") {
          answers[String(i)] = {
            by: target.key,
            stretch: earlyUpd.value.stretch ?? "",
            status: earlyUpd.value.status,
            words: earlyUpd.value.words,
            ...(earlyUpd.value.why !== undefined && earlyUpd.value.why !== "" ? { why: earlyUpd.value.why } : {}),
            ...(earlyUpd.value.back === true ? { back: true as const } : {}),
          };
          continue;
        }
        const sig = await runtime.readSignal(SubmissionSettled, keys[i]!, phaseContext);
        if (sig?.kind !== "value") continue;
        // Re-check `SAID_UPDATE` after `SubmissionSettled` arrived (in case a retry/status update committed right before abort).
        const startKey = keys[i]!;
        let handled = false;
        for (let hops = 0; hops < 8; hops += 1) {
          const upd = await runtime.readSignal(SAID_UPDATE, keys[i]!, phaseContext);
          if (upd?.kind === "value" && upd.value.action === "retry") {
            keys[i] = upd.value.nextKey;
            if (upd.value.nextConversation !== undefined) conversations[i] = upd.value.nextConversation as ConversationId;
            continue;
          }
          if (upd?.kind === "value" && upd.value.action === "status") {
            answers[String(i)] = {
              by: target.key,
              stretch: upd.value.stretch ?? "",
              status: upd.value.status,
              words: upd.value.words,
              ...(upd.value.why !== undefined && upd.value.why !== "" ? { why: upd.value.why } : {}),
              ...(upd.value.back === true ? { back: true as const } : {}),
            };
            handled = true;
          }
          break;
        }
        if (handled) continue;
        if (keys[i] !== startKey) {
          // Followed a retry hop; check whether the retried submission already settled too.
          const retrySig = await runtime.readSignal(SubmissionSettled, keys[i]!, phaseContext);
          if (retrySig?.kind !== "value") continue;
          const retryUpd = await runtime.readSignal(SAID_UPDATE, keys[i]!, phaseContext);
          if (retryUpd?.kind === "value" && retryUpd.value.action === "status") {
            answers[String(i)] = {
              by: target.key,
              stretch: retryUpd.value.stretch ?? "",
              status: retryUpd.value.status,
              words: retryUpd.value.words,
              ...(retryUpd.value.why !== undefined && retryUpd.value.why !== "" ? { why: retryUpd.value.why } : {}),
              ...(retryUpd.value.back === true ? { back: true as const } : {}),
            };
            continue;
          }
          answers[String(i)] = await settledAnswerOf(runtime, target, conversations[i]!, retrySig.value, phaseContext);
          continue;
        }
        answers[String(i)] = await settledAnswerOf(runtime, target, conversations[i]!, sig.value, phaseContext);
      }

      const callerTask = await runtime.getTask(input.callerTaskId, phaseContext);
      const callerClosed = callerTask === undefined || callerTask.state.status === "terminal" || callerTask.abortRequested;

      const deliverLate = async (indices: readonly number[]): Promise<void> => {
        const callerHandle = await runtime.conversation(input.callerConversation, phaseContext);
        if (callerHandle === undefined) return;
        for (const i of indices) {
          const idx = String(i);
          if (lateDelivered[idx] === true) continue;
          const one = answers[idx];
          if (one === undefined || one.words.trim() === "") {
            lateDelivered[idx] = true;
            continue;
          }
          const lateData: SaidData = {
            id: `late:${task.id}:${i}`,
            to: input.callerKey,
            from: { key: one.by, agent: { id: `@${one.by}`, definition: definitionOfKey(one.by), key: one.by } },
            text: one.words,
            attached: [],
            turn: input.turn,
            wake: false,
            urgent: false,
            waitedBefore: true,
            ...(input.window !== undefined ? { window: input.window } : {}),
            session: input.session,
            answer: true,
            at: runtime.now(),
          };
          const draft = saidDraft(lateData, { passive: true, requestId: `late:${task.id}:${i}` });
          await runtime.commit(async (tx) => {
            const current = input.authenticated ? await late?.(tx, input, input.targets[i]!) : undefined;
            if ((input.authenticated || late) && !current?.()) return;
            await callerHandle.admit(tx, draft);
            if (current && !current()) throw new Error("speech_revoked");
          }, phaseContext);
          lateDelivered[idx] = true;
        }
      };

      const pending = input.targets.map((_, i) => i).filter((i) => answers[String(i)] === undefined);
      if (pending.length > 0) {
        if (callerClosed) {
          const ready = input.targets.map((_, i) => i).filter((i) => answers[String(i)] !== undefined && lateDelivered[String(i)] !== true);
          if (ready.length > 0) await deliverLate(ready);
        }
        const signals = pending.flatMap((i) => [SubmissionSettled.key(keys[i]!), SAID_UPDATE.key(keys[i]!)]);
        await runtime.commit(
          () => ({
            status: "sleeping",
            signals,
            checkpoint: { phase: "wait", keys, conversations, answers, lateDelivered },
          }),
          phaseContext,
        );
        return;
      }

      // All targets settled.
      const ordered = input.targets.map((_, i) => answers[String(i)]!);
      const payload: Extract<SayAnswer, { kind: "answered" | "window" }> =
        input.window !== undefined
          ? { kind: "window", window: input.window, answers: ordered }
          : { kind: "answered", ...ordered[0]! };

      if (!callerClosed) {
        let delivered = false;
        await runtime.commit(async (tx) => {
          const result = await tx.signal(input.callerTaskId, SAID_SIGNAL, "said", payload);
          if (result === "delivered") {
            delivered = true;
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }
          return undefined;
        }, phaseContext);
        if (delivered) return;
      }

      // Caller closed, aborted, or woke early (`asked`): deliver any non-empty answers back passively with `waitedBefore: true`.
      await deliverLate(input.targets.map((_, i) => i));
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), phaseContext);
    },
  },
  abort: async (_task, runtime, abortContext) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), abortContext);
  },
});

export const SAID_REPORTER = saidReporter();

async function settledAnswerOf(
  runtime: Parameters<Parameters<typeof defineTask<SaidReporterInput, SaidReporterState, null>>[0]["phases"]["wait"]>[1],
  target: SaidReporterTarget,
  conversation: ConversationId,
  settled: SettledSubmissionRecord,
  phaseContext: Parameters<Parameters<typeof defineTask<SaidReporterInput, SaidReporterState, null>>[0]["phases"]["wait"]>[2],
): Promise<SaidReporterAnswer> {
  if (settled.status === "done" && settled.type === "input") {
    let words = "";
    try {
      const answerConv = settled.conversationId ?? conversation;
      const view = await runtime.context(answerConv, phaseContext, { at: settled.answer });
      const entry = view.entries.findLast((one) => one.id === settled.answer);
      const msg = entry?.model?.[0];
      words = assistantTextOf(entry);
      if (msg?.role === "assistant" && msg.stopReason === "error") {
        const why = (msg.errorMessage ?? "").trim();
        return { by: target.key, stretch: "", status: "failed", words, ...(why !== "" ? { why } : {}) };
      }
      if (msg?.role === "assistant" && msg.stopReason === "aborted") {
        return { by: target.key, stretch: "", status: "stopped", words };
      }
    } catch {
      words = "";
    }
    return { by: target.key, stretch: "", status: "done", words };
  }
  const reason = settled.status === "unanswered" ? settled.reason : "failed";
  return { by: target.key, stretch: "", status: mapUnansweredReason(reason), words: "" };
}

/** One placement for a verified work request. A request id alone is not
 * enough to adopt another reporter's submission. */
export async function admitWorkInput(
  tx: Tx,
  conversation: Pick<Conversation, "admit" | "id">,
  data: SaidData, notify: SubmissionNotify,
) {
  const prior = await tx.submissionByRequest(conversation.id, data.id);
  if (prior) {
    if (prior.type !== "input" || prior.notify?.taskId !== notify.taskId || prior.notify.key !== notify.key) return;
    return prior.id;
  }
  return conversation.admit(tx, saidDraft(data, { requestId: data.id, notify }));
}
