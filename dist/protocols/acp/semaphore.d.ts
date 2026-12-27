type Release = () => void;
export interface AcpPromptPermit {
    suspend<T>(work: () => Promise<T>, promptSignal?: AbortSignal): Promise<T>;
    release(): void;
}
export declare class AcpPromptSemaphore {
    #private;
    readonly maxConcurrentAcpPrompts: number;
    constructor(maxConcurrentAcpPrompts?: number);
    acquirePrompt(connectionId: string, signal: AbortSignal, limit?: number): Promise<AcpPromptPermit>;
    acquire(connectionId: string, signal?: AbortSignal, limit?: number): Promise<Release>;
}
export {};
//# sourceMappingURL=semaphore.d.ts.map