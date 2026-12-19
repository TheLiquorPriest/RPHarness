// CONTRACT-SPEC §§1.2, 5.2. Pi supplies single-root tools. RPH keeps one
// precedence order for prompt overlays, tool descriptions and file operations.
import type { HostGuidanceRoots, LayerLevel } from "../../contracts/host-types.ts";

const layers = ["session", "workspace", "global", "shipped"] as const satisfies readonly LayerLevel[];
const builtins = new Set<string>(layers);

export function fileRootsFor(guidance: HostGuidanceRoots) {
  const roots = new Map<string, string>();
  for (const name of layers) {
    const path = guidance[name];
    if (path) roots.set(name, path);
  }
  for (const [name, path] of Object.entries(guidance.roots ?? {})) {
    if (!name || builtins.has(name) || !path) throw new Error("invalid_guidance_root");
    roots.set(name, path);
  }
  return Object.fromEntries(roots);
}

// Extra roots overlay the built-ins in host declaration order, last wins.
export function layerOrder(roots: Readonly<Record<string, string>>): string[] {
  const extra = Object.keys(roots).filter(name => !builtins.has(name)).reverse();
  return [...extra, ...layers].filter(name => Object.hasOwn(roots, name) && roots[name]);
}
