export class AcpPromptSemaphore {
    maxConcurrentAcpPrompts;
    #pools = new Map();
    constructor(maxConcurrentAcpPrompts = 2) {
        this.maxConcurrentAcpPrompts = maxConcurrentAcpPrompts;
        this.#validate(maxConcurrentAcpPrompts);
    }
    #validate(limit) {
        if (!Number.isSafeInteger(limit) || limit < 1)
            throw new RangeError("invalid_acp_concurrency");
    }
    // A prompt can issue several tool and permission requests at once. Only
    // the outermost wait gives up the slot, and the last return rejoins FIFO.
    async acquirePrompt(connectionId, signal, limit) {
        const end = new AbortController();
        const lifetime = AbortSignal.any([signal, end.signal]);
        let held = await this.acquire(connectionId, lifetime, limit);
        let suspended = 0;
        let resuming;
        const finish = () => end.abort();
        const resume = async () => {
            try {
                const release = await this.acquire(connectionId, lifetime, limit);
                // A new wait or teardown can race a queued or just-granted slot.
                if (lifetime.aborted || suspended)
                    release();
                else
                    held = release;
                lifetime.throwIfAborted();
            }
            finally {
                resuming = undefined;
            }
        };
        return {
            async suspend(work, promptSignal) {
                lifetime.throwIfAborted();
                if (++suspended === 1) {
                    held?.();
                    held = undefined;
                }
                try {
                    return await work();
                }
                finally {
                    // The client drains permissions before prompt() returns. Its
                    // cancellation must also interrupt a queue shared with a tool.
                    if (promptSignal?.aborted)
                        finish();
                    if (--suspended === 0 && !lifetime.aborted) {
                        promptSignal?.addEventListener("abort", finish, { once: true });
                        try {
                            await (resuming ??= resume());
                        }
                        finally {
                            promptSignal?.removeEventListener("abort", finish);
                        }
                    }
                }
            },
            release() {
                end.abort();
                held?.();
                held = undefined;
            },
        };
    }
    async acquire(connectionId, signal, limit = this.maxConcurrentAcpPrompts) {
        signal?.throwIfAborted();
        this.#validate(limit);
        const pool = this.#pools.get(connectionId) ?? { inUse: 0, limit, waiting: new Set() };
        pool.limit = limit;
        this.#pools.set(connectionId, pool);
        const waiter = {
            ready: Promise.withResolvers(), signal,
            cancel: () => {
                if (!pool.waiting.delete(waiter))
                    return;
                waiter.ready.reject(signal?.reason);
                this.#drain(connectionId, pool);
            },
        };
        pool.waiting.add(waiter);
        signal?.addEventListener("abort", waiter.cancel, { once: true });
        this.#drain(connectionId, pool);
        return waiter.ready.promise;
    }
    #drain(id, pool) {
        for (const waiter of pool.waiting) {
            if (pool.inUse >= pool.limit)
                break;
            pool.waiting.delete(waiter);
            waiter.signal?.removeEventListener("abort", waiter.cancel);
            pool.inUse++;
            let released = false;
            waiter.ready.resolve(() => {
                if (released)
                    return;
                released = true;
                pool.inUse--;
                this.#drain(id, pool);
            });
        }
        if (!pool.inUse && !pool.waiting.size)
            this.#pools.delete(id);
    }
}
//# sourceMappingURL=semaphore.js.map