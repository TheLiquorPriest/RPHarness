import type { HostGuidanceRoots } from "../../contracts/host-types.ts";
import type { HostGuidanceOverlayBridge } from "../../daemon/workers/host-bridge.ts";
import { type TextProvider } from "./guidance-text.ts";
export type FileOptions = {
    roots: Readonly<Record<string, string>>;
    overlay?: Pick<HostGuidanceOverlayBridge, "getFiles" | "isActive">;
    unreached?: readonly (string | ((path: string) => boolean))[];
    allowedTopDirs?: HostGuidanceRoots["allowedTopDirs"];
    text?: TextProvider;
    findLimit?: number;
};
export declare function createLayeredFileTools({ roots, overlay, unreached, allowedTopDirs, text, findLimit }: FileOptions): (import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    path: string;
    layer?: string | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue> | import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    glob?: string | undefined;
    limit?: number | undefined;
}>, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>)[];
//# sourceMappingURL=layered.d.ts.map