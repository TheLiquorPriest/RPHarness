export interface AcpIsolatedDirs {
    baseDir: string;
    appDataDir: string;
    geminiDir: string;
}
export declare function ensureAcpIsolatedDirs(rootDir: string, connectionId: string): Promise<AcpIsolatedDirs>;
export declare function buildAcpIsolatedEnv(dirs: AcpIsolatedDirs): {
    PATH: string | undefined;
    LANG: string | undefined;
    TMPDIR: string | undefined;
    HOME: string;
};
//# sourceMappingURL=isolation.d.ts.map