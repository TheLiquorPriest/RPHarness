export interface AcpHeadlessOptions {
    connectionId: string;
    rootDir: string;
    binaryPath?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
}
export interface AcpHeadlessLogin {
    loginId: string;
    authorizationUrl: string;
    authUrl: string;
    isolatedProfilePath: string;
    expiresAt: number;
}
export interface AcpAuthStatus {
    signedIn: boolean;
    accountLabel?: string;
    isolatedProfilePath: string;
}
export interface AcpQuotaWindow {
    label: string;
    remainingPercent?: number;
    resetsAt?: string;
    summary: string;
}
export interface AcpQuotaUsage {
    windows: AcpQuotaWindow[];
}
export declare function startAcpHeadlessLogin(input: AcpHeadlessOptions & {
    ttlMs?: number;
}): Promise<AcpHeadlessLogin>;
export declare function cancelAcpHeadlessLogin(loginId: string): Promise<void>;
export declare function completeAcpHeadlessLogin({ loginId, authCode }: {
    loginId: string;
    authCode: string;
}): Promise<AcpAuthStatus>;
export declare function readAcpAuthStatus(options: AcpHeadlessOptions): Promise<AcpAuthStatus>;
export declare function readAcpQuotaUsage(options: AcpHeadlessOptions): Promise<AcpQuotaUsage>;
//# sourceMappingURL=headless.d.ts.map