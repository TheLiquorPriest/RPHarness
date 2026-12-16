// Local assignment destinations come from enrolled runners on this very seat.
// Pi persists and resumes the same work tasks and submission reporters as a
// paired host. A destination name alone cannot open or take over a runner.
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Basis, SourceMaterial, TrustedRunScope, WorkAction, WorkLimits } from "../contract";
import type { ExecutorScope } from "../contract/executor";
import { Seat, type SeatOptions } from "../durable/seat";
import { queueAdapter, type QueueFacts } from "../work/pi";
import { attempts, digest, heads, locate, phaseAction, same, type WorkHost } from "../work/records";
import { workTask, type Phase } from "../work/runtime";
import { createWork } from "../work/service";
import { Refusal } from "../work/waits";
import { named, validBasis } from "./authority";
import type { localControls } from "./local-controls";
import type { localEvidence } from "./local-evidence";
import type { LocalHost } from "./local-host";
import { base, workApi } from "./stock-work";

function requireWork(value: unknown): asserts value {
  if (!value) throw new Refusal("forbidden");
}

export function localWork(local: LocalHost, live: ReturnType<typeof localControls>, evidence: ReturnType<typeof localEvidence>) {
  const { env, limits, cursorKey } = local;
  const now = () => env.clock.now();
  const storeOf = (s: TrustedRunScope) => digest([s.host, s.user, s.chat ?? null, s.chat ? null : s.session]);
  const ceiling: WorkLimits = { lifetime: "scoped", rightsLimit: ["read", "write"],
    budgetLimit: { depth: limits.depth, atOnce: limits.pieces } };

  async function build(scope: TrustedRunScope, seat: Seat, action: WorkAction, basis?: Basis, phase?: Phase) {
    const packet = phase?.packet;
    const call = packet && "dispatch" in packet ? packet.dispatch : undefined;
    const actor = call?.executor.executor ?? (packet?.type === "notice" ? packet.notice.recipient : scope.principal);
    const store = storeOf(scope);
    const target = { ...scope.grant, kind: "work", id: actor };
    const lease = { scope, actor, store, limits, use: { kind: "work" as const, action, target },
      origin: phase?.reporting && call ? call.executor.work : { root: scope.grant },
      basis: call?.basis ?? basis ?? { scope: scope.path, sources: [], reads: [], contracts: [] } };
    const current = () => local.current(scope) && !seat.closing && seat.chat === scope.chat;
    const check = () => requireWork(current());
    const binding = { lease, current };
    const member = (id: string) => live.member(scope, id);
    let offered: SourceMaterial[] | undefined;
    const facts: QueueFacts<typeof binding> = {
      async member(_, tx, id) {
        const a = member(id);
        if (!a || a.seat !== seat || !await tx.conversation(a.conversation) || !a.current()) return;
        return { actor: id, scope, conversation: a.conversation, key: a.agent.key ?? id, run: a.run,
          node: String(a.conversation), limits: ceiling, peer: true, owed: false, status: "ready",
          custody: { ...scope.grant, digest: a.checkpoint } };
      },
      async charge(_, tx, route, request) {
        const a = member(route.actor);
        return !!a && a.current() && a.seat === seat && a.conversation === route.conversation &&
          a.checkpoint === route.custody.digest && !request.existing && !await attempts.get(tx, request.submission);
      },
      async acceptance(_, tx, call, to, acceptance) {
        const next = member(to);
        if (next?.scope.principal === to && same(acceptance, next.scope.grant) && next.seat === seat &&
            await tx.conversation(next.conversation) && call.executor.executor !== to) return next.scope;
      },
      async material(_, tx, id, refs) {
        if (member(id)?.seat !== seat) return;
        const items = await evidence.material(scope, refs);
        offered = items?.map(item => item.source);
        return items;
      },
      async speaker(_, tx, id) {
        if (id === scope.principal) return { owner: true };
        const a = member(id);
        if (a?.seat === seat && await tx.conversation(a.conversation)) return { helper: a.agent };
      },
      async notice(_, tx, notice) {
        const { kind, work, rev } = notice.event;
        if (member(notice.recipient)?.seat === seat && await heads.get(tx, work.assignment))
          return JSON.stringify({ kind, work, rev, join: notice.join });
      },
      async queue(_, tx, node) {
        const id = Number(node) as ConversationId;
        if (Number.isSafeInteger(id) && id > 0 && await tx.conversation(id)) return id;
      },
      async pending(_, tx, node, ids) {
        const edges = new Set<string>();
        for (const id of ids) {
          const input = await tx.submission(id);
          if (!input || input.type === "write" || !input.requestId) continue;
          const a = await attempts.get(tx, input.requestId);
          const state = a && await heads.get(tx, a.work.assignment);
          const placement = state && a && locate(state, a.work.piece)?.placement;
          if (placement && placement.node !== node && same(placement.executor, a)) edges.add(placement.node);
        }
        return [...edges];
      },
      evidence: () => ({
        parts: tx => evidence.service.transaction(scope, tx),
        async field(tx, executor, ref, text) {
          requireWork(same(base(executor), scope) && ref.id === executor.submission);
          await evidence.service.transaction(scope, tx).field(ref, "result", text);
        },
        range: (s, ref, q) => evidence.api.range(s, ref, "result", q),
      }),
    };
    const adapter = queueAdapter(binding, seat, facts, now, check, evidence.host.port.resolve, phase);
    const transport = adapter.transport(await adapter.prepare());
    const host: WorkHost = {
      now, cursorKey, limits: { ...limits, activeBytes: limits.documentBytes, rawBytes: limits.documentBytes, rawReads: limits.nodes },
      writer: { store, check, absent: adapter.absent, reporting: !!phase?.reporting },
      hold: local.hold,
      async preflight(s) { return current() && same(s, scope); },
      async caller(s, action, input, tx) {
        if (!current() || !same(base(s), scope)) return null;
        if ("executor" in s && (!tx || !phase?.reporting || !same(await attempts.get(tx, (s as ExecutorScope).submission), s))) return null;
        if (action === "start" && input && typeof input === "object" && "command" in input &&
            !same((input.command as { origin: unknown }).origin, { root: scope.grant })) return null;
        return { checkpoint: phase?.key ?? scope.grant.digest, session: scope.session, node: scope.grant.digest };
      },
      port: {
        async authorize(s, edge) {
          if (!current() || !same(base(s), scope) || !same(edge.origin, { root: scope.grant }) ||
              !validBasis(scope, edge.basis) || !named(edge.target) ||
              edge.recipient && edge.recipient !== scope.principal && !member(edge.recipient))
            return { allowed: false, reason: "forbidden" };
          return { allowed: true, grant: scope.grant, limits: ceiling };
        },
        async resolveRecipient(s, recipient) {
          const a = member(recipient);
          if (!current() || !same(base(s), scope) || recipient !== scope.principal && a?.seat !== seat)
            return { resolved: false, reason: "unavailable" };
          return { resolved: true, recipient, generation: scope.generation, agent: a?.agent };
        },
        checkBasis: (s, b) => evidence.host.port.validate(base(s), b),
        record: (s, event) => evidence.host.port.publish(base(s), event),
      },
      deliver: transport.deliver,
      async admit(tx, dispatch, supervisor) {
        const result = await transport.admit(tx, dispatch, supervisor);
        if (result !== "admitted") return result;
        const { work, executor, submission } = dispatch.executor;
        requireWork(offered && work.conversation);
        const writer = evidence.service.transaction(scope, tx);
        for (const [index, material] of offered.entries()) {
          const part = { ...material, id: digest([submission, index]), request: submission, recipient: executor,
            conversation: work.conversation, form: "whole" as const };
          await writer.observe(work, { ...part, status: "offered" });
          await writer.observe(work, { ...part, status: "admitted" });
        }
        return result;
      },
      reserve: adapter.reserve, transfer: adapter.transfer, stop: adapter.stop,
      dependencies: adapter.dependencies, range: adapter.range,
    };
    return { service: createWork(host), adapter };
  }

  async function open(options: SeatOptions) {
    const { user, chat, owner } = options;
    if (!user || !owner || "file" in options && (options.readOnly || options.ownCopy)) return Seat.open(options);
    const store = digest([env.id, user, chat ?? null, chat ? null : owner.session]);
    return Seat.open({ ...options, work: { user, root: owner.session, owner: local, store,
      task: seat => workTask(limits.retryMs, async (phase, execute) => {
        const state = await seat.harness.commit(tx => heads.get(tx, phase.assignment), seat.own);
        const s = state?.scope;
        requireWork(s && local.current(s) && storeOf(s) === store && state.source === store);
        const action = phaseAction(phase);
        const { service, adapter } = await build(s, seat, action === "record" ? "events" : action, undefined, phase);
        await adapter.withdraw();
        await execute({ engine: service.runtime, admitted: adapter.admitted, finish: tx => adapter.finish(tx, service) });
      }),
    } });
  }
  const work = workApi(async (s, action, run, basis) => {
    requireWork(local.current(s) && (!env.durable?.readOnly ||
      ["list", "read", "details", "check", "events", "result"].includes(action)));
    const held = await local.hold(s);
    try {
      const { service } = await build(s, held.seat, action, basis);
      return await run(service.work);
    } finally { held.release(); }
  });
  return { open, work };
}
