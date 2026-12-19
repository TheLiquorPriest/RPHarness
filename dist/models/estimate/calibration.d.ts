import type { Api, Message, Model, Usage } from "@earendil-works/pi-ai";
import { type CompactionSettings } from "@earendil-works/pi-durable";
export type EstimateOptions = NonNullable<Model<Api>["estimate"]>;
export declare const PI_CHARS_PER_TOKEN = 3.5;
export declare function estimateMessageChars(message: Message, options?: EstimateOptions): number;
export declare function tokens(chars: number, estimate?: EstimateOptions): number;
export declare function createCalibration(initial?: EstimateOptions, weight?: number): {
    estimate: (key: string) => EstimateOptions;
    observe(key: string, messages: readonly Message[], usage: Usage): void;
    policy(settings?: CompactionSettings): CompactionSettings;
};
//# sourceMappingURL=calibration.d.ts.map