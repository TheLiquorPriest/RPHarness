// PLAN §§3, 2.1.1.10. Zoom appends Pi ContextEdits while history stays immutable.
// Shared entry description, auto-titling, preview extraction, and full-window ContextInventory.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { defineDoc, LiveDoc, section, type ContextEdit, type Conversation, type ConversationId,
  type ConversationView, type EntryId, type EntryRecord, type Harness, type JsonObject, type SubmissionId } from "@earendil-works/pi-durable";
import type { Message, Models } from "@earendil-works/pi-ai";
import type { AttachmentFidelityState, ContextInventory, ContextWindowItem, WindowOperation } from "rp-harness/contracts";
import { estimateMessageChars, tokens, type EstimateOptions } from "../../models/estimate/calibration.ts";
import type { GuidanceResolver, Fields } from "../../guidance/index.ts";

// Only pointers survive a handoff. Keep one rewindable document so Pi forks
// a fixed number of documents even in a long-running conversation.
const Zoom = defineDoc<{ removed: Record<string, boolean>; restored: Record<string, SubmissionId> }>({
  kind: "rph.zoom", version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
  initial: () => ({ removed: {}, restored: {} }), checkpointWhen: (_, __, info) => info.deltasSinceBase >= 64,
});

export function promptMapSection(guidance: GuidanceResolver, fields: Fields | ((id: ConversationId) => Fields)) {
  return section("rph.map", async ({ conversationId }) => {
    const vars = typeof fields === "function" ? fields(conversationId) : fields;
    const lines = Array.isArray(vars.items) ? await Promise.all(vars.items.map(item =>
      guidance.prompt("prompt-map", item, "map_slice"))) : [];
    return lines.filter(Boolean).join("\n") || undefined;
  }, { tag: false });
}

