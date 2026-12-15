// Commit the owner closing, indexed head and operation on the thread's
// writer. The task producing a reply keeps its own lifecycle.
import type { AuthorityLease, CommandReceipt, Control, Environment, OwnerScope, TalkCloseTarget, TalkHead, TalksApi, TrustedRunScope } from "../contract";
import { charge, current, get, key, put, source } from "../durable/read-index";
import type { Seats } from "../durable/seats";
import type { PiSessionStore } from "../durable/session-record";
import { closeIndexedTalk, mirrorHead } from "../durable/talk-index";
import { digest, withAuthority } from "./authority";
import { candidateOf, scopeOf, spaceOf, validCommand } from "./controls/identity";

type Scope = OwnerScope & TrustedRunScope;
type Saved = { custody: string; receipt: CommandReceipt; mirror?: TalkHead };

export function talkOwner({ scope, root, store, catalog }: AuthorityLease) {
  return key(scope.principal, store, root, catalog && [catalog.store, catalog.root, source(catalog.scope)]);
}

function check(value: unknown): asserts value {
  if (!value) throw new Error("forbidden");
}

export function talkClose(env: Environment, seats: Seats, sessions: PiSessionStore, closing: () => boolean):
  Required<Pick<TalksApi, "closeThread" | "closeReceipt">> {
  const { authority, owner, durable } = env;
  const authorize = owner?.authorize;
  const file = durable?.file;
  async function access(scope: Scope, op: string, write?: { control: Control; target: TalkCloseTarget }) {
    const { intent, ...base } = scope;
    const acquire = authority?.acquire;
    check(!closing() && intent?.kind === "command" && intent.space === scope.path.space && intent.id === op);
    return withAuthority(env, scope, use => use.kind === "command" && use.action === "closeTalk" && use.op === op &&
      use.target.kind === "talk" && use.target.id === scope.session && use.target.rev === intent.rev, async binding => {
      const { lease } = binding;
      const { limits, catalog, store, root, actor, origin, basis, checkpoint, use } = lease;
      check(root === scope.session && actor === scope.principal && !lease.agent && lease.run === undefined &&
        (scope.chat !== undefined || catalog) && charge([scope, write], limits.inputBytes) >= 0);
      const target = write ? write.target : { id: scope.session, generation: scope.generation, rev: intent.rev, run: null };
      const control = write ? write.control : { op, expectedRev: intent.rev, epoch: scope.path.epoch,
        ...(scope.path.attempt && { attempt: scope.path.attempt }) };
      const candidate = candidateOf(scope, control, { kind: "closeTalk", target });
      check(validCommand(candidate) && target.id === scope.session && intent.rev === control.expectedRev &&
        intent.digest === digest([base, control, candidate.variant]));
      const guard = () => check(!closing() && binding.current() && env.authority === authority &&
        authority?.acquire === acquire && env.owner === owner &&
        !!authorize && owner?.authorize === authorize && env.durable === durable && !!file && durable?.file === file);
      guard();
      check(await binding.authorize(structuredClone(candidate), "admission"));
      guard();
      const { seat } = await binding.hold(seats, seats.latest);
      const live = () => {
        guard();
        check(seat.kept && !seat.readOnly && !seat.closing);
      };
      live();
      const address = key("talk-close", spaceOf(scope), scope.principal, op);
      const custody = digest([store, root, actor, origin, basis, checkpoint, use, catalog ?? null]);
      const verify = (saved: Saved) => {
        live();
        check(saved.custody === custody && saved.receipt.argsDigest === candidate.argsDigest &&
          saved.receipt.op === op && saved.receipt.requested === "closeTalk");
        return saved;
      };
      if (!write) {
        const saved = await get<Saved>(seat, address);
        live();
        return saved && verify(saved).receipt;
      }
      const effect = async () => {
        live();
        check(await binding.authorize(structuredClone(candidate), "effect"));
        live();
      };
      let publish: (() => void) | undefined;
      const saved = await seat.harness.commit(async tx => {
        const old = await current<Saved>(tx, address);
        if (old) return verify(old);
        await effect();
        const at = env.clock.now();
        const closed = await closeIndexedTalk(tx, scope, talkOwner(lease), target, sessions, at,
          { ...limits, ingestBytes: limits.documentBytes });
        const receipt: CommandReceipt = {
          op, requested: "closeTalk", argsDigest: candidate.argsDigest, observed: target.rev, generation: target.generation,
          target: target.id, affected: closed ? [target.id] : [], survivors: [],
          ...(!closed ? { state: "refused", reason: "stale" } : catalog ? { state: "pending", event: closed.head.rev } :
            { state: "effective", event: closed.head.rev, effectiveAt: at }),
        };
        const entry: Saved = { custody, receipt, ...(closed && catalog && { mirror: closed.head }) };
        check(charge(entry, limits.documentBytes) >= 0);
        await put(tx, address, entry);
        live();
        publish = closed?.publish;
        return entry;
      }, seat.own);
      live();
      publish?.();
      if (!saved.mirror) return saved.receipt;

      // A second store can fail independently. An exact retry publishes only
      // the original projection. A newer catalog sequence always wins.
      const head = saved.mirror;
      check(catalog && saved.receipt.state === "pending" && head.rev === saved.receipt.event);
      const held = await seats.hold({ user: scope.user, chat: undefined, session: catalog.root }, seats.latest, "step");
      try {
        const other = held.seat;
        const both = () => {
          live();
          check(other !== seat && other.kept && other.chat === undefined && !other.readOnly && !other.closing);
        };
        await other.harness.commit(async tx => {
          await effect();
          both();
          await mirrorHead(tx, catalog.scope, catalog.store, key(store, source(scope)), head);
          both();
        }, other.own);
        both();
        const receipt = await seat.harness.commit(async tx => {
          const previous = await current<Saved>(tx, address);
          check(previous && verify(previous).receipt.event === head.rev);
          if (!previous.mirror) return previous.receipt;
          await effect();
          const done: CommandReceipt = { ...previous.receipt, state: "effective", effectiveAt: env.clock.now() };
          await put(tx, address, { custody, receipt: done });
          both();
          return done;
        }, seat.own);
        both();
        return receipt;
      } finally { await held.letGo(); }
    });
  }
  return {
    async closeThread(scope, control, target) {
      const receipt = await access(scopeOf(scope), control.op, structuredClone({ control, target }));
      check(receipt);
      return receipt;
    },
    closeReceipt(scope, op) { return access(scopeOf(scope), op); },
  };
}
