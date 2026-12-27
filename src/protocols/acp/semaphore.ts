// CONTRACT §11.5. Pi schedules tasks, but the external CLI's connection
// quota is shared across independent actor conversations in the worker.
type Release = () => void;
type Waiter = { ready: PromiseWithResolvers<Release>; signal?: AbortSignal; cancel: () => void };
type Pool = { inUse: number; limit: number; waiting: Set<Waiter> };

export class AcpPromptSemaphore {
  readonly #pools = new Map<string, Pool>();

  constructor(readonly maxConcurrentAcpPrompts = 2) {
    this.#validate(maxConcurrentAcpPrompts);
  }

  #validate(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("invalid_acp_concurrency");
  }

  async acquire(connectionId: string, signal?: AbortSignal, limit = this.maxConcurrentAcpPrompts): Promise<Release> {
    signal?.throwIfAborted();
    this.#validate(limit);
    const pool: Pool = this.#pools.get(connectionId) ?? { inUse: 0, limit, waiting: new Set() };
    pool.limit = limit;
    this.#pools.set(connectionId, pool);
    const waiter: Waiter = {
      ready: Promise.withResolvers<Release>(), signal,
      cancel: () => {
        if (!pool.waiting.delete(waiter)) return;
        waiter.ready.reject(signal?.reason);
        this.#drain(connectionId, pool);
      },
    };
    pool.waiting.add(waiter);
    signal?.addEventListener("abort", waiter.cancel, { once: true });
    this.#drain(connectionId, pool);
    return waiter.ready.promise;
  }

  #drain(id: string, pool: Pool) {
    for (const waiter of pool.waiting) {
      if (pool.inUse >= pool.limit) break;
      pool.waiting.delete(waiter);
      waiter.signal?.removeEventListener("abort", waiter.cancel);
      pool.inUse++;
      let released = false;
      waiter.ready.resolve(() => {
        if (released) return;
        released = true;
        pool.inUse--;
        this.#drain(id, pool);
      });
    }
    if (!pool.inUse && !pool.waiting.size) this.#pools.delete(id);
  }
}
