// Only the local host writes field identities and owns publication. Read
// existing talk and trace fields at their Pi addresses without copying bodies.
import type { EvidenceApi, EvidencePort, JsonObject, Ref, SourceMaterial, TalksApi, TrustedRunScope } from "../contract";
import { get, key, Read } from "../durable/read-index";
import { traceDetail } from "../durable/trace-index";
import { missing } from "../evidence/reads";
import { createEvidence } from "../evidence/service";
import { check, digest, type EvidenceHost } from "../evidence/storage";
import { named, reference, same, validBasis } from "./authority";
import type { LocalHost } from "./local-host";

export function localEvidence(local: LocalHost, talks: () => TalksApi) {
  const { env, limits } = local;
  async function material(s: TrustedRunScope, refs: readonly Ref[]) {
    if (!local.current(s) || refs.length > limits.scan) return;
    const files = [];
    let remaining = limits.inputBytes;
    for (const ref of refs) {
      if (ref.kind !== "file" || !reference(ref, s.path.space) || ref.part || !remaining) return;
      const file = await env.files.readBytes(s.chat === undefined ? { user: s.user } : s, ref.id, { offset: 0, length: remaining });
      if (file.status !== "bytes" || file.kind !== "yours" || file.path !== ref.id || file.size !== file.data.length ||
          file.hash !== ref.rev || file.hash !== ref.digest || file.size > remaining || !local.current(s)) return;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file.data);
      if (digest(text) !== ref.digest) return;
      const source: SourceMaterial = { source: ref, size: file.size, unit: "bytes", mode: "required" };
      files.push({ source, text, name: ref.id });
      remaining -= file.size;
    }
    return files;
  }
  const port: EvidencePort = {
    async resolve(s, refs, recipient) {
      if (!local.current(s) || !named(recipient)) return { status: "forbidden" };
      const found = await material(s, refs);
      return found ? { status: "resolved", sources: found.map(item => item.source) } : { status: "missing" };
    },
    async validate(s, basis) {
      if (!local.current(s) || !validBasis(s, basis)) return { status: "forbidden", cause: "scope" };
      if (basis.reads.length || basis.contracts.length) return { status: "unknown", cause: "basis" };
      return await material(s, basis.sources) ? { status: "current" } : { status: "conflict", changed: basis.sources };
    },
    async publish(s, event) {
      const { generation, sourceStore, id, seq } = event;
      check(local.current(s) && same(s.path, event.scope) && generation === s.generation, "forbidden");
      let duplicate = false;
      await env.store.update({ user: s.user }, "work-" + key(sourceStore, id), prior => {
        check(local.current(s) && (!prior || same(prior, event)), "conflict");
        duplicate = !!prior;
        return prior ?? JSON.parse(JSON.stringify(event)) as JsonObject;
      });
      return { generation, sourceStore, id, seq, status: duplicate ? "duplicate" : "recorded" };
    },
  };
  const host: EvidenceHost = {
    hold: local.hold, store: s => s.grant.digest, port, limits: () => limits,
    cursorKey: local.cursorKey, now: () => env.clock.now(),
    allows(s, access) {
      if (!local.current(s)) return false;
      switch (access.action) {
        case "coverage": return named(access.recipient) && (!access.work.session || access.work.session === s.session);
        case "delivery": return reference(access.delivery.source, s.path.space);
        case "refresh": return access.changed.every(r => reference(r, s.path.space));
        case "inspect": return reference(access.ref, s.path.space);
        case "range": return reference(access.ref, s.path.space) && named(access.field);
        case "record": return !env.durable?.readOnly;
        default: return false;
      }
    },
    current: (s, b) => local.current(s) && validBasis(s, b) && !b.reads.length && !b.contracts.length && !b.sources.length,
    confirms: (s, p) => local.current(s) && "event" in p && same(p.event.scope, s.path) && p.event.generation === s.generation &&
      p.event.sourceStore === s.grant.digest && p.event.audience.includes(s.principal),
    lineage: (s, reader) => local.current(s) && reader === s.principal ?
      [{ session: s.session, author: reader, path: s.path, incarnation: s.generation }] : [],
  };
  const service = createEvidence(host);
  const api: EvidenceApi = { ...service.api,
    async range(s, ref, field, q) {
      if (!local.current(s) || !reference(ref, s.path.space)) return missing(s, ref, field, q, "forbidden");
      const { entryRange } = talks();
      if (ref.kind === "talk" && ref.digest === ref.rev && !ref.part && entryRange &&
          (field === "text" || field === "thinking" || field === "arguments" || field === "answer"))
        return entryRange(s, ref.id, field, ref.rev, q.from, q.to, q);
      if (ref.kind === "trace") {
        if (ref.rev !== ref.digest || ref.part !== undefined || !named(field)) return missing(s, ref, field, q, "forbidden");
        const run = await new Read(local.reads, s, q).run("detail", () => undefined,
          seat => get<string>(seat, key("trace-run", s.grant, ref.id)));
        if (!run) return missing(s, ref, field, q, q.signal?.aborted ? "cancelled" : "unknown");
        const detail = await traceDetail(local.reads, { scope: s, run, generation: s.generation }, ref, field, q);
        return local.current(s) ? detail : missing(s, ref, field, q, "stale");
      }
      return service.api.range(s, ref, field, q);
    },
  };
  return { api, service, host, material };
}
