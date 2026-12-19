export declare const PGVECTOR_PLATFORMS: {
    readonly "darwin-arm64": {
        readonly library: "vector.dylib";
        readonly sha256: "01dc0c82b633a46b651ca07ef6f46e2ebee35d73bc690163ac58b0514fc3e0d1";
    };
    readonly "darwin-x64": {
        readonly library: "vector.dylib";
    };
    readonly "linux-x64": {
        readonly library: "vector.so";
        readonly sha256: "c19b2990a748acfd11ece70fff7024b52baa1a27e72de3958467a3d97810b044";
        readonly deb: {
            readonly url: string;
            readonly expectedSha256: "b193e61064e9b9d3535c7ab6b12ce0db004418ef2f7e48f8addc61f6c0bad9f7";
        };
    };
    readonly "linux-arm64": {
        readonly library: "vector.so";
        readonly sha256: "069cd51a35f872f1baa4e4cc14e11f37732f92e0c7bad8e95b75358f6316d333";
        readonly deb: {
            readonly url: string;
            readonly expectedSha256: "32585a7231734cc022086c44d94e1f7fe27600596eb32186fa673ed3064453ab";
        };
    };
};
export type PgVectorCompanionSpec = {
    expectedSha256: string;
} & ({
    archive: string;
} | {
    directory: string;
} | {
    url: string;
});
type Platform = keyof typeof PGVECTOR_PLATFORMS;
export interface PgVectorInstallOptions {
    companionSpec?: PgVectorCompanionSpec;
    platform?: Platform;
    /** Pin for RPH_PGVECTOR_ARCHIVE, RPH_PGVECTOR_DIR, or RPH_PGVECTOR_BASE_URL. */
    expectedSha256?: string;
}
export type PgVectorInstallResult = {
    installed: true;
    version: string;
} | {
    installed: false;
    reason: string;
};
export declare function pgVectorCompanionSpec(options?: PgVectorInstallOptions): PgVectorCompanionSpec | undefined;
export declare function pgVectorDirectorySha256(directory: string, platform?: "darwin-arm64" | "darwin-x64" | "linux-arm64" | "linux-x64"): Promise<string>;
export declare function installPgVectorCompanion(pgRoot: string, options?: PgVectorInstallOptions): Promise<PgVectorInstallResult>;
export {};
//# sourceMappingURL=pgvector-bundle.d.ts.map