// The local app owns one Pi seat and the effective files visible in its scope.
// The artifact service still checks the document ACL, versions and every binding.
import type { JsonValue, Ref, RunScope, TrustedRunScope, WorkRef } from "../contract";
import type { ContractMount } from "./stock-contract-tools";
import { contractTools, type ContractToolsDeps } from "../tools/artifact";
import { definitionRef, fits, hash, type Registry } from "../artifacts/declarations";
import { artifactApis } from "../artifacts/service";
import { type Authority, Refusal, requireThat, same } from "../artifacts/store";
import { owns } from "../windows/authority";
import { windowBridge } from "../windows/commit";
import { isWindowName } from "../windows/kept";
import { windowPages } from "../windows/pages";
import type { Seat, WindowAuthority, WindowOptions } from "../windows/storage";
import { diagnostic } from "../tools/artifact-results";
import { workflowRef } from "../files/workflows";
import { named, reference, validBasis } from "./authority";
import { declarations } from "./authority-artifacts";
import type { LocalHost } from "./local-host";

const registry: Registry = {
  rev: "local-1", actions: ["reply.release", "draft.accept", "draft.edit", "window.write", "save", "release",
    "phase.play", "table.seat", "beat.dispatch", "beat.resolve"],
  roles: ["author", "owner", "writer", "editor", "reviewer"], predicates: ["beatCount", "memberCount", "pieceCount", "rowCount"],
};

function origin(s: TrustedRunScope): WorkRef {
  return { assignment: s.turn ?? s.session, attempt: s.generation, session: s.session };
}

