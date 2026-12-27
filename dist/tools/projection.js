const projections = new WeakMap();
export function attachRoleProjections(tool, roleProjections) {
    if (roleProjections)
        projections.set(tool, roleProjections);
    return tool;
}
function slug(role) {
    return role.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}
export function projectToolForRole(tool, role) {
    const roles = projections.get(tool);
    if (!roles || !role)
        return tool;
    const normalized = slug(role);
    const key = Object.hasOwn(roles, role) ? role : Object.keys(roles).find(name => slug(name) === normalized);
    if (key === undefined)
        return tool;
    const projection = roles[key];
    return { ...tool, description: projection.description ?? tool.description, parameters: projection.inputSchema };
}
//# sourceMappingURL=projection.js.map