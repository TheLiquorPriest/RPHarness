import type { HostGuidanceRoots } from "../../contracts/host-types.ts";
import { type TextProvider } from "./guidance-text.ts";
export type FileOptions = {
    roots: Readonly<Record<string, string>>;
    unreached?: readonly (string | ((path: string) => boolean))[];
    allowedTopDirs?: HostGuidanceRoots["allowedTopDirs"];
    text?: TextProvider;
    findLimit?: number;
};
export declare function createLayeredFileTools({ roots, unreached, allowedTopDirs, text, findLimit }: FileOptions): (import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    path: string;
    layer?: string | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue> | import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    glob?: string | undefined;
    limit?: number | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>)[];
//# sourceMappingURL=layered.d.ts.map