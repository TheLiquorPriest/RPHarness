export interface BuildIdentity {
    readonly version: string;
    readonly type: "alpha" | "beta" | "rc" | "stable";
    readonly commit: string;
    readonly tag: string;
    readonly series: string;
    readonly release: string;
    readonly build: string;
}
/** The host verifies the installed tree against commit and independently peels tag to tagCommit. */
export type BuildProvenance = Pick<BuildIdentity, "version" | "type" | "commit" | "tag"> & {
    readonly tagCommit: string;
};
/** Also used before tagging, when no commit can yet be recorded in the package. */
export declare function metadata(root: string, version: string, type: BuildIdentity["type"]): {
    version: string;
    type: "alpha" | "beta" | "rc" | "stable";
    series: string;
    release: string;
    build: string;
};
export declare function installedIdentity(root: string, pin: BuildProvenance): BuildIdentity;
/** Package the verified installation that supplied this contract. Embed only the returned value. */
export declare function buildIdentity(pin: BuildProvenance): BuildIdentity;
//# sourceMappingURL=identity.d.ts.map