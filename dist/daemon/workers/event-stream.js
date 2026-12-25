// CONTRACT §8.8. Pi Durable publishes committed records, the task graph and
// deferred LiveDoc progress. Chord carries the watermark. Neither retains a
// session's ordered cross-source delta history for a reconnecting reader.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ownedSlice } from "@earendil-works/chord/delta";
import { AssistantEntry, defineDoc, GenerationTask, LiveDoc, ToolResultEntry, ToolTask, } from "@earendil-works/pi-durable";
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
    function emit({ at = Date.now(), ...event }) {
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
        const parts = [];
        for (let i = cursor.block; i < blocks.length; i++) {
            const block = blocks[i];
            const value = block.type === "text" ? block.text ?? "" : "";
            if (i !== cursor.block || value.length < cursor.offset)
                cursor.offset = 0;
            if (value.length > cursor.offset)
                parts.push(ownedSlice(value, cursor.offset));
            cursor.block = i;
            cursor.offset = value.length;
        }
        const chunk = safeUtf16Chunk(cursor.carry, parts.join(""));
        cursor.carry = chunk.carry;
        if (call)
            call.cursor = cursor;
        else
            calls.set(key, { cursor });
        if (chunk.emit)
            emit({ sourceId, callId, kind: "delta", text: chunk.emit });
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
            for (const callId of unassigned.get(id))
                transition(source, callId, "aborted");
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
                emit({ kind: "structural", sourceId: String(id), callId: LiveDoc.definition.kind,
                    data: { kind: LiveDoc.definition.kind, error: error instanceof Error ? error.name : "observe_failed" } });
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
            if (change.type === "entry") {
                const entry = change.value;
                const message = entry.model?.[0];
                if (AssistantEntry.is(entry) && message?.role === "assistant") {
                    const source = String(entry.conversationId);
                    const callId = entry.byTaskId !== undefined ? taskCall(entry.byTaskId) : `entry:${entry.id}`;
                    text(source, callId, message.content);
                    const key = source + ":" + callId;
                    const call = calls.get(key);
                    if (call && entry.byTaskId !== undefined)
                        delete call.cursor;
                    else
                        calls.delete(key);
                }
                else if (ToolResultEntry.is(entry) && message?.role === "toolResult" && message.isError && entry.byTaskId) {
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
                    if (live.run)
                        followLive(id);
                    else
                        unmount(id);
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
            transition(String(task.conversationId), callId, status);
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
    }
    let advanced = false;
    const ready = reserve(true).then(async () => {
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
    return { headEventSeq, emit, readEvents, close, ready };
}
//# sourceMappingURL=event-stream.js.map