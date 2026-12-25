// CONTRACT-SPEC §§3.2, 8.9. Pi Durable supplies fork-aware scans, ContextEdits and
// resets. Its active context omits the history a zoomable inventory can restore.
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, LiveDoc, section } from "@earendil-works/pi-durable";
import { formatShortDate, isRawMachineTitle } from "rp-harness/contracts";
import { estimateMessageChars, tokens } from "../../models/estimate/calibration.js";
// Only pointers survive a handoff. Keep one rewindable document so Pi forks
// a fixed number of documents even in a long-running conversation.
const Zoom = defineDoc({
    kind: "rph.zoom", version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
    initial: () => ({ removed: {}, restored: {} }), checkpointWhen: (_, __, info) => info.deltasSinceBase >= 64,
});
export function promptMapSection(guidance, fields) {
    return section("rph.map", async ({ conversationId }) => {
        const vars = typeof fields === "function" ? fields(conversationId) : fields;
        const lines = Array.isArray(vars.items) ? await Promise.all(vars.items.map(item => guidance.prompt("prompt-map", item, "map_slice"))) : [];
        return lines.filter(Boolean).join("\n") || undefined;
    }, { tag: false });
}
export { formatShortDate, isRawMachineTitle };
export function autoTitleFromText(text, fallbackAt = Date.now(), fallbackPrefix = "Assistant Thread") {
    const cleaned = text
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/^#+\s*/gm, "")
        .replace(/[*_`~>[\]()]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned)
        return `${fallbackPrefix} · ${formatShortDate(fallbackAt)}`;
    const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0] ?? cleaned;
    const candidate = firstSentence.length <= 64 ? firstSentence : cleaned.slice(0, 63).replace(/\s+\S*$/, "") + "…";
    return candidate.trim() || `${fallbackPrefix} · ${formatShortDate(fallbackAt)}`;
}
function messageText(messages) {
    if (!messages?.length)
        return "";
    const parts = [];
    for (const m of messages) {
        if (typeof m.content === "string") {
            if (m.content.trim())
                parts.push(m.content.trim());
        }
        else if (Array.isArray(m.content)) {
            for (const block of m.content) {
                if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string" && block.text.trim()) {
                    parts.push(block.text.trim());
                }
            }
        }
    }
    return parts.join(" ");
}
export function previewFromEntry(entry, maxLen = 120) {
    const data = entry.data;
    let raw = typeof data?.text === "string" && data.text.trim() ? data.text : messageText(entry.model);
    if (!raw && typeof data?.summary === "string")
        raw = data.summary;
    if (!raw && entry.model?.length) {
        const first = entry.model[0];
        if (first.role === "assistant" && Array.isArray(first.content)) {
            const calls = first.content
                .filter(b => b && typeof b === "object" && b.type === "toolCall" && "name" in b && typeof b.name === "string")
                .map(b => b.name);
            if (calls.length)
                raw = `Called ${calls.join(", ")}`;
        }
        else if (first.role === "toolResult" && "toolName" in first && typeof first.toolName === "string") {
            raw = `${first.toolName} result`;
        }
    }
    const normalized = raw.replace(/\s+/g, " ").trim();
    if (normalized.length <= maxLen)
        return normalized;
    return normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}
export function describeContextEntry(entry, effectiveMessages) {
    const messages = effectiveMessages ?? entry.model;
    const first = messages?.[0];
    const role = first?.role;
    let tool;
    let kind = entry.kind;
    if (entry.kind === "pi.compaction") {
        kind = "compaction";
    }
    else if (entry.kind === "pi.reset" || (entry.kind === "rph.window" && entry.head === entry.id)) {
        kind = "reset";
    }
    else if (entry.kind === "rph.room.speech") {
        kind = "speech";
    }
    else if (first && role === "toolResult") {
        kind = "tool_result";
        if ("toolName" in first && typeof first.toolName === "string")
            tool = first.toolName;
    }
    else if (first && role === "assistant") {
        const calls = Array.isArray(first.content)
            ? first.content.filter(b => b && typeof b === "object" && b.type === "toolCall" && "name" in b && typeof b.name === "string")
            : [];
        const hasText = Array.isArray(first.content)
            && first.content.some(b => b && typeof b === "object" && b.type === "text" && typeof b.text === "string" && b.text.trim());
        if (calls.length > 0 && !hasText) {
            kind = "tool_call";
            tool = calls[0].name;
        }
        else {
            kind = "assistant";
            if (calls.length > 0)
                tool = calls[0].name;
        }
    }
    else if (role === "user") {
        kind = "user";
    }
    else {
        kind = entry.kind.replace(/^(pi|rph)\./, "");
    }
    const preview = effectiveMessages
        ? previewFromEntry({ ...entry, model: effectiveMessages })
        : previewFromEntry(entry);
    return { kind, ...(role ? { role } : {}), ...(tool ? { tool } : {}), preview };
}
function size(messages, estimate) {
    return (messages ?? []).reduce((n, m) => n + tokens(estimateMessageChars(m, estimate), estimate), 0);
}
// Pi scans newest first, so concurrent appends cannot move the starting tip.
// An empty or short page is not the end of a fork-aware scan.
async function walkEntries(read, visit, ctx) {
    let cursor;
    do {
        ctx.abortSignal?.throwIfAborted();
        const page = await read(64, cursor);
        for (const entry of page.items)
            visit(entry);
        cursor = page.next;
    } while (cursor !== undefined);
}
export async function readFullAncestryEntries(conversation, ctx = BACKGROUND_CONTEXT) {
    const entries = [];
    await walkEntries((limit, cursor) => conversation.entries({}, limit, cursor, ctx), entry => entries.push(entry), ctx);
    return entries.reverse();
}
const excluded = new Set(["aborted", "error", "deferred"]);
function contributes(message) {
    return message.role !== "assistant" || (!excluded.has(message.stopReason) &&
        !("status" in message && typeof message.status === "string" && excluded.has(message.status)));
}
// Consume each page while it is resident. In reverse order the first edit for
// a target wins, including when the edit and target are on different forks.
function projection(options, selected) {
    let head;
    const changes = new Map();
    const groups = new Map();
    // Direct curation writes no submission receipt. Index the active source
    // owners in the same newest-first scan, including siblings of a selection.
    const owners = new Map();
    const targets = new Map();
    const items = [];
    let total = 0;
    function visit(entry) {
        if (entry.head !== undefined)
            head ??= entry;
        const beforeHead = entry.id < (head?.head ?? 0);
        if (!beforeHead && entry.edits) {
            for (let i = entry.edits.length - 1; i >= 0; i--) {
                const edit = entry.edits[i];
                if (!changes.has(edit.target))
                    changes.set(edit.target, edit);
            }
        }
        const edit = changes.get(entry.id);
        changes.delete(entry.id);
        if (entry.kind === "pi.system")
            return;
        const marker = entry.kind === "rph.window" || entry.kind === "rph.excise";
        const data = entry.data;
        const inactive = beforeHead || (entry.head !== undefined && entry !== head) || edit?.action === "omit";
        if (selected && marker && !beforeHead && entry.model?.length && Array.isArray(data?.sources)) {
            for (const id of data.sources) {
                if (!owners.has(id))
                    owners.set(id, inactive ? null : entry.id);
            }
        }
        // A later cut of one grouped source overrides the original membership,
        // even if two sources contributed byte-identical messages.
        if (marker && !beforeHead && Array.isArray(data?.released)) {
            for (const id of data.released) {
                if (selected && !owners.has(id))
                    owners.set(id, null);
                if ((!selected || selected.has(id)) && !groups.has(id))
                    groups.set(id, false);
            }
        }
        if (marker && !entry.model?.length)
            return;
        if (selected && !selected.has(entry.id) && !marker)
            return;
        const messages = edit?.action === "replace" ? edit.messages : entry.model;
        const effective = messages?.filter(contributes);
        if (messages?.length && !effective?.length)
            return;
        if (!inactive && marker && effective && Array.isArray(data?.sources)) {
            for (const id of data.sources) {
                if ((!selected || selected.has(id)) && !groups.has(id))
                    groups.set(id, data.restored === true || effective);
            }
        }
        // Restoring across a reset admits a new group. Count its tokens once,
        // but recognize the original source when asked to restore it again.
        const group = groups.get(entry.id);
        const carried = beforeHead && group && (group === true || (entry.model?.length && entry.model.every(message => group.some(candidate => isDeepStrictEqual(candidate, message)))));
        // A let_go pointer still costs tokens, but the original is no longer held.
        const pointer = !marker && edit?.action === "replace" && !isDeepStrictEqual(edit.messages, entry.model);
        const inContext = !!carried || (!inactive && !pointer);
        if (selected) {
            if (selected.has(entry.id))
                targets.set(entry.id, { entry, inContext });
            return;
        }
        const count = inactive ? 0 : size(effective, options.estimate);
        total += count;
        const attachment = data?.attachment;
        items.push({ entryId: entry.id, ...describeContextEntry(entry, effective),
            inContext, omitted: !inContext, tokens: count, ...(attachment ? { attachment } : {}) });
    }
    function inventory() {
        const exact = options.completeWindow || options.before === undefined || (head?.head ?? 0) > options.before;
        return { items: items.reverse(), ...(exact ? { tokens: total } : {}),
            ...(options.capacity !== undefined ? { capacity: options.capacity } : {}) };
    }
    return { visit, inventory, targets, owners };
}
export function buildContextInventory(entries, options = {}) {
    const view = projection(options);
    for (let i = entries.length - 1; i >= 0; i--)
        view.visit(entries[i]);
    return view.inventory();
}
export async function buildFullContextInventory(conversation, models, ctx = BACKGROUND_CONTEXT) {
    const ref = (await conversation.agent(ctx)).model;
    const model = ref && models.getModel(ref.provider, ref.modelId);
    const view = projection({ estimate: model?.estimate, capacity: model?.contextWindow });
    await walkEntries((limit, cursor) => conversation.entries({}, limit, cursor, ctx), view.visit, ctx);
    return view.inventory();
}
async function selection(read, ids, ctx) {
    const view = projection({}, ids);
    let tip;
    await walkEntries(read, entry => {
        tip ??= entry.id;
        view.visit(entry);
    }, ctx);
    return { tip, targets: view.targets, owners: view.owners };
}
export async function restoreSelection(conversation, ids, ctx) {
    const unique = new Set(ids);
    const alreadyCarried = [], toRestore = [];
    if (!unique.size)
        return { alreadyCarried, toRestore };
    const { targets } = await selection((limit, cursor) => conversation.entries({}, limit, cursor, ctx), unique, ctx);
    for (const id of unique) {
        const target = targets.get(id);
        if (!target)
            continue;
        if (target.inContext)
            alreadyCarried.push(id);
        else if (target.entry.model?.length)
            toRestore.push(id);
    }
    return { alreadyCarried, toRestore };
}
export function contextInventory(view, models, options = {}) {
    const ref = view.docs["pi.agent"]?.model;
    const model = ref && models.getModel(ref.provider, ref.modelId);
    const capacity = model?.contextWindow ?? options.capacityOverride;
    return buildContextInventory(view.entries, {
        estimate: model?.estimate,
        capacity,
        before: view.before,
        completeWindow: options.completeWindow,
    });
}
export async function windowOp(conversation, op, ctx = BACKGROUND_CONTEXT, excise = false) {
    if (op.conversationId !== undefined && op.conversationId !== conversation.id)
        return false;
    if (op.action === "handoff" && !op.entryIds?.length) {
        if (op.expectedHeadEntryId !== undefined) {
            const tip = await conversation.commit(async (tx) => {
                const current = (await tx.latestEntryId(conversation.id)) ?? 0;
                if (current !== op.expectedHeadEntryId)
                    return false;
                const note = op.text === undefined ? undefined : [{ role: "user", content: op.text, timestamp: Date.now() }];
                await conversation.admit(tx, { type: "write", entry: { kind: "rph.window", edits: [], head: "self",
                        ...(note && { model: note }), data: { handoff: true, ...(note && { handoffNote: true }) } } });
                return true;
            }, ctx);
            return tip;
        }
        await conversation.reset(op.text, ctx);
        return true;
    }
    const ids = [...new Set(op.entryIds ?? [])];
    if (!ids.length)
        return false;
    // Release the session line between pages. Only a racing append requires a
    // fresh selection on the commit line, before admission of any new edit.
    const requested = new Set(ids);
    const snapshot = await selection((limit, cursor) => conversation.entries({}, limit, cursor, ctx), requested, ctx);
    return conversation.commit(async (tx) => {
        const id = conversation.id;
        const latestId = (await tx.latestEntryId(id)) ?? 0;
        if (op.expectedHeadEntryId !== undefined && latestId !== op.expectedHeadEntryId)
            return false;
        if (excise) {
            const live = await tx.doc(LiveDoc, id);
            if (live.run || live.compactions?.length)
                throw new Error("actor_busy");
        }
        const { targets, owners } = latestId === snapshot.tip ? snapshot :
            await selection((limit, cursor) => tx.scanEntries({ conversationId: id }, limit, cursor), requested, ctx);
        if (targets.size !== requested.size)
            throw new Error("entry_missing");
        const checkpoint = op.action === "handoff" || op.housekeepingCheckpoint === true;
        const selected = new Set(ids.filter(target => op.action !== "bring_back" || !targets.get(target).inContext));
        if (!selected.size && !checkpoint)
            return true;
        const head = await tx.latestHeadMarker(id);
        const edits = [];
        const zoom = await tx.doc(Zoom, id);
        const restored = [];
        const restoring = [];
        const released = [];
        let replacement = op.text === undefined ? undefined : [{ role: "user", content: op.text, timestamp: Date.now() }];
        const handoff = op.action === "handoff";
        if (handoff && replacement)
            restored.push(...replacement);
        const seen = new Set();
        for (const target of selected) {
            const { entry } = targets.get(target);
            const receipt = zoom.restored[String(target)];
            const previous = receipt && await tx.submission(receipt);
            if (previous && previous.status === "queued")
                throw new Error("window_pending");
            const key = String(target);
            if (op.action !== "let_go" && (zoom.removed[key] || entry.kind === "rph.window" || entry.kind === "rph.excise"))
                throw new Error("entry_retracted");
            if (op.action !== "let_go" && !entry.model?.length)
                throw new Error("entry_missing");
            if (handoff) {
                restoring.push(target);
                restored.push(...entry.model);
                continue;
            }
            if (excise)
                zoom.removed[key] = true;
            const messages = op.action === "bring_back" ? entry.model : replacement;
            if (head && target < head.head) {
                if (op.action === "let_go")
                    released.push(target);
                // A newer direct restore or release supersedes an older live receipt.
                const owner = owners.has(target) ? owners.get(target) : previous?.entry;
                if (owner && owner >= head.head && !seen.has(owner)) {
                    seen.add(owner);
                    // A single admission can restore multiple items. Excising one
                    // must leave every other, still-held item in that group intact.
                    const group = await tx.entry(owner);
                    if (!group)
                        throw new Error("entry_missing");
                    const sources = group?.data?.sources;
                    const remaining = sources?.filter(source => !selected.has(source) && owners.get(source) === owner) ?? [];
                    const kept = (await Promise.all(remaining.map(source => tx.entry(source)))).flatMap(e => {
                        if (!e?.model)
                            throw new Error("entry_missing");
                        return e.model;
                    });
                    if (group.data?.handoffNote && group.model?.[0])
                        kept.unshift(group.model[0]);
                    edits.push(kept.length ? { target: owner, action: "replace", messages: kept }
                        : { target: owner, action: "omit" });
                    if (excise)
                        zoom.removed[String(owner)] = true;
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
            }
            else
                edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
            replacement = undefined;
        }
        // A plain Pi reset carries only a user note. When sources are requested,
        // put the reset and their original roles in one Pi self-headed admission.
        const draft = { kind: excise ? "rph.excise" : "rph.window", edits,
            ...(handoff ? { head: "self" } : {}),
            ...(restored.length ? { model: restored } : {}),
            ...(checkpoint || restored.length || released.length ? { data: {
                    ...(checkpoint ? { handoff: true } : {}),
                    ...(released.length ? { released } : restored.length ? { restored: true } : {}),
                    ...(restoring.length ? { sources: restoring } : {}),
                    ...(handoff && replacement ? { handoffNote: true } : {}),
                } } : {}) };
        if (excise)
            await tx.appendEntry(id, draft);
        else {
            const submission = await conversation.admit(tx, { type: "write", entry: draft });
            for (const target of restoring)
                zoom.restored[String(target)] = submission;
        }
        return true;
    }, ctx);
}
export async function exciseActorEntries(harness, convId, entryIds, replacement, ctx = BACKGROUND_CONTEXT) {
    const conversation = await harness.conversation(convId, ctx);
    if (!conversation)
        throw new Error("conversation_missing");
    return windowOp(conversation, { action: "let_go", entryIds, text: replacement }, ctx, true);
}
//# sourceMappingURL=zoom.js.map