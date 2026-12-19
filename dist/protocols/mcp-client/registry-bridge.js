import { mcpNamespace } from "@earendil-works/pi-mcp";
// Follow this manager's connections without starting any processes. Discovery,
// a tool call or a resource request opens the approved connection as usual.
export function bindMcpManagerToRegistry(manager, registry, options = {}) {
    const selected = options.servers && new Set(options.servers);
    const installed = new Map();
    function remove(name) {
        const extension = installed.get(name);
        installed.delete(name);
        if (extension && registry.snapshot().extension(name) === extension)
            registry.uninstall(extension);
    }
    function clear() {
        for (const name of installed.keys())
            remove(name);
    }
    try {
        const unsubscribe = manager.subscribeTools((server, tools) => {
            if (selected && !selected.has(server))
                return;
            const name = mcpNamespace(server);
            if (tools === "closed")
                return remove(name);
            const current = registry.snapshot().extension(name);
            if (current && current !== installed.get(name))
                throw new Error("mcp_extension_collision");
            const pending = tools === "connecting";
            const namespace = (pending ? undefined : tools[0]?.namespace) ?? { name, description: server, pending };
            const extension = { name, namespaces: [namespace], tools: pending ? [] : tools };
            installed.set(name, extension);
            registry.install(extension);
        });
        return () => { unsubscribe(); clear(); };
    }
    catch (error) {
        clear();
        throw error;
    }
}
//# sourceMappingURL=registry-bridge.js.map