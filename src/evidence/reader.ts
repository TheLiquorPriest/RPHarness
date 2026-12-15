// D85. Only the authenticated selector sees the search index. A large source reaches
// the reader as the selected immutable ranges, never as an attached whole file.
import type { Basis, Span, TrustedScope } from "../contract/evidence";
import type { ReaderSource } from "../contract/tools";
import type { createEvidence } from "./service";
import { check, digest, key } from "./storage";

export type SelectReader = (question: string, sources: readonly ReaderSource[], signal: AbortSignal) => Promise<readonly ReaderSource[]>;
type Hit = Span & { index: number; field: string; name: string; form: "outline" | "range" };

export interface ReaderSelection {
  recipient: string;
  limits(): { bytes: number; rows: number; scan: number };
  inline(sources: readonly ReaderSource[]): boolean;
  search(question: string, sources: readonly Omit<ReaderSource, "text">[], signal: AbortSignal): Promise<{ basis: Basis; hits: Hit[] }>;
}

export function readerInput(service: ReturnType<typeof createEvidence>, scope: TrustedScope, host: ReaderSelection): SelectReader {
  return async (question, sources, signal) => {
    signal.throwIfAborted();
    const { rows, bytes, scan } = host.limits();
    check(sources.length <= scan, "overloaded");
    const refs = sources.map(({ material }) => {
      check(material, "unknown");
      return material.source;
    });
    await service.authorizeSources(scope, host.recipient, refs);
    if (host.inline(sources)) {
      check(sources.every((source, i) => digest(source.text) === refs[i]?.digest), "unknown");
      await service.verify(scope, { scope: scope.path, sources: refs, reads: [], contracts: [] });
      return sources;
    }
    const { basis, hits } = await host.search(question, sources.map(({ name, material }) => ({ name, material })), signal);
    check(hits.length <= rows && hits.length <= scan, "overloaded");
    check(basis.reads.length && refs.every((ref) => basis.sources.some((item) => key(item) === key(ref))), "unknown");
    await service.verify(scope, basis);
    const selected: ReaderSource[] = [];
    let left = bytes;
    const sizes = new Map<string, number>();
    for (const { index, field, name, form, from, to } of hits) {
      const material = sources[index]?.material;
      check(material && from < to && !!name, "unknown");
      const result = await service.api.range(scope, material.source, field, { from, to, bytes: left, signal, scan: Math.floor(scan / hits.length) });
      check(result.text !== undefined && result.total !== undefined && result.to === to, result.unavailable ?? "overloaded");
      const identity = key(material.source, field);
      const used = (sizes.get(identity) ?? 0) + result.text.length;
      sizes.set(identity, used);
      check(digest(result.text) !== material.source.digest && (form === "outline" || used < result.total), "forbidden");
      left -= Buffer.byteLength(result.text) + Buffer.byteLength(name);
      check(left >= 0, "overloaded");
      selected.push({ name, text: result.text, material });
    }
    signal.throwIfAborted();
    await service.authorizeSources(scope, host.recipient, refs);
    await service.verify(scope, basis);
    return selected;
  };
}
