// Shared per-connection long-429 quota cooldown circuit breaker: when a provider rejects a call
// with HTTP 429 and asks for a reset wait longer than `calls.maxRetryWaitSeconds`, subsequent calls
// on the same `(user, connection.id, credentialFingerprint)` fail fast without hitting the network
// until the cooldown expires (capped at one hour) or credentials change.
import { createHash } from "node:crypto";
import type { Given } from "./call";

/** Upper bound on a per-connection long-429 cooldown window (1 hour). */
export const MAX_COOLDOWN_MS = 3_600_000;

export interface CooldownEntry {
  until: number;
  words: string;
}

/**
 * Fast fingerprint of the resolved credentials (`apiKey` and auth headers) so switching OAuth
 * accounts or API keys on a connection immediately bypasses an old credential's cooldown without
 * retaining raw secrets in memory.
 */
export function credentialFingerprint(signed: Pick<Given, "apiKey" | "headers">): string {
  const parts: string[] = [signed.apiKey ?? ""];
  if (signed.headers !== undefined) {
    const authHeaders = Object.entries(signed.headers)
      .filter(([name]) => /^(?:authorization|x-api-key)$/i.test(name))
      .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()));
    for (const [name, value] of authHeaders) parts.push(`${name.toLowerCase()}:${value}`);
  }
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** Cooldown key for `(user, connectionId, credentialFingerprint)`. */
export function cooldownKeyOf(user: string, connectionId: string, signed: Pick<Given, "apiKey" | "headers">): string {
  return JSON.stringify([user, connectionId, credentialFingerprint(signed)]);
}

/** Shared per-connection long-429 cooldown store, evicting entries automatically once expired. */
export class QuotaCooldowns {
  readonly #active = new Map<string, CooldownEntry>();

  /** Records a cooldown for `key` starting at `now` for `Math.min(askedMs, MAX_COOLDOWN_MS)`. */
  note(key: string, now: number, askedMs: number, words: string): void {
    const duration = Math.min(Math.max(0, askedMs), MAX_COOLDOWN_MS);
    if (duration <= 0) return;
    const until = now + duration;
    const prev = this.#active.get(key);
    if (prev !== undefined && prev.until >= until) return;
    this.#active.set(key, { until, words });
  }

  /** Returns the active cooldown entry while `now < until`, automatically evicting expired entries. */
  active(key: string, now: number): CooldownEntry | undefined {
    const entry = this.#active.get(key);
    if (entry === undefined) return undefined;
    if (now >= entry.until) {
      this.#active.delete(key);
      return undefined;
    }
    return entry;
  }
}
