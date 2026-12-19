export declare function configFingerprint(config: object): string;
export type ConnectionConfig = {
    name: string;
    transport: "stdio" | "http" | "pipe" | "acp";
};
export declare class OwnerGate {
    #private;
    enable(config: ConnectionConfig): string;
    disable(name: string): void;
    revoke(name: string, digest?: string): void;
    enabled(config: ConnectionConfig): boolean;
    require(config: ConnectionConfig): AbortSignal;
}
//# sourceMappingURL=gate.d.ts.map