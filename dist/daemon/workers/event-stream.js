// CONTRACT §§8.8, 11.1. Pi Durable publishes committed records, the task graph and
// deferred LiveDoc progress. Chord carries the watermark. Neither retains a
// session's ordered cross-source delta history for a reconnecting reader.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ownedSlice } from "@earendil-works/chord/delta";
import { AssistantEntry, defineDoc, GenerationTask, LiveDoc, NestedCallDoc, ToolResultEntry, ToolTask, } from "@earendil-works/pi-durable";
import { MuxMessageDocFamily, MuxSeatsDocToken } from "pi-multiplex";
import { asMessage } from "../../multiplex/adapter/views.js";
import { canonicalizeActorId } from "../../multiplex/adapter/ids.js";
import { Cell } from "./supervisor.js";
const structural = new Set([
    "rph.wait-graph", "rph.holds", "rph.actors", "rph.rooms", "rph.pending-approvals",
    "rph.pending-questions", "mux.artifact", "rph.artifact.amendment",
]);
// Reserve ahead of publication. Even a hard kill between two deltas cannot
// roll the next worker back. An unused suffix is a replay gap, never replayed
// as events. This document is deliberately outside the structural event set.
const EventSequence = defineDoc({
    kind: "rph.event-seq", version: 1, scope: "session",
    initial: () => ({ reservedUntil: 0 }), checkpointWhen: () => true,
});
const reservationSize = 65_536;
export function safeUtf16Chunk(pendingHighSurrogate, nextChunk) {
    const text = pendingHighSurrogate + nextChunk;
    const last = text.charCodeAt(text.length - 1);
    return last >= 0xd800 && last <= 0xdbff
        ? { emit: text.slice(0, -1), carry: text.slice(-1) }
        : { emit: text, carry: "" };
}
const taskCall = (id) => `task:${id}`;
const outcome = (status) => status === "completed" || status === "aborted" ? status : "failed";
export function createSessionEventStream(harness, rootId, options) {
    const capacity = options?.ringCapacity ?? 1024;
    if (!Number.isSafeInteger(capacity) || capacity < 1)
        throw new RangeError("invalid_ring_capacity");
    const ring = [];
    const actorRing = [];
    const callIndices = new Map();
    const tools = new Map();
    const acpTurns = new Map();
    const nested = new Map();
    const failures = new Map();
    let roster;
    const headEventSeq = new Cell(0);
    const sourceSeq = new Map();
    const calls = new Map();
    let floor = 0;
    let reservedUntil = 0;
    let droppedBeforeSeq = 0;
    let closed = false;
    async function reserve(initial) {
        const start = await harness.commit(async (tx) => {
            const doc = await tx.doc(EventSequence);
            const start = doc.reservedUntil;
            if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(start + reservationSize))
                throw new RangeError("invalid_event_sequence");
            if (!initial && start !== reservedUntil)
                throw new Error("event_stream_replaced");
            doc.reservedUntil = start + reservationSize;
            return start;
        }, BACKGROUND_CONTEXT);
        reservedUntil = start + reservationSize;
        if (initial) {
            floor = droppedBeforeSeq = start;
            headEventSeq.set(start);
        }
    }
    function emit({ at = Date.now(), ...event }, actor) {
        if (closed)
            throw new Error("event_stream_closed");
        const eventSeq = headEventSeq.value + 1;
        if (eventSeq >= reservedUntil)
            throw new RangeError("event_sequence_unreserved");
        if (eventSeq === reservedUntil - reservationSize / 2) {
            // Pi observers must return before starting another Session operation.
            queueMicrotask(() => {
                if (closed)
                    return;
                void reserve(false).catch(error => {
                    console.error("event_sequence_reservation_failed", error);
                    close();
                });
            });
        }
        const key = event.sourceId + ":" + event.callId;
        const call = event.kind === "structural" ? undefined : calls.get(key);
        const seq = call?.sourceSeq ?? (sourceSeq.get(event.sourceId) ?? floor) + 1;
        if (call?.sourceSeq === undefined)
            sourceSeq.set(event.sourceId, seq);
        if (event.kind !== "structural") {
            if (event.state === "completed" || event.state === "failed" || event.state === "aborted")
                calls.delete(key);
            else {
                const active = call ?? {};
                active.sourceSeq = seq;
                if (event.state !== undefined)
                    active.state = event.state;
                if (!call)
                    calls.set(key, active);
            }
        }
        const item = { ...event, eventSeq, sourceSeq: seq, at };
        ring[(eventSeq - 1) % capacity] = item;
        actorRing[(eventSeq - 1) % capacity] = actor && { ...actor, eventSeq };
        droppedBeforeSeq = Math.max(floor, eventSeq - capacity);
        // Publish last so a synchronous follower can already read through this head.
        headEventSeq.set(eventSeq);
        return item;
    }
    function readEvents(input) {
        if (closed)
            throw new Error("event_stream_closed");
        const limit = Math.min(Math.max(1, input.limit ?? 200), 200);
        const gapDetected = input.afterEventSeq < droppedBeforeSeq;
        const head = headEventSeq.value;
        const events = [];
        for (let seq = Math.max(droppedBeforeSeq, input.afterEventSeq) + 1; seq <= head && events.length < limit; seq++) {
            events.push(ring[(seq - 1) % capacity]);
        }
        return { events, headEventSeq: head, gapDetected };
    }
    function readActorEvents({ afterEventSeq, conversationId, limit = 200 }) {
        if (closed)
            throw new Error("event_stream_closed");
        const head = headEventSeq.value;
        const events = [];
        for (let i = Math.max(afterEventSeq, droppedBeforeSeq); i < head && events.length < Math.min(limit, 200); i++) {
            const event = actorRing[i % capacity];
            if (event && (conversationId === undefined || event.conversationId === conversationId))
                events.push(event);
        }
        return { events, headEventSeq: head, gapDetected: afterEventSeq < droppedBeforeSeq };
    }
    // Publish both projections before advancing the single Chord watermark.
    // Actor details never become generic transcript text.
    function activity(event, callId) {
        emit({ sourceId: event.conversationId, callId, kind: "structural", data: { kind: event.kind } }, event);
    }
    function nextCall(id) {
        const index = (callIndices.get(id) ?? floor) + 1;
        callIndices.set(id, index);
        return index;
    }
    function done(conversationId, callId, cursor) {
        if (cursor?.reasoningSince === undefined || cursor.callIndex === undefined)
            return;
        const durationMs = Math.max(0, performance.now() - cursor.reasoningSince);
        delete cursor.reasoningSince;
        activity({ kind: "reasoning_done", conversationId, callIndex: cursor.callIndex, durationMs }, callId);
    }
    // A peer update or nested task can precede the first LiveDoc flush. Keep
    // one index and remember completed IDs only for the owning generation.
    function acpTurn(source, parent) {
        const current = acpTurns.get(source);
        if (current && (!parent || !current.parent || current.parent === parent)) {
            current.parent ??= parent;
            return current;
        }
        if (current?.parent)
            endTurn(source, current.parent);
        const index = (parent ? calls.get(source + ":" + parent)?.cursor?.callIndex : undefined) ?? nextCall(source);
        const turn = { parent, index, seen: new Set() };
        acpTurns.set(source, turn);
        return turn;
    }
    function endTurn(source, parent) {
        const turn = acpTurns.get(source);
        if (!turn || (turn.parent && turn.parent !== parent))
            return;
        for (const id of turn.seen)
            tools.delete(source + ":" + id);
        acpTurns.delete(source);
    }
    function toolCall(conversationId, callIndex, call) {
        const key = conversationId + ":" + call.id;
        const turn = acpTurns.get(conversationId);
        if (tools.has(key) || turn?.seen.has(call.id))
            return;
        turn?.seen.add(call.id);
        tools.set(key, { callIndex, toolName: call.name, start: performance.now() });
        activity({ kind: "tool_call", conversationId, callIndex, toolCallId: call.id,
            toolName: call.name, argsPreviewJson: "argsPreviewJson" in call ? call.argsPreviewJson : JSON.stringify(call.arguments) }, call.id);
    }
    function toolResult(conversationId, toolCallId, toolName, isError, summaryText, durationMs) {
        const key = conversationId + ":" + toolCallId;
        const call = tools.get(key);
        const turn = acpTurns.get(conversationId);
        if (!call && turn?.seen.has(toolCallId))
            return;
        turn?.seen.add(toolCallId);
        tools.delete(key);
        activity({ kind: "tool_result", conversationId, toolCallId, toolName, isError, summaryText,
            callIndex: call?.callIndex ?? callIndices.get(conversationId) ?? nextCall(conversationId),
            durationMs: durationMs ?? (call ? Math.max(0, performance.now() - call.start) : 0) }, toolCallId);
    }
    function failure(conversationId, taskId, code, message, recoverable) {
        if (failures.get(conversationId) === taskCall(taskId))
            return;
        failures.set(conversationId, taskCall(taskId));
        activity({ kind: "error", conversationId, code, message, recoverable }, taskCall(taskId));
    }
    function emitActorEvent(input, callId) {
        if (closed)
            return;
        // The ACP callback's Omit loses the union's individual payload types.
        const event = input;
        const source = event.conversationId;
        if (event.kind === "error") {
            const parent = callId ?? "acp";
            if (callId)
                failures.set(source, parent);
            activity(event, parent);
        }
        else if (event.kind === "tool_call" || event.kind === "tool_result") {
            const turn = acpTurn(source, callId);
            if (event.kind === "tool_call")
                toolCall(source, turn.index, {
                    id: event.toolCallId, name: event.toolName, argsPreviewJson: event.argsPreviewJson,
                });
            else
                toolResult(source, event.toolCallId, event.toolName, event.isError, event.summaryText, event.durationMs);
        }
        // LiveDoc and the terminal AssistantEntry own text and reasoning.
        // MuxMessageDoc owns room delivery, including the actual sender.
    }
    function transition(sourceId, callId, state) {
        const key = sourceId + ":" + callId;
        const call = calls.get(key);
        if (call?.state === state)
            return;
        emit({ sourceId, callId, kind: "call_state", state });
    }
    // Only visit the unfinished block and newly arrived blocks. Keep the raw
    // UTF-16 offset even when the last code unit is waiting for its other half.
    function text(sourceId, callId, blocks, attempt, dropped) {
        const key = sourceId + ":" + callId;
        const call = calls.get(key);
        const cursor = call?.cursor ?? { block: 0, offset: 0, carry: "" };
        if (attempt !== undefined && cursor.attempt !== attempt) {
            done(sourceId, callId, cursor);
            delete cursor.callIndex;
            cursor.attempt = attempt;
            cursor.block = cursor.offset = 0;
            cursor.carry = "";
        }
        if (dropped !== undefined) {
            // Pi bounds a tool's running output by dropping a UTF-8 prefix. Charge
            // only that prefix against the previous cursor, including astral text.
            let bytes = dropped - (cursor.dropped ?? 0);
            const old = cursor.output ?? "";
            let removed = 0;
            while (bytes > 0 && removed < old.length) {
                const cp = old.codePointAt(removed);
                bytes -= cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
                removed += cp < 0x10000 ? 1 : 2;
            }
            cursor.offset = bytes === 0 ? Math.max(0, cursor.offset - removed) : 0;
            if (bytes !== 0)
                cursor.carry = "";
            cursor.output = blocks[0]?.text;
            cursor.dropped = dropped;
        }
        if (dropped === undefined) {
            const turn = acpTurns.get(sourceId);
            if (turn && !turn.parent)
                turn.parent = callId;
            cursor.callIndex ??= turn?.parent === callId ? turn.index : nextCall(sourceId);
        }
        if (call)
            call.cursor = cursor;
        else
            calls.set(key, { cursor });
        for (let i = cursor.block; i < blocks.length; i++) {
            const block = blocks[i];
            const thinking = block.type === "thinking" && !block.redacted;
            if (!thinking)
                done(sourceId, callId, cursor);
            const value = thinking ? block.thinking ?? "" : block.type === "text" ? block.text ?? "" : "";
            if (i !== cursor.block || value.length < cursor.offset)
                cursor.offset = 0;
            if (value.length > cursor.offset) {
                const chunk = safeUtf16Chunk(cursor.carry, ownedSlice(value, cursor.offset));
                cursor.carry = chunk.carry;
                const callIndex = cursor.callIndex;
                if (chunk.emit && thinking && callIndex !== undefined) {
                    cursor.reasoningSince ??= performance.now();
                    activity({ kind: "reasoning_delta", conversationId: sourceId, callIndex, textDelta: chunk.emit }, callId);
                }
                else if (chunk.emit) {
                    emit({ sourceId, callId, kind: "delta", text: chunk.emit }, callIndex === undefined ? undefined :
                        { kind: "output_delta", conversationId: sourceId, callIndex, textDelta: chunk.emit });
                }
            }
            cursor.block = i;
            cursor.offset = value.length;
        }
        return cursor;
    }
    const unassigned = new Map();
    function progress(id, live, ops) {
        const source = String(id);
        const full = !ops?.length || ops.some(op => op[0] === "r");
        if (full || ops.some(op => op[0] !== "r" && op[1][0] === "generation")) {
            const message = live.generation?.message;
            if (message && live.run)
                text(source, taskCall(live.run.taskId), message.content, live.generation?.attempt);
        }
        // A sequential round can be interrupted before Pi assigns tasks to
        // every pending slot. Such calls never publish a terminal task record.
        if (!live.tools && unassigned.has(id)) {
            for (const callId of unassigned.get(id)) {
                const call = tools.get(source + ":" + callId);
                if (call)
                    toolResult(source, callId, call.toolName, true, "aborted");
                transition(source, callId, "aborted");
            }
            unassigned.delete(id);
        }
        for (const field of ["tools", "nestedTools"]) {
            const list = live[field];
            if (!list)
                continue;
            // A single output append need not revisit the other parallel calls.
            const changed = new Set();
            let all = full;
            if (!all)
                for (const op of ops) {
                    if (op[0] === "r" || op[1][0] !== field)
                        continue;
                    if (typeof op[1][1] !== "number") {
                        all = true;
                        break;
                    }
                    changed.add(op[1][1]);
                }
            for (const index of all ? list.keys() : changed) {
                const slot = list[index];
                if (!slot)
                    continue;
                if (slot.taskId === undefined && slot.status === "pending") {
                    const pending = unassigned.get(id) ?? new Set();
                    pending.add(slot.callId);
                    unassigned.set(id, pending);
                }
                else
                    unassigned.get(id)?.delete(slot.callId);
                if (slot.status === "done")
                    continue; // The durable outcome distinguishes failure and abort.
                if (slot.taskId === undefined || !calls.has(source + ":" + slot.callId))
                    transition(source, slot.callId, slot.status);
                if (slot.output !== undefined) {
                    text(source, slot.callId, [{ type: "text", text: slot.output }], undefined, slot.droppedBytes ?? 0);
                }
            }
        }
    }
    const mounts = new Map();
    function unmount(id) {
        const mount = mounts.get(id);
        mounts.delete(id);
        mount?.detach?.();
    }
    function followLive(id) {
        if (closed || mounts.has(id))
            return;
        const mount = { advanced: false };
        mounts.set(id, mount);
        // A Durable observer must return before making another Session call.
        queueMicrotask(async () => {
            if (mounts.get(id) !== mount)
                return;
            try {
                const observation = await harness.observeDoc(LiveDoc, id, {
                    advance(call) {
                        if (call.kind === "value" && mounts.get(id) === mount) {
                            mount.advanced = true;
                            progress(id, call.value, call.ops);
                        }
                    },
                    end() { if (mounts.get(id) === mount)
                        mounts.delete(id); },
                }, BACKGROUND_CONTEXT);
                if (mounts.get(id) !== mount)
                    observation?.detach();
                else if (!observation)
                    mounts.delete(id);
                else {
                    mount.detach = observation.detach;
                    if (!mount.advanced)
                        progress(id, observation.value);
                }
            }
            catch (error) {
                if (mounts.get(id) !== mount)
                    return;
                unmount(id);
                activity({ kind: "error", conversationId: String(id), code: "observe_failed",
                    message: error instanceof Error ? error.message : "observe_failed", recoverable: true }, LiveDoc.definition.kind);
            }
        });
    }
    function graphTask(task) {
        if (task.kind === GenerationTask.definition.name)
            followLive(task.conversationId);
        // Task graph nodes omit tool inputs and terminal outcomes. The matching
        // table commit supplies the real call ID and the authoritative outcome.
        if (task.kind !== ToolTask.definition.name && task.state.status !== "completing") {
            transition(String(task.conversationId), taskCall(task.id), task.state.status);
        }
    }
    function graphChanged(call) {
        if (closed || call.kind !== "value")
            return;
        if (!advanced || !call.ops.length || call.ops.some(op => op[0] === "r" || op[1].length < 2)) {
            advanced = true;
            for (const task of Object.values(call.value.tasks))
                graphTask(task);
            return;
        }
        for (const op of call.ops) {
            if (op[0] === "r")
                continue;
            const task = call.value.tasks[String(op[1][1])];
            if (task)
                graphTask(task);
        }
    }
    function committed({ changes, seq }) {
        if (closed)
            return;
        // Pi does not order changes within a publication. Flush the final text
        // and tool results before retiring the corresponding task cursors.
        const failedTools = new Set();
        for (const change of changes) {
            if (change.type === "document" && change.kind === "change" && change.record.kind === MuxSeatsDocToken.definition.kind)
                roster = change.value;
            if (change.type !== "task" || change.value.kind !== ToolTask.definition.name)
                continue;
            const task = change.value;
            const input = task.input;
            if (input.kind === "nested" && task.state.status !== "terminal" && !nested.has(task.id)) {
                const conversationId = String(task.conversationId);
                nested.set(task.id, { conversationId, toolCallId: input.call.id });
                const parent = tools.get(conversationId + ":" + input.parentCallId);
                const index = input.parentCallId === "acp:" + input.parent
                    ? acpTurn(conversationId, taskCall(input.parent)).index
                    : parent?.callIndex ?? callIndices.get(conversationId) ?? nextCall(conversationId);
                toolCall(conversationId, index, input.call);
            }
        }
        for (const change of changes) {
            if (change.type === "entry") {
                const entry = change.value;
                // ACP audit records are not model messages or stream cursors.
                if (entry.kind === "rph.acp.event" || entry.kind === "rph.acp.tool_call" || entry.kind === "rph.acp.tool_result")
                    continue;
                const message = entry.model?.[0];
                if (AssistantEntry.is(entry) && message?.role === "assistant") {
                    const source = String(entry.conversationId);
                    const callId = entry.byTaskId !== undefined ? taskCall(entry.byTaskId) : `entry:${entry.id}`;
                    const cursor = text(source, callId, message.content);
                    done(source, callId, cursor);
                    if (message.stopReason !== "aborted" && message.stopReason !== "error") {
                        for (const block of message.content) {
                            if (block.type === "toolCall")
                                toolCall(source, cursor.callIndex, block);
                        }
                    }
                    if (message.stopReason === "error")
                        failure(source, entry.byTaskId ?? entry.id, "model_error", message.errorMessage ?? message.stopReason, true);
                    endTurn(source, callId);
                    const key = source + ":" + callId;
                    const call = calls.get(key);
                    if (call && entry.byTaskId !== undefined)
                        delete call.cursor;
                    else
                        calls.delete(key);
                }
                else if (ToolResultEntry.is(entry) && message?.role === "toolResult") {
                    toolResult(String(entry.conversationId), message.toolCallId, message.toolName, message.isError, message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n"), message.durationMs);
                    if (message.isError && entry.byTaskId)
                        failedTools.add(entry.byTaskId);
                }
            }
            else if (change.type === "document" || change.type === "document.copy") {
                const { record } = change;
                const id = change.conversationId ?? rootId;
                if (record.kind === LiveDoc.definition.kind && change.type === "document" && change.kind === "change") {
                    const live = change.value;
                    if (!mounts.get(id)?.detach)
                        progress(id, live);
                    const failed = live.runFailure;
                    if (failed && failed.reason !== "aborted" && failed.reason !== "reset")
                        failure(String(id), failed.taskId, failed.reason, failed.detail ?? failed.reason, failed.reason !== "orphaned");
                    if (live.run)
                        followLive(id);
                    else
                        unmount(id);
                }
                else if (change.type === "document" && change.kind === "change" && record.kind === MuxMessageDocFamily.definition.kind) {
                    const message = change.value;
                    const sender = roster?.seats[message.fromSeatId]?.conversationId;
                    activity({ kind: "room_message", conversationId: String(sender ?? id), roomId: message.channelId,
                        fromActorId: canonicalizeActorId(message.fromSeatId), bodyPreview: asMessage(message).text,
                        ...(message.toSeatIds && { toActorIds: message.toSeatIds.map(canonicalizeActorId) }) }, `document:${record.id}`);
                }
                else if (change.type === "document" && change.kind === "change" && record.kind === NestedCallDoc.definition.kind) {
                    const { taskId, result } = change.value;
                    const owner = taskId && nested.get(taskId);
                    if (owner && result) {
                        const { conversationId, toolCallId } = owner;
                        const call = tools.get(conversationId + ":" + toolCallId);
                        if (call)
                            toolResult(conversationId, toolCallId, call.toolName, result.isError, typeof result.structuredOutput === "string" ? result.structuredOutput :
                                JSON.stringify(result.structuredOutput ?? result.diagnostics), result.durationMs);
                    }
                }
                else if (structural.has(record.kind)) {
                    const value = change.type === "document" && change.kind === "change" ? change.value : undefined;
                    emit({ sourceId: String(id), callId: `document:${record.id}`, kind: "structural",
                        data: { kind: record.kind, documentId: record.id, seq,
                            operation: change.type === "document" ? change.kind : "copy",
                            ...(record.key !== undefined && { key: record.key }),
                            ...(typeof value?.revision === "number" && { revision: value.revision }) } });
                }
            }
        }
        for (const change of changes) {
            if (change.type !== "task")
                continue;
            const task = change.value;
            const state = task.state;
            const input = task.kind === ToolTask.definition.name ? task.input : undefined;
            const callId = input ? input.kind === "nested" ? input.call.id : input.callId : taskCall(task.id);
            if (state.status === "completing")
                continue;
            const status = state.status !== "terminal" ? state.status
                : state.outcome.status === "completed" && failedTools.has(task.id) ? "failed" : outcome(state.outcome.status);
            const source = String(task.conversationId);
            if (state.status === "terminal") {
                nested.delete(task.id);
                if (task.kind === GenerationTask.definition.name)
                    endTurn(source, callId);
                done(source, callId, calls.get(source + ":" + callId)?.cursor);
                const result = state.outcome;
                const call = input && tools.get(source + ":" + callId);
                if (call && result.status !== "completed")
                    toolResult(source, callId, call.toolName, true, result.error?.message ?? result.reason ?? result.status);
                if (result.status !== "completed" && result.status !== "aborted")
                    failure(source, task.id, result.status, result.error?.message ?? result.reason ?? result.status, result.status !== "orphaned");
            }
            transition(source, callId, status);
        }
    }
    let detachGraph;
    let detachCommits;
    function close() {
        if (closed)
            return;
        closed = true;
        detachCommits?.();
        detachGraph?.();
        for (const id of mounts.keys())
            unmount(id);
        unassigned.clear();
        calls.clear();
        sourceSeq.clear();
        callIndices.clear();
        tools.clear();
        acpTurns.clear();
        nested.clear();
        failures.clear();
        actorRing.length = ring.length = 0;
    }
    let advanced = false;
    const ready = reserve(true).then(async () => {
        if (closed)
            return;
        roster = await harness.snapshot(MuxSeatsDocToken, "roster", BACKGROUND_CONTEXT);
        if (closed)
            return;
        detachCommits = harness.observeCommits({ advance: committed, end: close }).detach;
        const graph = await harness.observeTaskGraph({ advance: graphChanged, end: close }, BACKGROUND_CONTEXT);
        if (closed)
            return graph.detach();
        detachGraph = graph.detach;
        if (!advanced) {
            advanced = true;
            for (const task of Object.values(graph.value.tasks))
                graphTask(task);
        }
    }).catch(error => {
        close();
        throw error;
    });
    return { headEventSeq, emit, emitActorEvent, readEvents, readActorEvents, close, ready };
}
//# sourceMappingURL=event-stream.js.map