import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { HostToolSpec } from "../contracts/host-types.ts";
export declare function attachRoleProjections(tool: ToolRegistration, roleProjections?: HostToolSpec["roleProjections"]): ToolRegistration;
export declare function projectToolForRole<T extends {
    description: string;
    parameters: object;
}>(tool: T, role?: string): T;
//# sourceMappingURL=projection.d.ts.map