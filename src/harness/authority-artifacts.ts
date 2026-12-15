// §5.contracts. Project the producer's held grant onto the Pi reader and
// writer. This view, including staged refs, dies with one operation.
import type { Tx } from "@earendil-works/pi-durable";
import type { ArtifactRight, AuthorityUse, Definition, EffectIntent, Environment, Receipt, Ref, WorkRef } from "../contract";
import { bookAt } from "../artifacts/bindings";
import { validateRevision } from "../artifacts/content";
import { definitionRef, fits, hash, matches, type Library, type Registry } from "../artifacts/declarations";
import { allowed, disclosed } from "../artifacts/disclosure";
import { artifactRef, type Authority, Context, marks, type Options, permitted, requireThat, type WindowBridge } from "../artifacts/store";
import { workflowOverlay } from "../files/effective-workflows";
import { effectiveWorkflow, workflowRef } from "../files/workflows";
import { type Binding, named, reference, same, validBasis } from "./authority";

export interface ArtifactHooks {
  windows?(binding: Binding, hold: Options["hold"]): (WindowBridge & { visible?(ref: Ref): boolean }) | undefined;
  confirmed?(binding: Binding, intent: EffectIntent, receipt: Receipt, tx: Tx): Promise<boolean>;
}

type Action = Extract<AuthorityUse, { kind: "artifact" }>["action"];
export function artifactTarget(space: string, generation: string, action: Action, args: unknown[], role?: string): Ref {
  const values = args.slice();
  if (["list", "history", "diff", "attestations", "bindings", "read"].includes(action)) {
    const { cursor, signal, ...request } = values.pop() as Record<string, unknown>;
    values.push(request);
  }
  return { space, kind: "artifact-call", id: action, rev: generation, digest: hash([action, ...values]),
    ...(role !== undefined && { part: role }) };
}

async function declarations(env: Environment, binding: Binding, registry: Registry) {
  const { scope, basis, limits } = binding.lease;
  const { space } = scope.path;
  const files = basis.contracts.filter(r => r.kind === "workflow");
  const overlay = await workflowOverlay(scope, {
    files: env.files, limits, workflowRef,
    visible: f => files.some(r => r.id === f.name && r.digest === hash({ path: f.path, level: f.level, hash: r.rev })),
  });
  const entries = overlay.workflows();
  requireThat(entries.length === files.length && files.every(r => same(overlay.source(r.id), r)), "stale");
  const definitions = new Map<string, Definition>();
  const catalog = new Map<string, { origin: Ref; definition: Definition }>();
  const library: Library = {
    lookup: (name, version) => catalog.get(name + "@" + version),
    scope: name => name === "work" ? !("root" in binding.lease.origin) :
      (Object.hasOwn(scope.path, name) && named(scope.path[name as keyof typeof scope.path])) ||
      basis.contracts.some(r => r.kind === "scope" && r.id === name && r.digest === hash([scope.path, name, r.rev])),
    predicate: field => registry.predicates.includes(field) && field.endsWith("Count") ? "number" : undefined,
  };
  // Collect only independently resolved declarations. Conflicting publishers
  // cannot choose a winner via traversal order.
  for (const entry of entries) {
    const r = effectiveWorkflow(space, entry, registry, { ...library, lookup: () => undefined }, limits).resolution;
    if (r.status !== "resolved") continue;
    for (const [name, definition] of Object.entries(r.effective.definitions)) {
      const key = name + "@" + definition.version;
      const prior = catalog.get(key);
      requireThat(!prior || same(prior.definition, definition), "changed_definition");
      if (!prior) catalog.set(key, { origin: r.source, definition });
    }
  }
  for (const entry of entries) {
    const r = effectiveWorkflow(space, entry, registry, library, limits).resolution;
    if (r.status !== "resolved") continue;
    for (const [name, d] of Object.entries(r.effective.definitions))
      definitions.set(hash(definitionRef(r.origins[name]!, name, d)), d);
  }
  return { overlay, definitions, library };
}

