// D85. Only the authenticated selector sees the search index. A large source reaches
// the reader as the selected immutable ranges, never as an attached whole file.
import type { Basis, Ref, Span, TrustedScope } from "../contract/evidence";
import type { ReaderSource } from "../contract/tools";
import type { createEvidence } from "./service";
import { bounded, check, digest, key } from "./storage";

export type SelectReader = (question: string, sources: readonly ReaderSource[], signal: AbortSignal) => Promise<readonly ReaderSource[]>;
type Hit = Span & { index: number; field: string; name: string; form: "outline" | "range"; alternative?: Ref };

export interface ReaderSelection {
  recipient: string;
  limits(): { bytes: number; rows: number; scan: number };
  inline(sources: readonly ReaderSource[]): boolean;
  search(question: string, sources: readonly Omit<ReaderSource, "text">[], signal: AbortSignal): Promise<{ basis: Basis; hits: Hit[] }>;
}

export function readerInput(service: ReturnType<typeof createEvidence>, scope: TrustedScope, host: ReaderSelection): SelectReader {
  return async (question, sources, signal) => {
    signal.throwIfAborted();
    const limits = host.limits();
    const effective = service.limits(scope);
    const rows = Math.min(limits.rows, effective.rows);
    const bytes = Math.min(limits.bytes, effective.bytes);
    const scan = Math.min(limits.scan, effective.scan);
    check([rows, bytes, scan].every(n => Number.isSafeInteger(n) && n > 0), "overloaded");
    check(sources.length <= scan, "overloaded");
    const refs = sources.map(({ material }) => {
      check(material, "unknown");
      return material.source;
    });
    const metadata = sources.map(({ name, material }) => ({ name, material }));
    bounded(metadata, bytes);
    const required = sources.flatMap(({ material }) => [material!.source, ...material!.requiredBy ? [material!.requiredBy] : [],
      ...material!.recoveryRef ? [material!.recoveryRef] : []]);
    await service.authorizeSources(scope, host.recipient, required);
    if (host.inline(sources)) {
      bounded(sources, bytes);
      check(sources.every((source, i) => digest(source.text) === refs[i]?.digest), "unknown");
      await service.verify(scope, { scope: scope.path, sources: required, reads: [], contracts: [] });
      check(service.authorized(scope, required), "forbidden");
      return sources;
    }
    const result = await host.search(question, metadata, signal);
    bounded(result, bytes);
    const { hits } = result;
    check(hits.length <= rows && hits.length <= scan, "overloaded");
    const found = new Set(result.basis.sources.map(r => key(r)));
    check(result.basis.reads.length && refs.every(ref => found.has(key(ref))), "unknown");
    for (const hit of hits) {
      if (hit.form === "outline") {
        const source = refs[hit.index];
        check(source && hit.alternative && service.alternative(scope, source, hit.alternative, hit.field, host.recipient), "unknown");
        required.push(hit.alternative);
      } else check(hit.form === "range" && !hit.alternative);
    }
    const basis = { ...result.basis, sources: [...new Map([...required, ...result.basis.sources].map(ref => [key(ref), ref])).values()] };
    await service.authorizeSources(scope, host.recipient, required);
    await service.verify(scope, basis);
    const selected: ReaderSource[] = [];
    let left = bytes;
    const sizes = new Map<string, number>();
    for (const { index, field, name, form, from, to, alternative } of hits) {
      const material = sources[index]?.material;
      check(material && from < to && !!name, "unknown");
      const result = await service.excerpt(scope, alternative ?? material.source, field,
        { from, to, bytes: Math.floor(bytes / hits.length), signal, scan: Math.floor(scan / hits.length) });
      check(result.text !== undefined && result.total !== undefined && result.to === to, result.unavailable ?? "overloaded");
      const identity = key(material.source);
      const used = (sizes.get(identity) ?? 0) + result.text.length;
      if (!alternative) sizes.set(identity, used);
      check(digest(result.text) !== material.source.digest && (form === "outline" ? alternative?.digest === digest(result.text) : used < result.total), "forbidden");
      left -= Buffer.byteLength(result.text) + Buffer.byteLength(name);
      check(left >= 0, "overloaded");
      selected.push({ name, text: result.text, material });
    }
    signal.throwIfAborted();
    await service.authorizeSources(scope, host.recipient, required);
    await service.verify(scope, basis);
    check(service.authorized(scope, required), "forbidden");
    for (const hit of hits) {
      if (hit.alternative) check(service.alternative(scope, refs[hit.index]!, hit.alternative, hit.field, host.recipient), "stale");
    }
    return selected;
  };
}
