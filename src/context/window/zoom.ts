// PLAN §3. Zoom appends Pi ContextEdits. History stays immutable. An excision
// fences later restoration and must commit while no request or summary is in flight.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { defineDoc, LiveDoc, section, type ContextEdit, type Conversation, type ConversationId,
  type ConversationView, type EntryId, type Harness, type JsonObject, type SubmissionId } from "@earendil-works/pi-durable";
import type { Message, Models } from "@earendil-works/pi-ai";
import type { ContextInventory, WindowOperation, AttachmentFidelityState } from "rp-harness/contracts";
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

function size(messages: readonly Message[] | undefined, estimate?: EstimateOptions) {
  return (messages ?? []).reduce((n, m) => n + tokens(estimateMessageChars(m, estimate), estimate), 0);
}

export function contextInventory(view: ConversationView, models: Models): ContextInventory {
  const ref = view.docs["pi.agent"]?.model as { provider: string; modelId: string } | undefined;
  const model = ref && models.getModel(ref.provider, ref.modelId);
  const changes = new Map<number, ContextEdit>();
  let first = 0;
  for (const entry of view.entries) {
    for (const edit of entry.edits ?? []) changes.set(edit.target, edit);
    if (entry.head) first = entry.head;
  }
  let total = 0;
  const items = view.entries.map(entry => {
    const edit = changes.get(entry.id);
    const omitted = entry.id < first || edit?.action === "omit";
    const count = omitted ? 0 : size(edit?.action === "replace" ? edit.messages : entry.model, model?.estimate);
    const attachment = (entry.data as JsonObject | undefined)?.attachment as AttachmentFidelityState | undefined;
    total += count;
    return { entryId: entry.id, omitted, tokens: count, ...(attachment ? { attachment } : {}) };
  });
  return { items, ...(view.before === undefined || first > view.before ? { tokens: total } : {}),
    ...(model ? { capacity: model.contextWindow } : {}) };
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