// A count is never a host-supplied scalar. Compare the producer's held
// selection and ordered identities with the actual current Pi documents.
async function membership(ctx: Context, work: WorkRef, rev: string, checkpoint: string) {
  const book = await bookAt(ctx, work, rev);
  const candidates = book?.rows.filter(row => row.use?.when);
  if (!candidates || candidates.length !== 1) return;
  const row = candidates[0]!;
  if (row.state !== "bound" || !row.use.when || !same(row.scope, ctx.s.path)) return;
  const { artifact: ref, use } = row;
  const head = await allowed(ctx, ref.id);
  if (head.rev !== ref.rev || !permitted(ctx, head, ref.id, "interpret")) return;
  const stored = await disclosed(ctx, ref.id, ref.rev);
  const r = stored.revision;
  const [name] = use.definition.split("@");
  const resolved = book!.resolution;
  const d = resolved.effective.definitions[name!];
  if (!d || !same(d, stored.definition) || !same(artifactRef(r), ref) ||
      !same(definitionRef(resolved.origins[name!]!, name!, d), r.definition) ||
      !same(ctx.auth.definition(r.definition), d) || !ctx.auth.appliesTo(use, work, r) ||
      (use.window && (!stored.window || !ctx.auth.windows?.identified(stored.window, use.window)))) return;
  const repeats = d.parts?.filter(p => p.repeat);
  if (repeats?.length !== 1) return;
  const field = row.use.when.field;
  if (field !== repeats[0]!.key + "Count") return;
  const keys = r.parts.map(p => p.part!).filter(key => matches(repeats[0]!, key));
  if (!keys.length || new Set(keys).size !== keys.length || !same(keys, [...keys].sort())) return;
  const digest = hash([ctx.s.path, work, rev, field, use.id, ref, keys]);
  const role = use.require === "approved" ? use.signer : use.role;
  const witness = hash([ctx.s.path, ref.id, ctx.s.principal, role, ctx.s.grant.rev]);
  if (digest !== checkpoint && hash([digest, witness]) !== checkpoint) return;
  await validateRevision(ctx, stored, (await ctx.get(marks, ref.id, ref.rev))?.lock?.proof);
  if ((await allowed(ctx, ref.id)).rev !== ref.rev || !(await bookAt(ctx, work, rev))) return;
  return { count: { value: keys.length, proof: { space: ref.space, kind: "predicate", id: field, rev, digest } },
    witness: digest === checkpoint ? undefined : witness };
}

