// Words said between sessions as Pi Durable `input` submissions (`rph.said`, task 4.89 commits 6–8).
// Each `say`, `tell`, `tellWindow`, `agent_message` to a kept member, or late answer is admitted as
// a Pi `input` submission carrying `entry: { kind: "rph.said", data }`, `onAbort: "keep"`, and
// `startsRun: false` where the words do not wake. The request hook (`context.ts`) groups consecutive
// boundary-placed `rph.said` entries into one `inbox.md` message. `turnLeft` withdraws queued words
// of the left turn into `LEFT_SAID` (`rph.said` session document); `turnShown` re-submits them
// passively (`startsRun: false`).
import {
  defineDocFamily,
  type EntryRecord,
  type InputSubmissionDraft,
  type JsonObject,
  type SubmissionNotify,
} from "@earendil-works/pi-durable";
import type { CauseIds, Heard, InboxItem, SessionKey, Speaker } from "../standing/api";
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
    ...(data.window !== undefined ? { window: data.window } : {}),
    ...(data.purpose !== undefined ? { purpose: data.purpose } : {}),
    ...(data.leave !== undefined ? { leave: [...data.leave] } : {}),
    ...(data.cause !== undefined ? { cause: { ...data.cause } } : {}),
    at: data.at,
  };
}

/** Converts `SaidData` into a `Heard` item for `listen` and lead `waiting()`. */
export function heardOfSaid(data: SaidData): Heard {
  return {
    item: data.id,
    from: data.from,
    text: data.text,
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
