import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Watch } from "@earendil-works/chord/watch";
import { defineSignal } from "@earendil-works/pi-durable";
import { bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
export const ApprovalSignal = defineSignal({ name: "rph.approval", version: 1,
    schema: obj({ digest: str(), approved: bool(), callId: opt(str()), expectedRevision: opt(int()),
        decision: opt(oneOf(["approve", "deny", "approve_spend_limit", "end_job"])), nextSpendLimitUsd: opt(num()) }) });
export const QuestionSignal = defineSignal({ name: "rph.question", version: 1,
    schema: obj({ answer: str(), callId: opt(str()), expectedRevision: opt(int()),
        action: opt(oneOf(["pass_empty", "answer"])) }) });
/** Serialize an Error or structured Chord Host.report() object without "[object Object]". */
export function formatChordError(error, depth = 0) {
    if (error instanceof Error) {
        const code = error.code;
        const prefix = typeof code === "string" && code ? `${error.name}[${code}]` : error.name;
        const msg = error.message ? `${prefix}: ${error.message}` : prefix;
        const cause = error.cause;
        return cause !== undefined && depth < 3 ? `${msg} (${formatChordError(cause, depth + 1)})` : msg;
    }
    if (error && typeof error === "object" && !Array.isArray(error)) {
        const rec = error;
        const parts = [];
        if (typeof rec.kind === "string" && rec.kind)
            parts.push(`kind=${rec.kind}`);
        if (typeof rec.reason === "string" && rec.reason)
            parts.push(`reason=${rec.reason}`);
        if (typeof rec.role === "string" && rec.role)
            parts.push(`role=${rec.role}`);
        if (typeof rec.address === "string" && rec.address)
            parts.push(`address=${rec.address}`);
        if (typeof rec.code === "string" && rec.code)
            parts.push(`code=${rec.code}`);
        if (typeof rec.message === "string" && rec.message)
            parts.push(rec.message);
        if ("error" in rec && rec.error !== undefined && depth < 3) {
            parts.push(formatChordError(rec.error, depth + 1));
        }
        if (parts.length)
            return parts.join(" ");
        try {
            return JSON.stringify(error);
        }
        catch {
            return Object.prototype.toString.call(error);
        }
    }
    return String(error);
}
/** Virtual Chord Link multiplexed over a shared V8 IPC channel by channelId. */
export function createMuxLink(sendFrame, notifyClose) {
    const messageListeners = new Set();
    const closeListeners = new Set();
    const queued = [];
    let closed = false;
    const fireClose = () => {
        if (closed)
            return;
        closed = true;
        queued.length = 0;
        for (const fn of [...closeListeners])
            fn();
        closeListeners.clear();
        messageListeners.clear();
    };
    const link = {
        send(bytes) {
            if (closed)
                return;
            try {
                sendFrame(bytes);
            }
            catch {
                fireClose();
            }
        },
        onMessage(listener) {
            if (closed)
                return () => { };
            messageListeners.add(listener);
            if (queued.length) {
                const pending = queued.splice(0, queued.length);
                for (const frame of pending) {
                    if (closed)
                        break;
                    listener(frame);
                }
            }
            return () => { messageListeners.delete(listener); };
        },
        close() {
            if (closed)
                return;
            fireClose();
            notifyClose();
        },
        onClose(listener) {
            if (closed) {
                listener();
                return () => { };
            }
            closeListeners.add(listener);
            return () => { closeListeners.delete(listener); };
        },
    };
    return {
        link,
        deliver(bytes) {
            if (closed)
                return;
            if (!messageListeners.size) {
                queued.push(bytes);
                return;
            }
            for (const fn of [...messageListeners])
                fn(bytes);
        },
        end: fireClose,
    };
}
export class Cell {
    watches = new Set();
    observers = new Set();
    value;
    constructor(initial) { this.value = initial; }
    set(value) {
        this.value = value;
        for (const send of this.observers)
            send(value);
        for (const watch of this.watches) {
            watch.advance({ kind: "value", value, retired: false, ops: [["r", value]] }, BACKGROUND_CONTEXT);
        }
    }
    async watch(ctx) {
        const watch = new Watch(this.value, () => this.watches.delete(watch), () => { });
        this.watches.add(watch);
        if (ctx.abortSignal)
            watch.observeAbort(ctx.abortSignal);
        return watch;
    }
    follow = async (observer) => {
        const send = (value) => observer.advance({
            kind: "value", value, ops: [["r", value]], retired: false,
        }, BACKGROUND_CONTEXT);
        this.observers.add(send);
        return { value: this.value, detach: () => this.observers.delete(send) };
    };
}
//# sourceMappingURL=supervisor.js.map