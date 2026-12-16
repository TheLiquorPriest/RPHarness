// §5.contracts, §5.recovery. One revocable participant per installation.
// Service views capture the actual cursor key only while its store is held.
import { createArtifactService } from "../artifacts/service";
import { type Options, requireThat } from "../artifacts/store";
import type {
  ArtifactsApi, AuthorityUse, ContractFences, ContractsApi, ContractsPort, EffectIntent, Environment,
  TrustedChatScope, TrustedScope,
} from "../contract";
import type { HeldSeat, Seats } from "../durable/seats";
import { folderWriter } from "../hosts/folder/authority";
import { folderReceipt } from "../hosts/folder/authority-receipts";
import { type Binding, named, same, sameScope, withAuthority } from "./authority";
import { artifactAuthority, type ArtifactHooks, artifactTarget } from "./authority-artifacts";

type Service = ReturnType<typeof createArtifactService>;
type View = Awaited<ReturnType<typeof artifactAuthority>> & { options: Options; service: Service; binding: Binding; peer: ContractFences };
type Match = (use: AuthorityUse) => boolean;

function original(op: string, index: number): Match {
  return use => {
    const id = use.kind === "recover" ? use : use.kind === "effect" ? use.intent : undefined;
    return id?.op === op && id.index === index;
  };
}

