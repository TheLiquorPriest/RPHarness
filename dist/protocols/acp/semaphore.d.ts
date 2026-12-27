type Release = () => void;
export declare class AcpPromptSemaphore {
    #private;
    readonly maxConcurrentAcpPrompts: number;
    constructor(maxConcurrentAcpPrompts?: number);
    acquire(connectionId: string, signal?: AbortSignal, limit?: number): Promise<Release>;
}
export {};
//# sourceMappingURL=semaphore.d.ts.map