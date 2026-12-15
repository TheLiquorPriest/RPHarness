// §5.revisions. The signed folder enrollment owns the producer and its
// permissions. Pi supplies the invocation. Neither can select the other.
import type { ProducerPort, ProducerRecord } from "../../contract/producer";
import { named, same } from "../../harness/authority";
import type { Operation } from "./authority-fences";
import { check, type FolderEnrollment } from "./authority-scope";

export type FolderProducerEnrollment = FolderEnrollment & {
  producer: ProducerRecord & {
    // Only explicitly enrolled read operations. Writes require the
    // destination's own authorization and transaction attachment.
    reads: readonly string[];
  };
};

export type FolderRangeEnrollment = FolderEnrollment & { field: string };

type Request = Operation & { enrollment?: FolderEnrollment };
export function folderProducer(
  current: () => Request | undefined,
  enter: <T>(request: Request, run: () => Promise<T>) => Promise<T>,
  held: (request: Request) => boolean,
): ProducerPort {
  function source() {
    const ctx = current();
    const record = (ctx?.enrollment as FolderProducerEnrollment | undefined)?.producer;
    if (!ctx?.current() || !record || !ctx.facts.agent || ctx.facts.actor !== ctx.facts.agent.id ||
      ctx.use.kind !== "evidence" || ctx.use.action !== "record") return;
    const { origin, scope, run, limits } = ctx.facts;
    check(origin.assignment && origin.attempt === scope.path.attempt && origin.session === scope.session &&
      origin.run === run && named(record.session) && named(record.role) && Array.isArray(record.reads) &&
      record.reads.length <= limits.scan && record.reads.every(named) && Array.isArray(record.withdrawn) &&
      record.withdrawn.length <= limits.scan && record.withdrawn.every(named) && Array.isArray(record.parts) &&
      record.parts.length <= limits.scan);
    if (ctx.use.target.kind === "talk") check(record.role === "lead" && origin.talk === scope.session &&
      record.session === scope.session && ctx.use.target.id === scope.session && ctx.use.target.rev === run);
    return { ctx, record };
  }

  return {
    capture() {
      const pin = source();
      if (!pin) return;
      return async run => {
        // acquire() still rechecks the grant. A retired grant may only
        // reconcile an existing checkpoint before the holder leaves.
        check(held(pin.ctx));
        return enter(pin.ctx, run);
      };
    },
    field(name) {
      const ctx = current();
      return !!ctx?.current() && named(name) && ctx.use.kind === "evidence" && ctx.use.action === "range" &&
        (ctx.enrollment as FolderRangeEnrollment | undefined)?.field === name;
    },
    record() {
      const record = source()?.record;
      if (!record) return;
      const { session, role, parts, withdrawn, proofs } = record;
      return structuredClone({ session, role, parts, withdrawn, proofs });
    },
    async authorize(call, admission) {
      const pin = source();
      if (!pin || !await pin.ctx.refresh() || !pin.ctx.current()) return;
      const { facts } = pin.ctx;
      if (call.from !== "rph" || call.requiredRight || call.switchable || call.tier !== "read" || call.actions || !pin.record.reads.includes(call.name) ||
        call.permissions || call.permission || call.right || [call.args, call.gateArgs].some(value =>
          value && typeof value === "object" && Object.hasOwn(value, "into"))) return;
      if (admission && (!same(admission.work, facts.origin) || !same(admission.basis, facts.basis) ||
        !same(admission.scope, facts.scope) || admission.op !== call.op || admission.invocation !== call.invocation ||
        admission.parent !== call.parent || admission.intents.length || admission.approvals.length || admission.fences.length)) return;
      return { approvals: [], units: [] };
    },
    async recover(op, index, run) {
      const active = current();
      check(active && named(op) && Number.isSafeInteger(index) && index >= 0);
      if (active.use.kind === "recover") {
        check(active.current() && active.use.op === op && active.use.index === index);
        return run();
      }
      check(held(active) && active.use.kind === "evidence" && active.use.action === "record" &&
        active.facts.agent && active.facts.origin.assignment && active.enrollment &&
        "producer" in active.enrollment && index === 0);
      // The harness resolves the original operation from the held Pi store
      // and checks its complete admission before touching any receipt.
      let live = true;
      const original = () => live && held(active);
      try {
        return await enter({
          facts: active.facts, registry: active.registry, materials: [], use: { kind: "recover", op, index },
          current: original, refresh: async () => original(),
        }, run);
      } finally { live = false; }
    },
  };
}
