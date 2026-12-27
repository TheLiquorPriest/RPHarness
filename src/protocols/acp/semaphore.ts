// CONTRACT §11.5. Pi schedules tasks, but the external CLI's connection
// quota is shared across independent actor conversations in the worker.
type Release = () => void;
type Waiter = { ready: PromiseWithResolvers<Release>; signal?: AbortSignal; cancel: () => void };
type Pool = { inUse: number; limit: number; waiting: Set<Waiter> };

export interface AcpPromptPermit {
  suspend<T>(work: () => Promise<T>, promptSignal?: AbortSignal): Promise<T>;
  release(): void;
}

export class AcpPromptSemaphore {
  readonly #pools = new Map<string, Pool>();

  constructor(readonly maxConcurrentAcpPrompts = 2) {
    this.#validate(maxConcurrentAcpPrompts);
  }

  #validate(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("invalid_acp_concurrency");
  }

  // A prompt can issue several tool and permission requests at once. Only
  // the outermost wait gives up the slot, and the last return rejoins FIFO.
  async acquirePrompt(connectionId: string, signal: AbortSignal, limit?: number): Promise<AcpPromptPermit> {
    const end = new AbortController();
    const lifetime = AbortSignal.any([signal, end.signal]);
    let held: Release | undefined = await this.acquire(connectionId, lifetime, limit);
    let suspended = 0;
    let resuming: Promise<void> | undefined;
    const finish = () => end.abort();
    const resume = async () => {
      try {
        const release = await this.acquire(connectionId, lifetime, limit);
        // A new wait or teardown can race a queued or just-granted slot.
        if (lifetime.aborted || suspended) release();
        else held = release;
        lifetime.throwIfAborted();
      } finally {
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
        } finally {
          // The client drains permissions before prompt() returns. Its
          // cancellation must also interrupt a queue shared with a tool.
          if (promptSignal?.aborted) finish();
          if (--suspended === 0 && !lifetime.aborted) {
            promptSignal?.addEventListener("abort", finish, { once: true });
            try { await (resuming ??= resume()); }
            finally { promptSignal?.removeEventListener("abort", finish); }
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
