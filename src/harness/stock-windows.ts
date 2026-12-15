// §5.contracts and §5.recovery. Construct one private adapter, with a fresh
// directory, grant, store and effective budgets for every independent call.
import type { Tx } from "@earendil-works/pi-durable";
import { Refusal, type WindowBridge } from "../artifacts/store";
import type { AgentRef, AuthorityUse, EffectIntent, Environment, Receipt, Scope, ToolAdmission,
  TrustedChatScope, TrustedScope, WindowRow } from "../contract";
import type { Seats } from "../durable/seats";
import { missing, unavailable } from "../evidence/reads";
import { transact, type Action, type WindowWriter } from "../windows/actions";
import type { WindowReaderDeps } from "../windows/api";
import { owns, windowAuthority, type WindowFacts } from "../windows/authority";
import { commitUnit, confirmed, failure, type WindowUnit } from "../windows/checkpoint";
import { windowBridge } from "../windows/commit";
import { memberOf } from "../windows/kept";
import { ProcessWindows } from "../windows/open";
import { windowPages } from "../windows/pages";
import { projectWindow } from "../windows/project";
import { windowReader } from "../windows/reader";
import { readShared, type WindowRun } from "../windows/shared";
import { access, check, hash, same, Store, type Cut, type Seat, type WindowOptions } from "../windows/storage";
import { reference, sameScope, withAuthority, type Binding } from "./authority";
import type { ControlPorts } from "./controls/ports";
import { matches } from "./controls/targets";

type Tell = NonNullable<ControlPorts["tell"]>;
type Reading = "head" | "page" | "read" | "members" | "project";
type Pages = ReturnType<typeof windowPages>;
export function windowUse(s: TrustedScope, method: Reading, name: string, ...args: unknown[]) {
  const target = { space: s.path.space, kind: "window-call", id: name, rev: s.generation,
    digest: hash([method, name, ...args]) };
  return method === "project" ? { kind: "evidence", action: "publish", target } as const :
    { kind: "detail", target, field: method } as const;
}

export interface WindowProducer extends Pick<WindowReaderDeps, "line" | "earlierTurns"> {
  // All callbacks resolve independently from the current authenticated request.
  scope(scope: Scope, by?: AgentRef): TrustedChatScope;
  facts(binding: Binding): WindowFacts;
  // A detail request can have its own grant after the write lease is released.
  detail(scope: TrustedScope, name: string): TrustedScope;
  enter<T>(scope: TrustedScope, use: AuthorityUse, run: () => Promise<T>): Promise<T>;
  unit<T>(admission: ToolAdmission, action: Action, run: (active: WindowUnit) => Promise<T>): Promise<T>;
  role(scope: Scope, by: AgentRef, name: string): ReturnType<WindowRun["role"]>;
  reply(scope: Scope): ReturnType<WindowRun["reply"]>;
  settled(scope: Scope): Promise<void>;
  // Only immutable projection writes under the exact publication lease.
  projection(binding: Binding): Parameters<typeof projectWindow>[3];
  // Stage only the original command's local delivery, under the existing Tx.
  tell(action: Parameters<Tell>[0], cut: Cut, receipt: Receipt): Promise<boolean>;
}

