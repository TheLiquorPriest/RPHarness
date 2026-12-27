export interface AcpIsolatedDirs {
    baseDir: string;
    appDataDir: string;
    geminiDir: string;
}
export declare function ensureAcpIsolatedDirs(rootDir: string, connectionId: string): Promise<AcpIsolatedDirs>;
export declare function buildAcpIsolatedEnv(dirs: AcpIsolatedDirs, overrides?: Record<string, string>): Record<string, string>;
//# sourceMappingURL=isolation.d.ts.map