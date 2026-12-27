// CONTRACT §§5.2, 8.2, 10.3, 11.4. Pi Durable validates each registration
// against one schema. Only its declarations vary with the host's actor role.
import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { HostToolSpec } from "../contracts/host-types.ts";

const projections = new WeakMap<object, NonNullable<HostToolSpec["roleProjections"]>>();

export function attachRoleProjections(tool: ToolRegistration, roleProjections?: HostToolSpec["roleProjections"]) {
  if (roleProjections) projections.set(tool, roleProjections);
  return tool;
}

function slug(role: string) {
  return role.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

export function projectToolForRole<T extends { description: string; parameters: object }>(tool: T, role?: string): T {
  const roles = projections.get(tool);
  if (!roles || !role) return tool;
  const normalized = slug(role);
  const key = Object.hasOwn(roles, role) ? role : Object.keys(roles).find(name => slug(name) === normalized);
  if (key === undefined) return tool;
  const projection = roles[key];
  return { ...tool, description: projection.description ?? tool.description, parameters: projection.inputSchema };
}