const RAW_TITLE_RE = /^(?:talk-[0-9a-f-]{8,}|st-[a-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isRawMachineTitle(title?: string | null): boolean {
  const trimmed = title?.trim() ?? "";
  return !trimmed || RAW_TITLE_RE.test(trimmed);
}

export function formatShortDate(timestamp: number): string {
  const d = new Date(timestamp);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const yyyy = String(d.getFullYear());
  return `${mm}/${dd}/${yyyy}`;
}

export function autoTitleFromText(text: string, fallbackAt = Date.now(), fallbackPrefix = "Assistant Thread"): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#+\s*/gm, "")
    .replace(/[*_`~>[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return `${fallbackPrefix} · ${formatShortDate(fallbackAt)}`;
  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0] ?? cleaned;
  const candidate = firstSentence.length <= 64 ? firstSentence : cleaned.slice(0, 63).replace(/\s+\S*$/, "") + "…";
  return candidate.trim() || `${fallbackPrefix} · ${formatShortDate(fallbackAt)}`;
}

function messageText(messages: readonly Message[] | undefined): string {
  if (!messages?.length) return "";
  const parts: string[] = [];
  for (const m of messages) {
    if (typeof m.content === "string") {
      if (m.content.trim()) parts.push(m.content.trim());
    } else if (Array.isArray(m.content)) {
      for (const block of m.content) {
        if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          parts.push(block.text.trim());
        }
      }
    }
  }
  return parts.join(" ");
}

export function previewFromEntry(entry: EntryRecord, maxLen = 120): string {
  const data = entry.data as { text?: unknown; summary?: unknown } | undefined;
  let raw = typeof data?.text === "string" && data.text.trim() ? data.text : messageText(entry.model);
  if (!raw && typeof data?.summary === "string") raw = data.summary;
  if (!raw && entry.model?.length) {
    const first = entry.model[0]!;
    if (first.role === "assistant" && Array.isArray(first.content)) {
      const calls = first.content
        .filter(b => b && typeof b === "object" && b.type === "toolCall" && "name" in b && typeof b.name === "string")
        .map(b => (b as { name: string }).name);
      if (calls.length) raw = `Called ${calls.join(", ")}`;
    } else if (first.role === "toolResult" && "toolName" in first && typeof first.toolName === "string") {
      raw = `${first.toolName} result`;
    }
  }
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

export function describeContextEntry(
  entry: EntryRecord,
  effectiveMessages?: readonly Message[],
): { kind: string; role?: string; tool?: string; preview: string } {
  const messages = effectiveMessages ?? entry.model;
  const first = messages?.[0];
  const role = first?.role;
  let tool: string | undefined;
  let kind = entry.kind;
  if (entry.kind === "pi.compaction") {
    kind = "compaction";
  } else if (entry.kind === "pi.reset") {
    kind = "reset";
  } else if (entry.kind === "rph.room.speech") {
    kind = "speech";
  } else if (first && role === "toolResult") {
    kind = "tool_result";
    if ("toolName" in first && typeof first.toolName === "string") tool = first.toolName;
  } else if (first && role === "assistant") {
    const calls = Array.isArray(first.content)
      ? first.content.filter(b => b && typeof b === "object" && b.type === "toolCall" && "name" in b && typeof b.name === "string")
      : [];
    const hasText = Array.isArray(first.content)
      && first.content.some(b => b && typeof b === "object" && b.type === "text" && typeof b.text === "string" && b.text.trim());
    if (calls.length > 0 && !hasText) {
      kind = "tool_call";
      tool = (calls[0] as { name: string }).name;
    } else {
      kind = "assistant";
      if (calls.length > 0) tool = (calls[0] as { name: string }).name;
    }
  } else if (role === "user") {
    kind = "user";
  } else {
    kind = entry.kind.replace(/^(pi|rph)\./, "");
  }
  const preview = effectiveMessages
    ? previewFromEntry({ ...entry, model: effectiveMessages as EntryRecord["model"] })
    : previewFromEntry(entry);
  return { kind, ...(role ? { role } : {}), ...(tool ? { tool } : {}), preview };
}

function size(messages: readonly Message[] | undefined, estimate?: EstimateOptions) {
  return (messages ?? []).reduce((n, m) => n + tokens(estimateMessageChars(m, estimate), estimate), 0);
}

export function buildContextInventory(
  entries: readonly EntryRecord[],
  options: {
    estimate?: EstimateOptions;
    capacity?: number;
    before?: number;
    completeWindow?: boolean;
  } = {},
): ContextInventory {
  const changes = new Map<number, ContextEdit>();
  let first = 0;
  for (const entry of entries) {
    for (const edit of entry.edits ?? []) changes.set(edit.target, edit);
    if (entry.head) first = entry.head;
  }
  let total = 0;
  const items: ContextWindowItem[] = [];
  for (const entry of entries) {
    if (entry.kind === "pi.system") continue;
    if ((entry.kind === "rph.window" || entry.kind === "rph.excise") && !entry.model?.length) continue;
    const edit = changes.get(entry.id);
    const omitted = entry.id < first || edit?.action === "omit";
    const effective = edit?.action === "replace" ? edit.messages : entry.model;
    const count = omitted ? 0 : size(effective, options.estimate);
    const attachment = (entry.data as JsonObject | undefined)?.attachment as AttachmentFidelityState | undefined;
    total += count;
    const described = describeContextEntry(entry, effective);
    items.push({
      entryId: entry.id,
      kind: described.kind,
      ...(described.role ? { role: described.role } : {}),
      ...(described.tool ? { tool: described.tool } : {}),
      inContext: !omitted,
      omitted,
      tokens: count,
      ...(attachment ? { attachment } : {}),
      preview: described.preview,
    });
  }
  const exact = options.completeWindow === true || options.before === undefined || first > options.before;
  return {
    items,
    ...(exact ? { tokens: total } : {}),
    ...(options.capacity !== undefined ? { capacity: options.capacity } : {}),
  };
}

export function contextInventory(
  view: ConversationView,
  models: Models,
  options: { capacityOverride?: number; completeWindow?: boolean } = {},
): ContextInventory {
  const ref = view.docs["pi.agent"]?.model as { provider: string; modelId: string } | undefined;
  const model = ref && models.getModel(ref.provider, ref.modelId);
  const capacity = model?.contextWindow ?? options.capacityOverride;
  return buildContextInventory(view.entries, {
    estimate: model?.estimate,
    capacity,
    before: view.before,
    completeWindow: options.completeWindow,
  });
}

export async function windowOp(conversation: Conversation, op: WindowOperation, ctx: Context = BACKGROUND_CONTEXT,
  excise = false) {
  if (op.conversationId !== undefined && op.conversationId !== conversation.id) return false;
  if (op.action === "handoff") {
    await conversation.reset(op.text, ctx);
    return true;
  }
  const ids = [...new Set(op.entryIds ?? [])] as EntryId[];
  if (!ids.length) return false;
  return conversation.commit(async tx => {
    const id = conversation.id;
    const live = await tx.doc(LiveDoc, id);
    if (excise && (live.run || live.compactions?.length)) throw new Error("actor_busy");
    const head = await tx.latestHeadMarker(id);
    const edits: ContextEdit[] = [];
    const zoom = await tx.doc(Zoom, id);
    const restored: Message[] = [];
    const restoring: EntryId[] = [];
    let replacement = op.text === undefined ? undefined : [{ role: "user" as const, content: op.text, timestamp: Date.now() }];
    const seen = new Set<EntryId>();
    const selected = new Set(ids);
    const targets = await Promise.all(ids.map(async target => {
      const { items: [entry] } = await tx.scanEntries({ conversationId: id, minEntryId: target, maxEntryId: target }, 1);
      if (!entry) throw new Error("entry_missing");
      const receipt = zoom.restored[String(target)];
      const previous = receipt && await tx.submission(receipt);
      if (previous && previous.status === "queued") throw new Error("window_pending");
      return { target, entry, previous };
    }));
    for (const { target, entry, previous } of targets) {
      const key = String(target);
      if (op.action === "bring_back" && (zoom.removed[key] || entry.kind === "rph.window" || entry.kind === "rph.excise"))
        throw new Error("entry_retracted");
      if (excise) zoom.removed[key] = true;
      const messages = op.action === "bring_back" ? entry.model : replacement;
      if (head && target < head.head) {
        if (previous?.entry && previous.entry >= head.head && !seen.has(previous.entry)) {
          seen.add(previous.entry);
          // A single admission can restore multiple items. Excising one
          // must leave every other, still-held item in that group intact.
          const group = await tx.entry(previous.entry);
          const sources = (group?.data as JsonObject | undefined)?.sources as EntryId[] | undefined;
          const remaining = sources?.filter(source =>
            !selected.has(source) && zoom.restored[String(source)] === previous.id) ?? [];
          const kept = (await Promise.all(remaining.map(source => tx.entry(source)))).flatMap(e => e?.model ?? []);
          edits.push(kept.length ? { target: previous.entry, action: "replace", messages: kept }
            : { target: previous.entry, action: "omit" });
          if (excise) zoom.removed[String(previous.entry)] = true;
        }
        delete zoom.restored[key];
        if (messages) {
          restored.push(...messages);
          restoring.push(target);
        }
        // The current summary may paraphrase text no longer in the range.
        if (excise && head.kind === "pi.compaction" && !seen.has(head.id)) {
          seen.add(head.id);
          zoom.removed[String(head.id)] = true;
          edits.push({ target: head.id, action: "omit" });
        }
      } else edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
      replacement = undefined;
    }
    const draft = { kind: excise ? "rph.excise" : "rph.window", edits,
      ...(restored.length ? { model: restored, data: { sources: restoring } } : {}) };
    if (excise) await tx.appendEntry(id, draft);
    else {
      const submission = await conversation.admit(tx, { type: "write", entry: draft });
      for (const target of restoring) zoom.restored[String(target)] = submission;
    }
    return true;
  }, ctx);
}

export async function exciseActorEntries(harness: Harness, convId: ConversationId, entryIds: number[],
  replacement?: string, ctx: Context = BACKGROUND_CONTEXT) {
  const conversation = await harness.conversation(convId, ctx);
  if (!conversation) throw new Error("conversation_missing");
  return windowOp(conversation, { action: "let_go", entryIds, text: replacement }, ctx, true);
}
