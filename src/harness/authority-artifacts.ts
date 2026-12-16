// §5.contracts. Project the producer's held grant onto the Pi reader and
// writer. This view, including staged refs, dies with one operation.
import type { Tx } from "@earendil-works/pi-durable";
import type { ArtifactRight, AuthorityUse, Definition, EffectIntent, Environment, Receipt, Ref, WorkRef } from "../contract";
import { definitionRef, fits, hash, type Library, type Registry } from "../artifacts/declarations";
import { type Authority, type Options, requireThat, type WindowBridge } from "../artifacts/store";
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

export async function declarations(env: Environment, { scope, basis, limits, origin }: Pick<Binding["lease"], "scope" | "limits"> & Partial<Pick<Binding["lease"], "basis" | "origin">>, registry: Registry) {
  const { space } = scope.path;
  const files = basis?.contracts.filter(r => r.kind === "workflow");
  const overlay = await workflowOverlay(scope, {
    files: env.files, limits, workflowRef,
    visible: f => !files || files.some(r => r.id === f.name && r.digest === hash({ path: f.path, level: f.level, hash: r.rev })),
  });
  const entries = overlay.workflows();
  requireThat(!files || entries.length === files.length && files.every(r => same(overlay.source(r.id), r)), "stale");
  const definitions = new Map<string, Definition>();
  const catalog = new Map<string, { origin: Ref; definition: Definition }>();
  const library: Library = {
    lookup: (name, version) => catalog.get(name + "@" + version),
    scope: name => name === "work" ? !origin || !("root" in origin) :
      (Object.hasOwn(scope.path, name) && named(scope.path[name as keyof typeof scope.path])) ||
      !!basis?.contracts.some(r => r.kind === "scope" && r.id === name && r.digest === hash([scope.path, name, r.rev])),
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

export async function artifactAuthority(env: Environment, binding: Binding, options: Options, hooks: ArtifactHooks,
  checkRev?: string) {
  const { lease, current } = binding;
  const { scope, basis, origin, use, checkpoint } = lease;
  const { path, principal } = scope;
  const ordinary = () => use.kind !== "recover" && current();
  const registry = ordinary() ? await options.port.registry(scope) : undefined;
  const files = registry && await declarations(env, lease, registry);
  const windows = hooks.windows?.(binding, options.hold);
  const proofs = [...basis.sources, ...basis.contracts, ...basis.reads.flatMap(p => [p.collection, p.query, p.visibility])];
  const evidence = new Set(proofs.map(r => hash(r)));
  const pinned = (ref: Ref) => evidence.has(hash(ref));
  const work = (w: WorkRef) => ordinary() && !("root" in origin) && same(w, origin) && w.attempt === path.attempt;
  const action = use.kind === "artifact" ? use.action : undefined;
  const ids = new Set<string>();
  function entitled(id: string, who: string, role: string, predicate?: Ref) {
    if (who !== principal || !ids.has(id)) return false;
    if (use.kind === "artifact") return use.target.part === role;
    if (use.kind !== "effect") return false;
    const witness = hash([path, id, who, role, scope.grant.rev]);
    return predicate ? checkpoint === hash([predicate.digest, witness]) :
      checkpoint === hash([origin, use.bindingRev, witness]);
  }
  function included(id: string, right: ArtifactRight, predicate?: Ref) {
    if (right === "read" || right === "interpret" || right === action) return true;
    if ((action === "check" || use.kind === "effect") && ["lock", "write", "sign"].includes(right))
      return registry?.roles.some(role => entitled(id, principal, role, predicate));
    return (right === "bind" && action === "rebind") || (right === "lock" && action === "amend") ||
      (right === "write" && ["create", "revise", "amend"].includes(action ?? ""));
  }
  const auth: Authority & Required<Pick<Authority, "held" | "confirmed" | "checkpoint">> = {
    workflow: name => ordinary() ? files?.overlay.workflow(name) : undefined,
    workflows: () => ordinary() && files ? files.overlay.workflows() : [],
    lookup: (name, version) => ordinary() ? files?.library.lookup(name, version) : undefined,
    scope: name => ordinary() && !!files?.library.scope(name),
    predicate: field => ordinary() ? files?.library.predicate(field) : undefined,
    definition: ref => ordinary() ? files?.definitions.get(hash(ref)) : undefined,
    principal: who => ordinary() && (who === principal || proofs.some(r => r.kind === "principal" && r.id === who)),
    right(id, who, right, predicate) {
      if (!ordinary() || !auth.principal(who) || !named(id)) return false;
      const explicit = proofs.some(r => r.kind === "artifact-right" && r.id === id && r.part === right &&
        r.digest === hash([path, id, who, right, r.rev]));
      if (!explicit && (who !== principal || !included(id, right, predicate))) return false;
      ids.add(id);
      return true;
    },
    role(id, who, role, predicate) {
      if (!ordinary() || !registry?.roles.includes(role) || !auth.principal(who)) return;
      const proof = proofs.find(r => r.kind === "role" && r.id === id && r.part === role &&
        r.digest === hash([path, id, who, role, r.rev]));
      if (proof) return proof;
      if (!entitled(id, who, role, predicate)) return;
      const rev = scope.grant.rev;
      return { space: path.space, kind: "role", id, part: role, rev, digest: hash([path, id, who, role, rev]) };
    },
    visible(ref) {
      if (!ordinary() || !reference(ref, path.space)) return false;
      if (pinned(ref) || files?.definitions.has(hash(ref)) || windows?.visible?.(ref)) return true;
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
    predicateValue(w, rule, artifact, proof) {
      const rev = use.kind === "effect" ? use.bindingRev : checkRev;
      if (!work(w) || !rule.when || !ids.has(artifact.id) || !registry?.predicates.includes(rule.when.field) ||
          proof.id !== rule.when.field || proof.rev !== rev || !reference(proof, path.space)) return false;
      const role = rule.require === "approved" ? rule.signer : rule.role;
      const witness = hash([path, artifact.id, principal, role, scope.grant.rev]);
      return checkpoint === proof.digest || checkpoint === hash([proof.digest, witness]);
    },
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