export function localArtifacts(local: LocalHost) {
  const { env, limits, cursorKey, hold } = local;
  const writable = () => requireThat(!env.durable?.readOnly, "forbidden");
  // This directory serves only the local owner's versioned artifact windows.
  // The artifact writer validates the typed fields and owns the Pi transaction.
  function directory(s: TrustedRunScope, visible: (ref: Ref) => boolean, seat?: Seat): WindowAuthority {
    const current = () => local.current(s) && !seat?.closing;
    const allows = () => current() && !!s.turn && !!s.chat;
    return {
      current, owns: tx => current() && owns(seat, tx), visible,
      resolve(address) {
        const name = "id" in address ? address.id : "name" in address ? address.name : address.artifact;
        if (!allows() || !isWindowName(name) || name === "reply" || name.startsWith("reply/")) return;
        return { id: name, name, artifact: name, state: "active", life: "turn",
          membership: s.grant.digest, access: s.grant.rev };
      },
      initial: () => ({ members: [{ who: s.principal, as: "owner" }], children: [] }),
      allows: (t, right) => allows() && t.membership === s.grant.digest &&
        (right === "read" || !!seat && !seat.readOnly && ["create", "revise", "lock", "amend"].includes(right)),
      references(_, __, value) {
        const refs: Ref[] = [];
        let remaining = limits.nodes;
        function collect(item: JsonValue) {
          requireThat(--remaining >= 0, "unresolved");
          if (!item || typeof item !== "object") return;
          if (reference(item as unknown as Ref, s.path.space)) refs.push(item as unknown as Ref);
          else for (const child of Object.values(item)) collect(child);
        }
        collect(value);
        return refs;
      },
      proof(t, content, proof) {
        const { ref, digest, ...data } = proof;
        const { role, by, artifact, definition } = data;
        const grant = { space: s.path.space, kind: "role", id: t.id, part: role, rev: s.generation,
          digest: hash([s.path, t.id, by, role, s.generation]) };
        return allows() && by === s.principal && t.id === content.id && artifact.id === t.id &&
          data.kind === "lock" && registry.roles.includes(role) && same(s.path, data.scope) &&
          visible(definition) && ref.digest === digest && digest === hash([data, grant, "owner"]);
      },
      pin: () => false, pinOwner: () => { throw new Refusal("forbidden"); },
    };
  }
  const windows: WindowOptions = {
    hold, limits: () => limits, now: () => env.clock.now(), cursorKey,
    async withAuthority(s, mode, run) {
      requireThat(mode === "read" && local.current(s), "forbidden");
      const { overlay, definitions } = await declarations(env, { scope: s, limits }, registry);
      return run(directory(s, ref => reference(ref, s.path.space) && (same(s.grant, ref) ||
        same(overlay.source(ref.id), ref) || definitions.has(hash(ref)))));
    },
  };
  const api = artifactApis({
    hold, cursorKey, limits: () => limits, now: () => env.clock.now(), releaseAction: "reply.release",
    port: { registry: async () => registry },
    async withAuthority(s, mode, run) {
      requireThat(local.current(s), "forbidden");
      if (mode === "write") writable();
      const { library, overlay, definitions } = await declarations(env, { scope: s, limits }, registry);
      const { path, principal, generation: rev } = s;
      const work = (w: WorkRef) => local.current(s) && same(w, origin(s));
      const ids = new Set<string>();
      const auth: Authority = {
        ...library, workflows: overlay.workflows, workflow: overlay.workflow,
        definition: ref => definitions.get(hash(ref)),
        principal: who => local.current(s) && who === principal,
        right(id, who, right) {
          if (!named(id) || !auth.principal(who) || right === "share") return false;
          ids.add(id);
          return true;
        },
        role(id, who, role) {
          if (ids.has(id) && auth.principal(who) && registry.roles.includes(role))
            return { space: path.space, kind: "role", id, part: role, rev, digest: hash([path, id, who, role, rev]) };
        },
        visible(ref) {
          if (!local.current(s) || !reference(ref, path.space)) return false;
          if (same(s.grant, ref) || same(overlay.source(ref.id), ref) || definitions.has(hash(ref))) return true;
          if (ref.kind === "binding") return ref.id === hash(origin(s)) && ref.digest === hash([origin(s), ref.rev]);
          return ids.has(ref.id) && (["artifact", "acl", "attestation", "window", "window-part"].includes(ref.kind) ||
            ref.kind === "part" && named(ref.part) && ref.digest === ref.rev);
        },
        basis: b => validBasis(s, b) && !b.reads.length && [...b.sources, ...b.contracts].every(auth.visible)
          ? "current" : "forbidden",
        workPath: w => work(w) ? path : undefined, work,
        absent: w => work(w) ? "verified" : "unknown",
        review: (_, input) => work(input.work) && same(input.comparison, input.workflow) &&
          (input.state !== "empty" || same(input.proof, input.workflow)),
        appliesTo: (u, w, r) => work(w) && auth.scope(u.scope) && r.space === path.space &&
          same(path, r.scope) && r.branch === path.branch && (!r.origin || same(w, r.origin)),
        predicateValue: (w, u, a, p) => work(w) && ids.has(a.id) && p.kind === "predicate" &&
          p.space === path.space && p.id === u.when?.field && registry.predicates.includes(p.id),
      };
      if (!s.chat || !s.turn) return run(auth);
      const held = await hold(s);
      try {
        auth.windows = windowBridge(windows, s, directory(s, auth.visible, held.seat), code => new Refusal(code));
        return await run(auth);
      } finally { held.release(); }
    },
  }, writable);

  const policy = (name: string) => ({ lane: "artifact", actions: [name] });
  const writes: ContractToolsDeps["policy"] = {
    artifact_create: policy("artifact.create"), artifact_revise: policy("artifact.revise"),
    artifact_lock: policy("artifact.lock"), artifact_amend: policy("artifact.amend"),
    artifact_sign: policy("artifact.sign"), artifact_share: policy("artifact.share"),
    artifact_bind: policy("artifact.bind"), contract_rebind: policy("contract.rebind"),
  };
  const mount: ContractMount = {
    async configured() { requireThat(named(env.id), "forbidden"); },
    window: tool => tool,
    async workflow(ctx, entry, _, choice, phase) {
      if (!Object.hasOwn(entry.header, "contracts")) return;
      if (choice) {
        const scope = local.scope(ctx.scope);
        const work = origin(scope);
        const workflow = workflowRef(scope.path.space, entry);
        const prior = await api.contracts.bindings(scope, work, { limit: 1 });
        requireThat(!prior.unavailable && !ctx.signal.aborted, "unresolved");
        if (prior.bindingRev === null) {
          const resolved = await api.contracts.resolve(scope, workflow);
          requireThat(resolved.status === "resolved" && resolved.effective.uses.length <= limits.scan, "unresolved");
          const [first, ...others] = resolved.effective.uses;
          // Match the ordinary tools' work basis. The immutable workflow and
          // definition digest are checked separately on every bind and use.
          const basis = { scope: scope.path, sources: [], contracts: [], reads: [] };
          const base = { work, workflow, basis, comparison: workflow, contractDigest: resolved.digest };
          const op = hash(["choose", scope, work, workflow]);
          const bound = await api.contracts.rebind(scope, op, null, first
            ? { ...base, state: "declared", requirements: [{ state: "pending", use: first.id },
              ...others.map(({ id }) => ({ state: "pending" as const, use: id }))] }
            : { ...base, state: "empty", proof: workflow });
          requireThat(bound.ok, "unresolved");
        } else requireThat(same(prior.items[0]?.workflow, workflow), "unresolved");
      }
      if (phase) return guard(ctx.scope, [entry.name], "phase." + phase);
    },
    tools(run) {
      return contractTools({
        ...run, host: env.id, policy: writes, definitionRef,
        fits: (s, args) => local.current(s) && fits(args, limits),
        contracts: api.contracts, artifacts: { ...api.artifacts, definitionAt: api.definitionAt },
        async workflowSource(scope, name) {
          requireThat(local.current(scope), "forbidden");
          return (await declarations(env, { scope, limits }, registry)).overlay.source(name);
        },
        async authorize({ admission, tool, args, signal }) {
          const { scope, intents, work } = admission;
          if (!local.current(scope) || signal.aborted || !same(work, origin(scope))) return "forbidden";
          if (Object.hasOwn(writes, tool) && (env.durable?.readOnly ||
              intents[0]?.argsDigest !== hash([tool, args]))) return "forbidden";
          return "authorized";
        },
        async withWriter({ admission, signal }, write) {
          requireThat(local.current(admission.scope) && !signal.aborted, "forbidden");
          return write({ ...api.artifacts, rebind: api.contracts.rebind });
        },
      }).map(({ admission: policy, ...tool }) => ({
        ...tool,
        run(args, ctx) {
          const scope = local.scope(ctx.scope);
          const work = origin(scope);
          const basis = { scope: scope.path, sources: [], contracts: [], reads: [] };
          const invocation = hash([scope, ctx.run, ctx.agent.id, ctx.callId]);
          const op = hash([invocation, tool.name]);
          const intents = policy ? [{ op, index: 0, kind: policy.actions[0]!, actor: scope.principal,
            basis, origin: work, target: tool.name, argsDigest: hash([tool.name, args]) }] : [];
          return tool.run(args, { ...ctx, admission: { scope, work, basis, op, invocation, intents, approvals: [], fences: [] } });
        },
      }));
    },
  };

  async function guard(scope: RunScope, names: string[], action: string) {
    const s = local.scope(scope);
    const work = origin(s);
    const { items, bindingRev, unavailable } = await api.contracts.bindings(s, work, { limit: 1 });
    requireThat(!unavailable, "unresolved");
    const { overlay } = await declarations(env, { scope: s, limits }, registry);
    for (const name of names) {
      const entry = overlay.workflow(name);
      requireThat(entry, "unresolved");
      if (!Object.hasOwn(entry.header, "contracts")) continue;
      const resolved = await api.contracts.resolve(s, overlay.source(name)!);
      requireThat(resolved.status === "resolved", "unresolved");
      if (resolved.effective.uses.some(u => u.before.includes(action)) &&
          (!bindingRev || !same(items[0]?.workflow, resolved.source)))
        return { status: "missing" as const, source: resolved.source, work, action, bindingRev: bindingRev ?? "",
          expected: [], actual: [], owner: null, fixers: [], checkedAt: env.clock.now(),
          missing: [{ field: "selection", code: "missing" as const, remedy: "missing" }] };
    }
    if (bindingRev && registry.actions.includes(action)) {
      const check = await api.contracts.check(s, work, action, bindingRev);
      if (check.status !== "satisfied") return check;
    }
  }
  async function blocked(scope: RunScope, names: string[], action: string) {
    const check = await guard(scope, names, action);
    if (check) return JSON.stringify(diagnostic(check));
  }
  return { ...api, mount, blocked, pages: windowPages(windows) };
}