export async function artifactAuthority(env: Environment, binding: Binding, options: Options, hooks: ArtifactHooks,
  checkRev?: string) {
  const { lease, current } = binding;
  const { scope, basis, origin, use, checkpoint } = lease;
  const { path, principal } = scope;
  const ordinary = () => use.kind !== "recover" && current();
  const registry = ordinary() ? await options.port.registry(scope) : undefined;
  const files = registry && await declarations(env, binding, registry);
  const windows = hooks.windows?.(binding, options.hold);
  const proofs = [...basis.sources, ...basis.contracts, ...basis.reads.flatMap(p => [p.collection, p.query, p.visibility])];
  const evidence = new Set(proofs.map(r => hash(r)));
  const pinned = (ref: Ref) => evidence.has(hash(ref));
  const work = (w: WorkRef) => ordinary() && !("root" in origin) && same(w, origin) && w.attempt === path.attempt;
  const action = use.kind === "artifact" ? use.action : undefined;
  const ids = new Set<string>();
  let fact: Awaited<ReturnType<typeof membership>>;
  function entitled(id: string, who: string, role: string) {
    if (who !== principal || !ids.has(id)) return false;
    if (use.kind === "artifact") return use.target.part === role;
    if (use.kind !== "effect") return false;
    const witness = hash([path, id, who, role, scope.grant.rev]);
    return witness === fact?.witness || checkpoint === hash([origin, use.bindingRev, witness]);
  }
  function included(id: string, right: ArtifactRight) {
    if (right === "read" || right === "interpret" || right === action) return true;
    if ((action === "check" || use.kind === "effect") && ["lock", "write", "sign"].includes(right))
      return registry?.roles.some(role => entitled(id, principal, role));
    return (right === "bind" && action === "rebind") || (right === "lock" && action === "amend") ||
      (right === "write" && ["create", "revise", "amend"].includes(action ?? ""));
  }
  const auth: Authority = {
    workflow: name => ordinary() ? files?.overlay.workflow(name) : undefined,
    workflows: () => ordinary() && files ? files.overlay.workflows() : [],
    lookup: (name, version) => ordinary() ? files?.library.lookup(name, version) : undefined,
    scope: name => ordinary() && !!files?.library.scope(name),
    predicate: field => ordinary() ? files?.library.predicate(field) : undefined,
    definition: ref => ordinary() ? files?.definitions.get(hash(ref)) : undefined,
    principal: who => ordinary() && (who === principal || proofs.some(r => r.kind === "principal" && r.id === who)),
    right(id, who, right) {
      if (!ordinary() || !auth.principal(who) || !named(id)) return false;
      const explicit = proofs.some(r => r.kind === "artifact-right" && r.id === id && r.part === right &&
        r.digest === hash([path, id, who, right, r.rev]));
      if (!explicit && (who !== principal || !included(id, right))) return false;
      ids.add(id);
      return true;
    },
    role(id, who, role) {
      if (!ordinary() || !registry?.roles.includes(role) || !auth.principal(who)) return;
      const proof = proofs.find(r => r.kind === "role" && r.id === id && r.part === role &&
        r.digest === hash([path, id, who, role, r.rev]));
      if (proof) return proof;
      if (!entitled(id, who, role)) return;
      const rev = scope.grant.rev;
      return { space: path.space, kind: "role", id, part: role, rev, digest: hash([path, id, who, role, rev]) };
    },
    visible(ref) {
      if (!ordinary() || !reference(ref, path.space)) return false;
      if (pinned(ref) || (fact && same(fact.count.proof, ref)) || files?.definitions.has(hash(ref)) || windows?.visible?.(ref)) return true;
      if (ref.kind === "binding") return !("root" in origin) && ref.id === hash(origin) && ref.digest === hash([origin, ref.rev]);
      if (ref.kind === "part") return ids.has(ref.id) && named(ref.part) && ref.digest === ref.rev;
      return ids.has(ref.id) && ["artifact", "acl", "attestation"].includes(ref.kind);
    },
    basis(b) {
      if (!ordinary() || !validBasis(scope, b)) return "forbidden";
      if (same(b, basis)) return "current";
      return [...b.contracts, ...b.sources, ...b.reads.flatMap(p => [p.collection, p.query, p.visibility])].every(pinned)
        ? "stale" : "forbidden";
    },
    workPath: w => work(w) ? path : undefined,
    work: (w, op) => work(w) && (op === "read" || (op === "bind" ? action === "bind" || action === "rebind" :
      action === "check" || use.kind === "effect")),
    absent: w => work(w) && (action === "rebind" || action === "bindings") &&
      checkpoint === hash(["absent", path, w]) ? "verified" : "unknown",
    review: (rows, selection) => action === "rebind" && work(selection.work) && pinned(selection.comparison) &&
      (selection.state !== "empty" || pinned(selection.proof)) &&
      (!rows.length ? auth.absent(selection.work) === "verified" : checkpoint === hash([path, rows, selection])),
    appliesTo: (u, w, r) => work(w) && auth.scope(u.scope) && same(path, r.scope) && r.branch === path.branch &&
      r.space === path.space && (!r.origin || same(w, r.origin)),
    predicateValue: (w, field) => work(w) && field === fact?.count.proof.id ? fact.count : undefined,
    checkpoint: (intent, action) => current() && use.kind === "effect" && use.action === action && same(use.intent, intent)
      ? { bindingRev: use.bindingRev, local: use.local } : undefined,
    held: fence => current() && use.kind === "effect" && lease.held(fence),
    async confirmed(intent, receipt, tx) {
      if (!current()) return false;
      if (!tx) return lease.confirmed(intent, receipt) && current();
      return use.kind === "effect" && use.local && same(use.intent, intent) &&
        await hooks.confirmed?.(binding, intent, receipt, tx) === true && current();
    },
    windows,
  };
  const rev = use.kind === "effect" ? use.bindingRev : checkRev;
  if (rev && registry?.predicates.length && !("root" in origin)) {
    const held = await options.hold(scope);
    try {
      const ctx = new Context(options, scope, auth, lease.limits, held.seat);
      fact = await membership(ctx, origin, rev, checkpoint).catch(() => undefined);
    } finally { await held.letGo(); }
  }
  requireThat(current(), "forbidden");
  // The writer needs to recognize its own staged references. A caller
  // cannot present such a shape in a source or a nested ref to gain access.
  function input(value: unknown): boolean {
    if (!value || typeof value !== "object") return true;
    if (Array.isArray(value)) return value.every(input);
    if (reference(value as Ref, path.space)) return pinned(value as Ref);
    return Object.values(value).every(input);
  }
  function validateParts(args: unknown[]) {
    if (!["create", "revise", "amend"].includes(action ?? "")) return;
    const { parts, reasonRef } = args[0] as { parts: unknown; reasonRef?: Ref };
    requireThat(fits(parts, lease.limits) && input(parts) && (!reasonRef || pinned(reasonRef)), "forbidden");
  }
  return { auth, overlay: files?.overlay, validateParts };
}
