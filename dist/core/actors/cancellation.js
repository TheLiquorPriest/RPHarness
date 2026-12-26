// CONTRACT §§2.6,10.5. Pi Durable's scheduler observes abort marks from
// Transaction.setTask and signals invocations after durable publication.
// Harness.abortTask owns a separate commit, so it cannot also fence an epoch,
// withdraw its inbox items and release its task leases in that commit.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, InboxDoc } from "@earendil-works/pi-durable";
import { canonicalizeActorId } from "../../multiplex/adapter/ids.js";
import { Actors } from "./state.js";
export const TaskCancellation = defineDoc({
    kind: "rph.task-cancellation", version: 1, scope: "session",
    initial: () => ({ taskIds: [], reason: "", finishedAt: 0 }), checkpointWhen: () => true,
});
// Walk only indexed live states. A task belongs to its owner task (including
// across a task-owned child conversation), never to a fork's history parent.
export async function cancellationScope(tx, scope) {
    const live = new Map();
    const conversations = new Set();
    for (const status of ["pending", "running", "waiting", "sleeping", "completing"]) {
        let cursor;
        do {
            const page = await tx.scanTasks({ status }, 128, cursor);
            for (const task of page.items) {
                live.set(task.id, task);
                if (task.owner === undefined)
                    conversations.add(task.conversationId);
            }
            cursor = page.next;
        } while (cursor);
    }
    const owners = new Map();
    await Promise.all([...conversations].map(async (id) => {
        const owner = (await tx.conversation(id))?.owner?.taskId;
        if (owner !== undefined)
            owners.set(id, owner);
    }));
    const children = new Map();
    const ids = new Set("roots" in scope ? scope.roots : []);
    for (const task of live.values()) {
        const owner = task.owner ?? owners.get(task.conversationId);
        if (owner !== undefined) {
            const list = children.get(owner) ?? [];
            list.push(task.id);
            children.set(owner, list);
        }
        if ("conversations" in scope ? scope.conversations.has(task.conversationId) :
            task.input && typeof task.input === "object" && "runEpochId" in task.input && task.input.runEpochId === scope.runEpochId)
            ids.add(task.id);
    }
    for (const id of ids)
        for (const child of children.get(id) ?? [])
            ids.add(child);
    return [...live.values()].filter(task => ids.has(task.id));
}
// The pinned Pi transaction primitive handles memo merge, ownership checks
// and scheduler publication. Never mutate a cached task.
function requireTaskWriter(tx) {
    if (!("setTask" in tx) || typeof tx.setTask !== "function")
        throw new Error("transaction_task_write_unavailable");
}
export async function markCancelled(tx, tasks, reason, orphaned = false) {
    if (!tasks.length)
        return;
    requireTaskWriter(tx);
    const receipt = await tx.doc(TaskCancellation);
    receipt.reason = reason;
    receipt.finishedAt = Date.now();
    receipt.taskIds = tasks.map(task => task.id);
    for (const task of tasks) {
        const { abortReason: _, restarts: _restarts, ...record } = task;
        if (orphaned) {
            const { memos: _memos, ...terminal } = record;
            tx.setTask({ ...terminal, abortRequested: true, state: { status: "terminal", outcome: { status: "aborted", reason } } });
        }
        else
            tx.setTask({ ...record, abortRequested: true });
    }
}
export async function drainCancelled(harness, tasks) {
    // An RPC disconnect cannot undo an accepted stop. Pi joins the running
    // invocation and resolves blocked definitions through its orphan protocol.
    await Promise.all(tasks.map(async (id) => {
        await harness.abortTask(id, BACKGROUND_CONTEXT);
        await harness.waitForTask(id, BACKGROUND_CONTEXT);
    }));
}
export async function cutoffActors(harness, input, ctx) {
    const result = await harness.commit(async (tx) => {
        const roster = (await tx.doc(Actors)).byId;
        const conversations = new Set(input.actorIds.map(raw => {
            const actor = roster["actor:" + canonicalizeActorId(raw)];
            if (!actor)
                throw new Error("actor_missing");
            return actor.conversationId;
        }));
        const tasks = await cancellationScope(tx, { conversations });
        const withdrawals = [];
        for (const id of conversations) {
            const inbox = await tx.doc(InboxDoc, id);
            for (const item of inbox.items)
                withdrawals.push(item.id);
            inbox.items.length = 0;
        }
        await markCancelled(tx, tasks, input.reason ?? "actor_cutoff");
        for (const id of withdrawals)
            tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
        return { tasks: tasks.map(task => task.id), submissionsAborted: withdrawals.length };
    }, ctx);
    await drainCancelled(harness, result.tasks);
    return { ok: true, tasksAborted: result.tasks.length, submissionsAborted: result.submissionsAborted };
}
//# sourceMappingURL=cancellation.js.map