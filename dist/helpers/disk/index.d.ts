import type { ExecutionEnv, FileChange, FileInfo as PiFileInfo, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";
import { type NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
export type { ExecutionEnv, FileChange, FileSystem, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";
export type { NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
export { FileError } from "@earendil-works/pi-durable/env";
export interface FileInfo extends PiFileInfo {
    dev?: number;
    ino?: number;
}
export declare function machineEnv(options?: {
    cwd?: string;
    watch?: NodeWatchOptions;
}): ExecutionEnv;
export declare function sameFile(a: FileInfo, b: FileInfo): boolean;
export type Looked = {
    is: "file";
    info: FileInfo;
} | {
    is: "folder" | "none" | "link";
};
export interface HostDiskOptions {
    flushFolders: boolean;
}
export interface Turn {
    run<T>(change: () => Promise<T>): Promise<T>;
}
export interface Place {
    turns(paths: readonly string[]): Promise<Turn[]>;
    one<T>(path: string, change: () => Promise<T>): Promise<T>;
}
export interface HostDisk {
    readonly env: ExecutionEnv;
    look(root: string, parts: readonly string[]): Promise<Looked>;
    folderIdentity(path: string): Promise<string | undefined>;
    info(path: string): Promise<FileInfo | undefined>;
    bytes(path: string): Promise<Uint8Array | undefined>;
    opened(path: string): Promise<{
        data: Uint8Array;
        info: FileInfo;
    } | "other" | undefined>;
    text(path: string): Promise<string | undefined>;
    list(folder: string): Promise<FileInfo[] | undefined>;
    folder(path: string, mode?: number): Promise<void>;
    mode(path: string, mode: number): Promise<void>;
    replace(path: string, data: string | Uint8Array, mode?: number): Promise<void>;
    append(path: string, data: string | Uint8Array): Promise<void>;
    remove(path: string, force?: boolean): Promise<void>;
    removeFolder(path: string): Promise<void>;
    one<T>(path: string, change: () => Promise<T>): Promise<T>;
    inOrder<T>(work: (place: Place) => Promise<T>): Promise<T>;
    watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher>;
}
export declare function hostDisk(env: ExecutionEnv, options?: HostDiskOptions): HostDisk;
export type PatternRun = {
    match: {
        index: number;
        text: string;
    } | null;
} | {
    timedOut: true;
};
export declare function runPattern(pattern: RegExp, text: string, ms: number): PatternRun;
//# sourceMappingURL=index.d.ts.map