export function stockWindows(env: Environment, seats: Seats, producer: WindowProducer) {
  let closed = false;
  const legacy = windowReader({ files: env.files, places: s => env.files.places(s),
    line: s => producer.line(s), earlierTurns: producer.earlierTurns?.bind(producer) });
  const resolve = (s: Scope, by?: AgentRef) => {
    const actual = producer.scope(s, by);
    check(!closed && actual.user === s.user && actual.chat === s.chat && actual.session === s.session &&
      actual.turn === s.turn && actual.path.turn === s.turn, "forbidden");
    return actual;
  };
  const old: WindowRun["legacy"] = async (s, name) => {
    check(s.chat && "session" in s && name !== "reply" && !name.startsWith("reply/"), "forbidden");
    return legacy(s as TrustedChatScope, name);
  };
  function bound(binding: Binding, hold?: WindowOptions["hold"], signal?: AbortSignal, seated?: Seat) {
    const { scope, limits, cursorKey } = binding.lease;
    const facts = producer.facts(binding);
    let held = seated;
    const auth = windowAuthority(binding, facts, () => !closed, tx => held ?? facts.seat(tx));
    const options: WindowOptions = {
      now: () => env.clock.now(), cursorKey, limits: () => limits,
      async hold(s) {
        check(auth.current() && sameScope(scope, s), "forbidden");
        if (hold) return hold(s);
        const settings = await seats.settingsOf?.(scope.user);
        check(settings, "forbidden");
        const root = await binding.hold(seats, settings, signal);
        held = root.seat;
        return root;
      },
      async withAuthority(s, mode, run) {
        check(sameScope(scope, s) && auth.current() && mode !== "write", "forbidden");
        return run(auth);
      },
    };
    return { options, auth, facts };
  }
  async function inspect<T>(s: TrustedScope, use: AuthorityUse,
    read: (o: WindowOptions, binding: Binding, facts: WindowFacts) => Promise<T>, signal?: AbortSignal): Promise<T> {
    try {
      check(!closed && !signal?.aborted, signal?.aborted ? "cancelled" : "forbidden");
      return await producer.enter(s, use, () => withAuthority(env, s, use, async binding => {
        const { options, auth, facts } = bound(binding, undefined, signal);
        const value = await read(options, binding, facts);
        check(auth.current(), "forbidden");
        return value;
      }));
    } catch (e) { throw failure(e); }
  }
  const pages: Pages = {
    async head(s, name, q = {}) {
      q = { ...q };
      const { signal, cursor: _, ...args } = q;
      try { return await inspect(s, windowUse(s, "head", name, args), o => windowPages(o).head(s, name, q), signal); }
      catch (e) { return { unavailable: failure(e).code }; }
    },
    async page(s, name, rev, section, q) {
      q = { ...q, ...(q.seqs && { seqs: [...q.seqs] }) };
      const { signal, cursor: _, ...args } = q;
      try {
        return await inspect(s, windowUse(s, "page", name, rev, section, args),
          o => windowPages(o).page(s, name, rev, section, q), signal);
      } catch (e) {
        return { ...unavailable<WindowRow>(s, failure(e).code), asOf: rev, name, revision: rev };
      }
    },
    async range(s, ref, field, q) {
      ref = { ...ref };
      q = { ...q };
      try {
        return await inspect(s, { kind: "evidence", action: "range", target: ref },
          o => windowPages(o).range(s, ref, field, q), q.signal);
      } catch (e) { return missing(s, ref, field, q, failure(e).code); }
    },
  };
  const hooks = {
    windows(binding: Binding, hold: WindowOptions["hold"]): WindowBridge & Pick<WindowFacts, "visible"> {
      const { options, auth } = bound(binding, hold);
      const bridge = windowBridge(options, binding.lease.scope, auth, code => new Refusal(code));
      if (binding.lease.use.kind === "recover") {
        const denied = () => { throw new Refusal("forbidden"); };
        return { ...bridge, write: denied, lock: denied, value: denied, slice: denied, valid: async () => false,
          current: async () => false, visible: () => false, identified: () => false };
      }
      return { ...bridge, visible(ref) {
        if (!["window", "window-part", "window-speech"].includes(ref.kind)) return false;
        const t = auth.resolve({ id: ref.id });
        return !!t?.artifact && t.state === "active" && reference(ref, binding.lease.scope.path.space) && auth.allows(t, "read", ref);
      } };
    },
    async proof(binding: Binding, seat: Seat, intent: EffectIntent, receipt: Receipt, tx: Tx) {
      const { options, auth } = bound(binding, undefined, undefined, seat);
      return confirmed(new Store(options, binding.lease.scope, auth, seat, tx), intent, receipt);
    },
    async confirmed(binding: Binding, intent: EffectIntent, receipt: Receipt, tx: Tx) {
      const { use, scope } = binding.lease;
      if (use.kind !== "effect" || !use.local || !same(use.intent, intent)) return false;
      const { options, auth } = bound(binding);
      return confirmed(new Store(options, scope, auth, undefined, tx), intent, receipt);
    },
  };

  function run(where: Scope): WindowRun {
    const reader = (by?: AgentRef) => resolve(where, by);
    const members = (by: AgentRef) => {
      const s = reader(by);
      return inspect(s, windowUse(s, "members", by.id), (o, binding, facts) => access(o, s, "read", async db => {
        check(same(binding.lease.agent, by), "forbidden");
        const list = [];
        for (const { target: t, members, rights } of facts.entries) {
          if (t.state !== "active" || !rights.includes("read") || !await db.head(t)) continue;
          for (const m of members) db.require(t, "read", { section: "members", ...m });
          list.push({ name: t.name, members, role: members.find(m => m.who === memberOf(by))?.as });
        }
        return list;
      }));
    };
    return {
      reader, legacy: old, role: (by, name) => closed ? undefined : producer.role(where, by, name),
      reply: () => producer.reply(where), settled: () => producer.settled(where),
      writes: async by => (await members(by)).filter(m => m.role === "writer" || m.role === "owner").map(m => m.name),
      ownsMember: async (by, key) => (await members(by)).some(m => m.role === "owner" && m.members.some(v => v.who === "@" + key)),
      inspect(s, name, read, by) {
        const next = producer.detail(s, name);
        check(sameScope({ ...next, grant: s.grant }, s), "forbidden");
        return inspect(next, windowUse(next, "read", name), (o, binding) => {
          check(!by || same(binding.lease.agent, by), "forbidden");
          return access(o, next, "read", read);
        });
      },
      async commit(input, supplied) {
        check(supplied && !closed && !("owner" in input.by), "forbidden");
        const admission = structuredClone(supplied);
        const action = structuredClone(input);
        check(sameScope(reader(input.by), admission.scope), "forbidden");
        let result: Awaited<ReturnType<typeof commitUnit>> | undefined;
        try {
          await producer.unit(admission, action, async active => {
            const { options, auth } = bound(active.binding, undefined, undefined, active.seat);
            result = await commitUnit(active, options, auth, action, admission);
          });
        } catch (e) {
          if (!result) throw failure(e);
          // The lease failed after Pi returned. Withhold delivery on this path.
          return { scope: admission.scope, result, unavailable: true };
        }
        check(result, "forbidden");
        return { scope: admission.scope, result };
      },
    };
  }

  function tell(binding: Binding, seat: Seat): Tell {
    return async action => {
      const { tx, current } = action;
      const { command, candidate, head } = structuredClone({ command: action.command, candidate: action.candidate, head: action.head });
      const { scope, use } = binding.lease;
      if (closed || use.kind !== "command" || use.action !== "tell" || !current() || !owns(seat, tx) ||
        !scope.chat || command.session !== undefined && command.session !== scope.session ||
        command.turn !== undefined && command.turn !== scope.turn || command.to.startsWith("@") ||
        command.to !== head.target || use.target.id !== command.to ||
        !matches(candidate, head) || !same(command, candidate.variant) || !await binding.authorize(candidate, "effect") ||
        !current()) return { state: "refused", reason: "forbidden" };
      const { options, auth } = bound(binding, undefined, undefined, seat);
      const writer: WindowWriter = {
        ...options,
        authorize: async () => current() && auth.current() && same(command, action.command) && same(candidate, action.candidate) && same(head, action.head),
        settle: async (_, __, ___, receipt, cut) => current() &&
          await producer.tell({ tx, current, command, candidate, head }, cut, receipt) && current(),
      };
      await transact(writer, { tx, seat, scope, auth }, { op: candidate.control.op, index: 0, expected: head.rev,
        sources: [], action: { kind: "say", by: { owner: true }, name: command.to, text: command.text } });
      check(current() && auth.current(), "forbidden");
      return { state: "effective", value: "window" };
    };
  }
  return { ...pages, hooks, bound, run, process: new ProcessWindows(run), tell,
    async read(where: Scope, name: string) {
      try {
        const s = resolve(where);
        const next = producer.detail(s, name);
        check(sameScope({ ...next, grant: s.grant }, s), "forbidden");
        return await inspect(next, windowUse(next, "read", name), o => readShared(o, next, name, old));
      } catch { return undefined; }
    },
    project: (s: TrustedChatScope, name: string, revision: string) =>
      inspect(s, windowUse(s, "project", name, revision), (o, binding) =>
        projectWindow(o, s, name, producer.projection(binding), revision)),
    close() { closed = true; },
  };
}
