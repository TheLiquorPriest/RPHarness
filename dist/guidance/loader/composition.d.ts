import type { HostGuidanceOverlayFile } from "../../contracts/host-types.ts";
import { type Fields } from "../templates/render.ts";
export type GuidanceFile = {
    body: string;
    header: Fields;
    disabled: boolean;
};
export type OverlayFiles = Readonly<Record<string, HostGuidanceOverlayFile>>;
export type OverlayIndex = ReadonlyMap<string, HostGuidanceOverlayFile>;
export declare function spellings(path: string): string[];
export declare function indexOverlay(files: OverlayFiles): OverlayIndex;
export declare const suppressed: GuidanceFile;
export declare function parseEntry(path: string, entry: HostGuidanceOverlayFile, disk?: boolean): {
    header: Fields;
    body: string;
    disabled: boolean;
    enable: boolean;
    append: boolean;
    yaml: boolean;
};
export declare function compose(base: GuidanceFile | undefined, next: ReturnType<typeof parseEntry>): GuidanceFile;
export declare function serialize(file: GuidanceFile, yaml: boolean): string;
//# sourceMappingURL=composition.d.ts.map