export function stockArtifacts(env: Environment, seats: Seats, hooks: ArtifactHooks & {
  seated?(binding: Binding, seat: HeldSeat["seat"]): void;
} = {}) {
  const port = env.contracts!;
  const authority = env.authority!;
  const pending = new Set<Promise<unknown>>();
  let closed = false;
  const live = () => !closed && port === env.contracts && authority === env.authority;
  async function hold(binding: Binding, s: TrustedScope) {
    requireThat(sameScope(s, binding.lease.scope) && binding.current(), "forbidden");
    const settings = await seats.settingsOf?.(s.user);
    requireThat(settings, "unresolved");
    const held = await binding.hold(seats, settings);
    hooks.seated?.(binding, held.seat);
    return held;
  }
  async function dispatch<T>(s: TrustedScope, match: Match, run: (view: View) => Promise<T>, checkRev?: string) {
    requireThat(live(), "forbidden");
    const task = withAuthority(env, s, match, async binding => {
      const { lease, current } = binding;
      const { scope, use, limits, cursorKey } = lease;
      const assertScope = (s: TrustedScope) => requireThat(current() && sameScope(scope, s) &&
        env.authority === authority && env.contracts === port, "forbidden");
      // Registry reads can touch the producer's storage. Hold that view
      // outside Pi's writer, rechecking the live lease at every lookup.
      const registry = use.kind === "recover" ? undefined : structuredClone(await port.registry(scope));
      if (use.kind !== "recover") requireThat(registry && named(registry.rev) &&
        [registry.actions, registry.roles, registry.predicates].every(items => Array.isArray(items) &&
          items.length <= limits.scan && items.every(named) && new Set(items).size === items.length), "unresolved");
      let peer!: ContractFences;
      const participant: ContractsPort = {
        connect(handle) { requireThat(!peer); peer = handle; },
        async registry(s) {
          assertScope(s);
          requireThat(registry, "forbidden");
          return registry;
        },
        prepare: (...args) => port.prepare(...args),
        finish: (...args) => port.finish(...args),
        decision: (...args) => port.decision(...args),
      };
      const options: Options = {
        port: participant, now: () => env.clock.now(), releaseAction: "reply.release", cursorKey,
        limits(s) { assertScope(s); return limits; },
        hold: s => hold(binding, s),
        async withAuthority(s, mode, call) {
          assertScope(s);
          requireThat(mode === "recover" || use.kind !== "recover", "forbidden");
          const result = await call(view.auth);
          assertScope(s);
          return result;
        },
      };
      const view = await artifactAuthority(env, binding, options, hooks, checkRev);
      const service = createArtifactService(options);
      try {
        assertScope(s);
        const result = await run({ options, service, binding, peer, ...view });
        if (use.kind !== "recover") requireThat((await env.evidence?.validate(s, lease.basis))?.status === "current", "forbidden");
        assertScope(s);
        return result;
      } finally { service.commits.close(); }
    });
    pending.add(task);
    try { return await task; } finally { pending.delete(task); }
  }
  const peer: ContractFences = {
    async prepare(s, input, action, supplied) {
      const [intent, proof] = structuredClone([input, supplied] as const);
      return dispatch(s, use => use.kind === "effect" ? !use.local && use.action === action &&
        same(use.intent, intent) && use.bindingRev === proof.bindingRev :
        use.kind === "recover" && proof.decision?.state === "aborted" && original(intent.op, intent.index)(use),
      v => v.peer.prepare(s, intent, action, proof));
    },
    decision: (s, op, index) => dispatch(s, original(op, index), v => v.peer.decision(s, op, index)),
    async finish(s, op, index, decision) {
      const copy = structuredClone(decision);
      return dispatch(s, original(op, index), v => v.peer.finish(s, op, index, copy));
    },
  };
  port.connect(peer);
  const writer = folderWriter(authority)?.(
    (scope, op, index) => withAuthority(env, scope, { kind: "recover", op, index },
      binding => folderReceipt(s => hold(binding, s))(scope, op, index)),
    (s, op, index) => dispatch(s, use => use.kind === "recover" && original(op, index)(use),
      v => v.service.commits.recover(s, op, index)),
  );
  // Construction is synchronous. Folder admission observes this same promise
  // and fails closed if a signed record cannot be verified.
  void writer?.ready.catch(() => {});

  function call<A extends unknown[], T>(scope: TrustedScope, action: keyof ArtifactsApi | keyof ContractsApi,
    input: A, run: (view: View, ...args: A) => Promise<T>) {
    // Snapshot everything except cancellation before the first await.
    const args = input.slice() as A;
    if (["list", "history", "diff", "attestations", "bindings", "read"].includes(action)) {
      const { signal, ...query } = args.pop() as { signal?: AbortSignal };
      args.push(query);
      const copy = structuredClone(args);
      if (signal) Object.assign(copy.at(-1)!, { signal });
      return checked(copy);
    }
    return checked(structuredClone(args));
    function checked(values: A) {
      return dispatch(scope, use => use.kind === "artifact" && use.action === action &&
        same(use.target, artifactTarget(scope.path.space, scope.generation, action, values, use.target.part)),
      view => {
        view.validateParts(values);
        return run(view, ...values);
      }, action === "check" ? String(values[2]) : undefined);
    }
  }
  const artifacts: ArtifactsApi = {
    definitionAt: (s, ...a) => call(s, "definitionAt", a, (v, ...p) => v.service.artifacts.definitionAt(s, ...p)),
    list: (s, ...a) => call(s, "list", a, (v, ...p) => v.service.artifacts.list(s, ...p)),
    read: (s, ...a) => call(s, "read", a, (v, ...p) => v.service.artifacts.read(s, ...p)),
    history: (s, ...a) => call(s, "history", a, (v, ...p) => v.service.artifacts.history(s, ...p)),
    diff: (s, ...a) => call(s, "diff", a, (v, ...p) => v.service.artifacts.diff(s, ...p)),
    attestations: (s, ...a) => call(s, "attestations", a, (v, ...p) => v.service.artifacts.attestations(s, ...p)),
    create: (s, ...a) => call(s, "create", a, (v, ...p) => v.service.artifacts.create(s, ...p)),
    revise: (s, ...a) => call(s, "revise", a, (v, ...p) => v.service.artifacts.revise(s, ...p)),
    amend: (s, ...a) => call(s, "amend", a, (v, ...p) => v.service.artifacts.amend(s, ...p)),
    bind: (s, ...a) => call(s, "bind", a, (v, ...p) => v.service.artifacts.bind(s, ...p)),
    lock: (s, ...a) => call(s, "lock", a, (v, ...p) => v.service.artifacts.lock(s, ...p)),
    share: (s, ...a) => call(s, "share", a, (v, ...p) => v.service.artifacts.share(s, ...p)),
    sign: (s, ...a) => call(s, "sign", a, (v, ...p) => v.service.artifacts.sign(s, ...p)),
  };
  const contracts: ContractsApi = {
    resolve: (s, ...a) => call(s, "resolve", a, (v, ...p) => v.service.contracts.resolve(s, ...p)),
    bindings: (s, ...a) => call(s, "bindings", a, (v, ...p) => v.service.contracts.bindings(s, ...p)),
    check: (s, ...a) => call(s, "check", a, (v, ...p) => v.service.contracts.check(s, ...p)),
    rebind: (s, ...a) => call(s, "rebind", a, (v, ...p) => v.service.contracts.rebind(s, ...p)),
  };
  return {
    artifacts, contracts,
    // Enter only an independently granted, argument-bound action. Keep this
    // view alive while the owning destination stages its existing Pi writer.
    action<T>(s: TrustedScope, action: keyof ArtifactsApi | keyof ContractsApi, args: unknown[],
      run: (view: View, seat: HeldSeat["seat"]) => Promise<T>) {
      return call<unknown[], T>(s, action, args, async view => {
        const held = await hold(view.binding, s);
        try { return await run(view, held.seat); }
        finally { await held.letGo(); }
      });
    },
    recover(s: TrustedScope, op: string, index: number, cancel: () => Promise<boolean>) {
      return dispatch(s, use => use.kind === "recover" && original(op, index)(use), async v => {
        const d = await v.service.commits.recover(s, op, index);
        return d?.state === "unresolved" && await cancel() && v.binding.current() ? v.service.commits.abort(s, op, index, "cancel") : d;
      });
    },
    effectiveWorkflows(s: TrustedChatScope) {
      return call(s, "resolve", [], async view => {
        requireThat(s.chat && view.overlay, "forbidden");
        return view.overlay.effectiveWorkflows(view.service.contracts);
      });
    },
    async effect<T>(s: TrustedScope, input: EffectIntent, action: string,
      run: (parts: Pick<View, "binding" | "auth"> & Pick<Service, "commits" | "inTransaction"> &
        { seat: HeldSeat["seat"] }) => Promise<T>) {
      const intent = structuredClone(input);
      return dispatch(s, u => u.kind === "effect" && u.local && u.action === action && same(u.intent, intent),
        async ({ binding, auth, service }) => {
          const held = await hold(binding, s);
          try { return await run({ binding, auth, commits: service.commits, inTransaction: service.inTransaction, seat: held.seat }); }
          finally { await held.letGo(); }
        });
    },
    async close(drain?: () => Promise<void> | undefined) {
      closed = true;
      try {
        if (writer) await Promise.allSettled([writer.ready]);
        await Promise.allSettled([...pending]);
        // The folder writer also owns the admitted talk's grant through parking.
        await drain?.();
      } finally { writer?.close(); }
    },
  };
}
