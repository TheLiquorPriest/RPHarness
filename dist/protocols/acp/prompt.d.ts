import type { Context } from "@earendil-works/pi-ai";
import { type JsonSchema } from "@earendil-works/pi-schema";
import type { AcpContent } from "../acp-client/protocol.ts";
export declare function actorPrompt(context: Context, replay: boolean): AcpContent[];
export declare class AcpSchemaError extends Error {
    readonly code = "schema_invalid";
    constructor();
}
export declare function structuredTurn(schema: JsonSchema): {
    submit(value: unknown): void;
    output(text: string): unknown;
    repair(): AcpContent[];
};
//# sourceMappingURL=prompt.d.ts.map