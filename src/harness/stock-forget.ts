// §5.1. Pi owns the decision, the shared command address and removal. Only
// the host can attest the current cast and the original physical writer
// after an interrupted retirement. Neither port is exposed on Harness.
import { realpath, stat } from "node:fs/promises";
import type { Environment, ForgetStandingResult, OwnerScope, SessionsApi, TrustedScope } from "../contract";
import { StandingAdmissions } from "../durable/forget-admission";
import { type Address, pendingStanding, standingCutoff, type Writer } from "../durable/forget-intent";
import { type Refusal, StandingRefusal } from "../durable/forget-standing";
import type { Seat } from "../durable/seat";
import type { Seats } from "../durable/seats";
import type { StandingRecords } from "../durable/standing";
import { lastCut, listedStanding, standingDeletion } from "../sessions/forget";
import type { Standing } from "../standing/standing";
import { commandDigest, digest, inventory, same, sameScope, withAuthority, type Binding } from "./authority";
import { matches } from "./controls/targets";
import { validCommand, validScope } from "./controls/identity";

async function physical(file: string) {
  const [path, { dev, ino }] = await Promise.all([realpath(file), stat(file, { bigint: true })]);
  return digest([path, String(dev), String(ino)]);
}

export function stockForget(env: Environment, seats: Seats, records: StandingRecords, standing: Standing, paired: boolean, closing: () => boolean) {
  const owner = env.owner;
  const port = owner?.retirement;
  const { durable, authority, store } = env;
  const activity = seats.activity!;
  const admissions = new StandingAdmissions();
  const files = new WeakMap<Seat, { file: string; stamp: string }>();
  const unresolved = new Map<string, () => void>();
  const installed = () => !!port && !!owner && owner.retirement === port && owner === env.owner && authority === env.authority &&
    env.durable === durable && !!durable && !durable.readOnly && store === env.store && !closing();
  function pending({ user, chat }: Address, op: string, active: boolean, aliases?: readonly string[]) {
    const id = digest([user, chat, op]);
    if (activity && active && !unresolved.has(id)) {
      const clear = admissions.pending(user, chat, aliases ?? []);
      const release = activity.begin(user, "unresolved");
      unresolved.set(id, () => { clear(); release(); });
    }
    if (!active && unresolved.has(id)) {
      unresolved.get(id)!();
      unresolved.delete(id);
    }
  }
  // The inventory pin protects the held writer. Probe its path at the
  // effect boundaries, never from the synchronous Pi transaction checks.
  async function verifyWriter(seat: Seat) {
    const file = files.get(seat);
    if (!file || file.stamp !== await physical(file.file) || seat.closing) throw new StandingRefusal("unresolved");
  }
  function original(seat: Seat, source: Pick<Writer, "root" | "store">): Writer {
    const file = files.get(seat);
    if (!file || seat.closing) throw new StandingRefusal("unresolved");
    return { root: source.root, store: source.store, physical: file.stamp };
  }

  function service(binding?: Binding) {
    let seat: Seat | undefined;
    const lease = binding?.lease;
    const current = (scope: TrustedScope) => installed() && !!binding && binding.current() &&
      sameScope(binding.lease.scope, scope) && (!seat || !seat.closing);
    return standingDeletion({
      store, readOnly: !!durable?.readOnly, digest: commandDigest, now: () => env.clock.now(),
      reader: seat => seat.standingReader, writer: s => original(s, lease!), verifyWriter,
      scan: () => lease!.limits.scan, activity: ({ user }) => activity.begin(user, "pendingWrites"), pending,
      current,
      owner: {
        async authorize(c, phase) {
          const use = lease?.use;
          return !!binding && !!lease && current(c.scope) && validCommand(c) && use?.kind === "command" &&
            use.action === "forgetStanding" && c.variant.kind === "forgetStanding" && use.target.kind === "session" &&
            use.target.id === c.variant.key && lease.run === c.control.run &&
            await binding.authorize(structuredClone(c), phase) && current(c.scope);
        },
      },
      async hold(scope) {
        const settings = await seats.settingsOf!(scope.user);
        if (!binding || !current(scope)) throw new StandingRefusal("forbidden");
        if (!await seats.stored({ user: scope.user, chat: scope.chat, session: binding.lease.root })) throw new StandingRefusal("none");
        const held = await binding.hold(seats, settings);
        seat = held.seat;
        await verifyWriter(seat);
        return held;
      },
      async resolve(scope, key) {
        const use = lease?.use;
        if (use?.kind === "summary" && current(scope) && use.target.kind === "session" && use.target.id === key)
          return { key, aliases: [], rev: use.target.rev };
      },
      async pin(held, candidate) {
        if (!port || !lease || !current(candidate.scope)) return "forbidden";
        const target = await port.pin(structuredClone(candidate));
        if (!target) return "unresolved";
        let end: (() => void) | undefined;
        try {
          if (!Array.isArray(target.aliases) || target.aliases.length >= lease.limits.scan)
            throw new StandingRefusal("unresolved");
          const { user, chat } = candidate.scope;
          if (!chat) throw new StandingRefusal("forbidden");
          const selected = { key: target.key, aliases: [...target.aliases], rev: target.rev };
          const names = [selected.key, ...selected.aliases];
          end = admissions.enter(user, chat, names, true);
          const writer = original(held, lease);
          const live = owner?.live;
          const activation = live?.activation(candidate.scope);
          const check = (): "ready" | Refusal => {
            if (!current(candidate.scope) || inventory(env, candidate.scope) !== "ready" || !same(original(held, lease), writer)) return "forbidden";
            if (target.key !== selected.key || target.rev !== selected.rev || target.aliases.length !== selected.aliases.length ||
              !same(target.aliases, selected.aliases)) return "stale";
            const now = live?.activation(candidate.scope);
            const head = live?.head();
            if (!activation || !live || owner?.live !== live || activation.signal.aborted ||
              now?.signal !== activation.signal || now.lifetime !== activation.lifetime || !head ||
              !matches(candidate, head) || !Array.isArray(head.members)) return "stale";
            if (head.members.length || head.exhausted) return "at-work";
            const external = target.current();
            if (external !== "ready") return external;
            return standing.retirementState(user, chat, names, lease.limits.scan);
          };
          const ready = check();
          if (ready !== "ready") throw new StandingRefusal(ready);
          return { target: selected, check: async () => check(), current: check, release() { end!(); target.release(); } };
        } catch (error) {
          end?.();
          target.release();
          throw error;
        }
      },
      async invalidate(seat, scope, key, ids) {
        records.invalidate(seat, key, ids);
        standing.retired(scope.user, scope.chat, key);
      },
    });
  }

  seats.missingStandingSource = async (user, chat) => {
    if (await store.get({ user }, lastCut(chat)) !== undefined) throw new StandingRefusal("unresolved");
  };

  async function inspect(seat: Seat, user: string, chat: string) {
    const intent = await pendingStanding(seat).catch(error => {
      activity?.uncertain(user);
      throw error;
    });
    if (!intent) {
      const prior = await store.get({ user }, lastCut(chat));
      if (prior !== undefined) {
        if (!prior || typeof prior !== "object" || Array.isArray(prior) || typeof prior.id !== "string")
          throw new StandingRefusal("unresolved");
        const cutoff = await standingCutoff(seat, prior.id);
        if (!cutoff || !same(prior, cutoff)) throw new StandingRefusal("unresolved");
      }
      return;
    }
    pending({ user, chat }, intent.receipt.op, true, intent.aliases);
    return intent;
  }

  // Invoked inside Seat.open before restart repair, carry or worker resume.
  seats.beforeStandingResume = async (seat, address, file) => {
    if (paired && port) files.set(seat, { file, stamp: await physical(file) });
    const { user, chat } = address;
    if (!chat) throw new StandingRefusal("unresolved");
    const intent = await inspect(seat, user, chat);
    if (!intent) return;
    const op = intent.receipt.op;
    if (!paired || !port || !installed() || intent.user !== user || intent.host !== env.id ||
      intent.writer.physical !== original(seat, intent.writer).physical) throw new StandingRefusal("unresolved");
    const proof = await port.recover(user, chat, op);
    if (!proof) throw new StandingRefusal("unresolved");
    try {
      const current = () => {
        const c = proof.candidate;
        return installed() && proof.current() === true && same(c, intent.candidate) && validCommand(c) &&
          commandDigest(c) === intent.receipt.argsDigest && c.scope.user === user && c.scope.chat === chat &&
          c.scope.host === env.id && c.scope.principal === intent.principal && c.scope.path.space === intent.space &&
          same(original(seat, proof), intent.writer) && inventory(env, c.scope) === "ready";
      };
      await service().recover(seat, { user, chat }, current);
    } finally {
      proof.release();
    }
  };
  if (!paired) return;
  seats.standingAdmissions = admissions;
  seats.checkStandingCopy = async (seat, user, chat) => {
    if (await inspect(seat, user, chat)) throw new StandingRefusal("unresolved");
    if (port && !seat.readOnly) await verifyWriter(seat);
  };
  standing.retirement = {
    admissions,
    async listed(user, chat, keys) {
      const listed = new Set<string>();
      const address = { user, chat, session: keys.length ? records.sessionOf(keys[0]!) : "" };
      if (!await seats.stored(address)) return listed;
      const held = await seats.hold(address, seats.latest);
      try {
        for (const key of keys) if (await listedStanding(held.seat, key)) listed.add(key);
        return listed;
      } finally { held.release(); }
    },
  };

  const incarnation: NonNullable<SessionsApi["incarnation"]> = async (scope, key) => {
    if (!installed() || !validScope(scope)) return undefined;
    try {
      return await withAuthority(env, scope, use => use.kind === "summary" && use.target.kind === "session" &&
        use.target.id === key && use.field === "incarnation", async b => service(b).incarnation(scope, key));
    } catch { return undefined; }
  };
  const forgetStanding: NonNullable<SessionsApi["forgetStanding"]> = async (user, chat, key, expected, control, scope) => {
    const denied = (): ForgetStandingResult => ({ forgot: false, why: "forbidden", receipt: {
      op: control?.op ?? "", requested: "forgetStanding", argsDigest: "", observed: "", generation: scope?.generation ?? "",
      target: key, affected: [], survivors: [], state: "refused", reason: "forbidden",
    } });
    if (!scope || !control || !installed() || !validScope(scope)) return denied();
    let release: (() => void) | undefined;
    try {
      return await withAuthority(env, scope, use => use.kind === "command" && use.action === "forgetStanding" &&
        use.op === control.op && use.target.kind === "session" && use.target.id === key, async b => {
          // Account for owner admission and the original lease's release,
          // including the intervals outside the Pi write hold.
          release = activity.begin(b.lease.scope.user, "uncheckpointed");
          const result = await service(b).forgetStanding(user, chat, key, expected, control, scope);
          if (b.current() && installed()) return result;
          const hidden = denied();
          if (result.receipt.state !== "refused") hidden.receipt.state = "uncertain";
          return hidden;
        });
    } catch { return denied(); }
    finally { release?.(); }
  };
  async function receipt(scope: OwnerScope, op: string) {
    if (!installed() || !validScope(scope)) return;
    try {
      return await withAuthority(env, scope, use => use.kind === "command" && use.action === "forgetStanding" &&
        use.op === op, b => service(b).receipt(scope, op));
    } catch { return undefined; }
  }
  return { incarnation, forgetStanding, receipt };
}
