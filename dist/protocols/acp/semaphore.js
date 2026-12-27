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