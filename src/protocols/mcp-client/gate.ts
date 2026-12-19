// PLAN.md §§4.4–4.5. Pi MCP transports run what they receive. Only the host
// knows which exact connection the owner authorized, including ACP programs.
import { createHash } from "node:crypto";

export function configFingerprint(config: object): string {
  const json = JSON.stringify(config, (_, value) => {
    if (typeof value === "function" || typeof value === "symbol" ||
        (typeof value === "number" && !Number.isFinite(value))) throw new Error("invalid_config");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    }
    return value;
  });
  return createHash("sha256").update(json).digest("hex");
}

export type ConnectionConfig = { name: string; transport: "stdio" | "http" | "pipe" | "acp" };

// The host keeps this capability on its owner surface. Loading configuration
// never calls enable. Losing an approval also cancels its existing transports.
export class OwnerGate {
  #approvals = new Map<string, { digest: string; lifetime: AbortController }>();

  enable(config: ConnectionConfig): string {
    const digest = configFingerprint(config);
    if (this.#approvals.get(config.name)?.digest !== digest) {
      this.disable(config.name);
      this.#approvals.set(config.name, { digest, lifetime: new AbortController() });
    }
    return digest;
  }

  disable(name: string) {
    this.revoke(name);
  }

  // A delayed revocation of one approval must not withdraw its replacement.
  revoke(name: string, digest?: string) {
    const approval = this.#approvals.get(name);
    if (digest !== undefined && approval?.digest !== digest) return;
    this.#approvals.delete(name);
    approval?.lifetime.abort();
  }

  enabled(config: ConnectionConfig) {
    const approval = this.#approvals.get(config.name);
    if (!approval) return false;
    if (approval.digest === configFingerprint(config)) return true;
    this.disable(config.name);
    return false;
  }

  require(config: ConnectionConfig): AbortSignal {
    if (!this.enabled(config)) throw new Error("connection_disabled");
    return this.#approvals.get(config.name)!.lifetime.signal;
  }
}
