import { type ChatProps } from "../hooks/useClient.ts";
export declare function TaskGraphCard({ conversationId, label, ...props }: ChatProps & {
    conversationId: number;
    label?: string;
}): import("preact").JSX.Element;
export declare function TaskGraph({ activeOnly, ...props }: ChatProps & {
    activeOnly?: boolean;
}): import("preact").JSX.Element | null;
export declare function VirtualTranscript({ nested, ...props }: ChatProps & {
    nested?: boolean;
}): import("preact").JSX.Element;
//# sourceMappingURL=VirtualTranscript.d.ts.map