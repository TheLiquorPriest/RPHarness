// PLAN §4.3. Observe Pi Durable before submission. One receipt owns the
// generation, progress, tool slots and failure we follow over Chord.
import { RPH_EXEC_EXIT as EXIT } from "rp-harness/client";
import { entryText, liveState, liveText, usageState } from "./view.js";
export async function runOnce(catalog, options, output, signal) {
    const emit = event => {
        if (options.json)
            output.write(JSON.stringify(event) + "\n");
        else if (event.type === "delta")
            output.write(event.text);
        else if (event.type === "done")
            output.write("\n");
        else if (event.type === "approval_required" || event.type === "error")
            output.write(JSON.stringify(event) + "\n");
    };
    const cancel = () => { void catalog.close(); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
        signal.throwIfAborted();
        const id = options.session ?? (await catalog.createSession({ title: options.prompt.slice(0, 64) })).id;
        if (options.session && !await catalog.getSession({ id }))
            throw Error("session_missing");
        const client = await catalog.openSession(id);
        try {
            signal.removeEventListener("abort", cancel);
            emit({ type: "session_started", sessionId: id });
            return await followTurn(client, options.prompt, emit, signal, options.autoApprove ? async () => true : undefined);
        }
        finally {
            await client.close();
        }
    }
    finally {
        signal.removeEventListener("abort", cancel);
    }
}
export async function followTurn(client, prompt, emit, signal, decide) {
    const first = client.getSnapshot();
    let lastEntry = Number(first.view.entries.at(-1)?.id ?? 0);
    let graph;
    let usage = usageState(first);
    let partial = "";
    let answer;
    let receipt;
    let task;
    let aborting;
    const approvals = new Set();
    const tools = new Map();
    const completed = new Set();
    const calls = new Map();
    const settled = Promise.withResolvers();
    let finished = false;
    function finish(code, event) {
        if (finished)
            return;
        if (event)
            emit(event);
        finished = true;
        settled.resolve(code);
    }
    function fail(code, data) {
        finish(EXIT.FAILED, { type: "error", code, data });
    }
    function delta(text) {
        const suffix = text.startsWith(partial) ? text.slice(partial.length) : text;
        if (suffix)
            emit({ type: "delta", text: suffix });
        partial = text;
    }
    function pending(snapshot) {
        for (const approval of snapshot.pendingApprovals) {
            const { taskId, key, digest } = approval;
            const identity = JSON.stringify([taskId, key, digest]);
            if (approvals.has(identity))
                continue;
            approvals.add(identity);
            emit({ type: "approval_required", approval });
            if (!decide)
                return finish(EXIT.PARKED);
            void decide(approval).then(async (approved) => {
                if (finished || signal.aborted)
                    return;
                const { callId, revision } = approval;
                const decision = approved
                    ? (approval.kind === "spend_limit" ? "approve_spend_limit" : "approve")
                    : (approval.kind === "spend_limit" ? "end_job" : "deny");
                const outcome = await client.answerApproval({ taskId, key, callId, expectedRevision: revision, digest, decision });
                if (outcome.status !== "resolved")
                    fail("approval_stale");
            }).catch(() => fail("approval_failed"));
        }
        const question = snapshot.pendingQuestions[0];
        if (question)
            finish(EXIT.PARKED, { type: "error", code: "question_required", data: question });
    }
    function start(id, taskId, tool, args) {
        if (tools.has(id) || completed.has(taskId))
            return;
        tools.set(id, taskId);
        emit({ type: "tool_start", taskId, tool, args: args ?? null });
    }
    function end(id, result) {
        const taskId = tools.get(id);
        if (taskId === undefined)
            return;
        completed.add(taskId);
        tools.delete(id);
        calls.delete(id);
        emit({ type: "tool_end", taskId, result: result ?? null });
    }
    function observe(snapshot) {
        if (finished)
            return;
        if (snapshot.status !== "live")
            return fail("session_disconnected");
        const live = liveState(snapshot);
        const failure = live.runFailure;
        if (failure?.inputs.some(id => id === receipt))
            return fail(failure.reason, failure.detail);
        const previous = task;
        if (live.run?.inputs.some(id => id === receipt))
            task = live.run.taskId;
        if (graph !== snapshot.taskGraph) {
            graph = snapshot.taskGraph;
            emit({ type: "task_graph", graph });
        }
        // A fast generation or tool can commit between two deliveries. Recover
        // the unseen suffix and call/result pair from the same bounded entry window.
        for (const entry of snapshot.view.entries) {
            if (entry.id <= lastEntry)
                continue;
            lastEntry = entry.id;
            if (entry.kind === "pi.assistant" && (entry.byTaskId === task || entry.byTaskId === previous ||
                (task === undefined && !live.run))) {
                const message = entry.model?.find(m => m.role === "assistant");
                if (message?.stopReason === "error" || message?.stopReason === "aborted") {
                    // Pi also appends failed attempts before retrying or compacting.
                    partial = "";
                    continue;
                }
                for (const part of message?.content ?? [])
                    if (part.type === "toolCall")
                        calls.set(part.id, part);
                const text = entryText(entry);
                delta(text);
                partial = "";
                answer = message?.stopReason === "toolUse" && message.content.some(b => b.type === "toolCall")
                    ? undefined : text;
            }
            for (const message of entry.model ?? []) {
                if (message.role !== "toolResult")
                    continue;
                const id = message.toolCallId;
                const call = calls.get(id);
                if (call && entry.byTaskId !== undefined)
                    start(id, entry.byTaskId, call.name, call.arguments);
                end(id, message);
            }
        }
        if (live.run && live.run.taskId === task) {
            const text = liveText(live);
            if (text)
                delta(text);
            for (const slot of [...live.tools ?? [], ...live.nestedTools ?? []]) {
                if (slot.taskId === undefined)
                    continue;
                const id = slot.callId;
                if (slot.status === "done" && !("parentTaskId" in slot))
                    continue;
                start(id, slot.taskId, slot.name, "arguments" in slot ? slot.arguments : calls.get(id)?.arguments);
                if ("parentTaskId" in slot && slot.status === "done")
                    end(id, slot.summary ?? slot.output);
            }
        }
        const next = usageState(snapshot);
        if (next && usage !== next) {
            usage = next;
            emit({ type: "usage", usage });
        }
        pending(snapshot);
        if (!finished && answer !== undefined && (!live.run || live.run.taskId !== task))
            finish(EXIT.DONE, { type: "done", text: answer });
    }
    const early = [];
    const detach = client.subscribe(() => {
        try {
            const next = client.getSnapshot();
            if (receipt === undefined)
                early.push(next);
            else
                observe(next);
        }
        catch (error) {
            settled.reject(error);
        }
    });
    function interrupt() {
        if (finished)
            return;
        if (receipt !== undefined)
            aborting = client.abort({ submissionId: receipt }).catch(() => { });
        fail(signal.reason?.message ?? "interrupted");
    }
    signal.addEventListener("abort", interrupt, { once: true });
    try {
        if (signal.aborted)
            interrupt();
        if (!finished && (first.pendingApprovals.length || first.pendingQuestions.length)) {
            // Reattach to an already parked turn without submitting the prompt again.
            receipt = liveState(first).run?.inputs[0];
            const toolCall = first.view.entries.findLast(entry => entry.kind === "pi.assistant"
                && entry.byTaskId === liveState(first).run?.taskId);
            if (toolCall)
                lastEntry = toolCall.id - 1;
            observe(first);
            if (!finished && receipt === undefined)
                fail("no_active_submission");
        }
        else if (!finished) {
            void client.submit({ text: prompt, whenBusy: "reject" }).then(submission => {
                receipt = submission.id;
                for (const snapshot of early)
                    observe(snapshot);
                early.length = 0;
                observe(client.getSnapshot());
            }).catch(settled.reject);
        }
        return await settled.promise;
    }
    finally {
        finished = true;
        signal.removeEventListener("abort", interrupt);
        detach();
        // Give an acknowledged abort a chance to finish before closing its Chord hold.
        if (aborting) {
            let timer;
            try {
                await Promise.race([aborting, new Promise(resolve => { timer = setTimeout(resolve, 250); })]);
            }
            finally {
                clearTimeout(timer);
            }
        }
    }
}
//# sourceMappingURL=exec.js.map