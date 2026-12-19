import type { Api, Model, UserMessage } from "@earendil-works/pi-ai";
import { type ImageLimits, type PreparedImage } from "@earendil-works/pi-durable/tools";
export type BundledImagesOptions = {
    wasmPath?: string | URL;
    workerPath?: string | URL;
    signal?: AbortSignal;
};
export type ImageRequest = {
    bytes: Uint8Array;
    mimeType: string;
    limits: ImageLimits;
    wasm: string;
};
export declare function createBundledPiImages(options?: BundledImagesOptions): {
    prepare(bytes: Uint8Array, mimeType: string, limits: ImageLimits, signal?: AbortSignal | undefined): Promise<PreparedImage | undefined>;
};
export declare function createRphFitImagesExtension(options?: BundledImagesOptions): {
    name: string;
    namespace?: import("@earendil-works/pi-durable").ToolNamespace;
    namespaces?: readonly import("@earendil-works/pi-durable").ToolNamespace[];
    tools?: readonly import("@earendil-works/pi-durable").ToolRegistration<object, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>[] | undefined;
    sections?: readonly import("@earendil-works/pi-durable").PromptSection<import("@earendil-works/pi-durable").ToolRegistration<object, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>>[] | undefined;
    wraps?: readonly import("@earendil-works/pi-durable").Wrap<import("@earendil-works/pi-durable").ToolRegistration<object, import("pi-multiplex").JsonValue, import("pi-multiplex").JsonValue>>[] | undefined;
    tasks?: readonly import("@earendil-works/pi-durable").AnyTask[];
    fitInput: (content: UserMessage["content"], model?: Model<Api>) => Promise<string | (import("@earendil-works/pi-ai").ImageContent | import("@earendil-works/pi-ai").TextContent)[]>;
    hooks: import("@earendil-works/pi-durable").HookRegistration[];
};
//# sourceMappingURL=processor.d.ts.map