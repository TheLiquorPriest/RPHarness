import { RemoteCodemodeSandbox, type CodemodeSandboxOptions } from "@earendil-works/pi-codemode";
export type SandboxOptions = Omit<CodemodeSandboxOptions, "tools" | "globals"> & {
    maxInterruptOps?: number;
};
export declare function workerSandbox(options?: SandboxOptions): {
    sandbox: RemoteCodemodeSandbox;
    close(): Promise<void>;
};
//# sourceMappingURL=sandbox.d.ts.map