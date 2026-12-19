import { type ComponentChildren } from "preact";
import { type EntryProvenance, type RphChatMode, type RphChatMountOptions } from "rp-harness/client";
import { type Library } from "../desktop/StudioLayout.tsx";
type Options = RphChatMountOptions<ComponentChildren> & {
    library?: Library;
};
type ChatOptions = Options & {
    title?: string;
    drafts?: Map<string, string>;
    provenance?: Record<string, EntryProvenance>;
};
type StandaloneOptions = {
    wsUrl: string;
    initialSessionId?: string;
    theme?: Options["theme"];
    mode?: RphChatMode;
    slots?: Options["slots"];
};
export declare function RphChat({ client, slots, library, title, drafts, mode, speakerName, models, provenance }: ChatOptions): import("preact").JSX.Element;
export declare function RphStandaloneApp({ wsUrl, initialSessionId, mode, slots }: StandaloneOptions): import("preact").JSX.Element;
export declare function mountRphChat(el: HTMLElement, options: Options): () => void;
export declare function mountStandaloneApp(el: HTMLElement, options: StandaloneOptions): () => void;
export {};
//# sourceMappingURL=app.d.ts.map