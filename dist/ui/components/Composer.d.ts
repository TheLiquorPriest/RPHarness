import { type ChatProps } from "../hooks/useClient.ts";
export declare function GateCards(props: ChatProps): import("preact").JSX.Element | null;
export declare function Composer({ openContext, drafts, showContextMeter, ...props }: ChatProps & {
    openContext(): void;
    drafts: Map<string, string>;
    showContextMeter?: boolean;
}): import("preact").JSX.Element;
//# sourceMappingURL=Composer.d.ts.map