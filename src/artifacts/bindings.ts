// §5.contracts. Pi pins one immutable set of obligations per selection. A check
// joins current authority and proof to those rows, never to a phase or status flag.
import type { Binding, Check, Ref, Resolution, Selection, Use, WorkRef } from "../contract";
import { effectiveWorkflow } from "../files/workflows";
import { applies, definitionRef, hash, matches, type Registry } from "./declarations";
import { discloseAttestation, discloseBook, disclosed, discloseResolution } from "./disclosure";
import { validateRevision } from "./content";
import { artifactRef, authorized, bindings, type Book, type Context, current, heads, marks, membership, permitted, pins, Refusal,
  requireThat, type Resolved, same, selected, visible } from "./store";

export function resolve(ctx: Context, registry: Registry, ref: Ref): Resolution {
  if (ref.space !== ctx.s.path.space || !visible(ctx, ref)) return { status: "forbidden" };
  const entry = ctx.auth.workflow(ref.id);
  if (!entry) return { status: "unresolved" };
  const r = effectiveWorkflow(ref.space, entry, registry, ctx.auth, ctx.limits).resolution;
  if (!discloseResolution(ctx, r)) return { status: "forbidden" };
  return "source" in r && same(ref, r.source) ? r : { status: "unresolved" };
}

function verified(ctx: Context, registry: Registry, workflow: Ref, digest: string): Resolved {
  const r = resolve(ctx, registry, workflow);
  if (r.status !== "resolved") throw new Refusal(r.status === "unresolved" ? "changed_definition" : r.status, "workflow");
  requireThat(r.digest === digest, "changed_definition", "contracts");
  return r;
}

export async function bookAt(ctx: Context, work: WorkRef, expected?: string | null) {
  requireThat(authorized(ctx, work, "read"), "forbidden");
  const rev = await ctx.get(selected, work);
  if (expected !== undefined) requireThat((rev ?? null) === expected, "conflict", "bindingRev");
  if (!rev) return;
  const book = await ctx.get(bindings, work, rev);
  requireThat(book && book.rows.length && book.rev === rev, "unresolved");
  await discloseBook(ctx, book, work);
  return book;
}

function ids(rows: Binding[]) {
  return new Set(rows.flatMap(row => row.artifact ? [row.artifact.id] : []));
}

async function persist(ctx: Context, work: WorkRef, prior: Book | undefined, book: Book) {
  await discloseBook(ctx, book, work);
  requireThat(!await ctx.get(pins, work), "conflict");
  const before = ids(prior?.rows ?? []);
  const after = ids(book.rows);
  for (const id of new Set([...before, ...after])) {
    const h = await ctx.get(heads, id);
    requireThat(h && !h.pin, "conflict");
    h.linked = h.linked.filter(w => !same(w, work));
    if (after.has(id)) h.linked.push(work);
    requireThat(h.linked.length <= ctx.limits.nodes);
    await ctx.put(heads, h, id);
  }
  await ctx.put(bindings, book, work, book.rev);
  await ctx.put(selected, book.rev, work);
}

async function target(ctx: Context, r: Resolved, work: WorkRef, use: Use, ref: Ref, binding: boolean) {
  const h = await ctx.get(heads, ref.id);
  requireThat(h && permitted(ctx, h, ref.id, "read") && permitted(ctx, h, ref.id, binding ? "bind" : "interpret"), "forbidden");
  const stored = await disclosed(ctx, ref.id, ref.rev);
  requireThat(stored && same(artifactRef(stored.revision), ref), "stale");
  const name = use.definition.split("@")[0]!;
  requireThat(same(stored.revision.definition, definitionRef(r.origins[name]!, name, r.effective.definitions[name]!)) &&
    same(stored.definition, r.effective.definitions[name]), "changed_definition");
  requireThat(ctx.auth.appliesTo(use, work, stored.revision), "forbidden");
  if (use.window) requireThat(stored.window && ctx.auth.windows?.identified(stored.window, use.window), "stale");
  if (!binding && use.when) requireThat(h.rev === ref.rev, "unresolved", use.when.field);
  if (use.fresh === "current") requireThat(h.rev === ref.rev, "stale");
  return { h, stored };
}

export async function replace(ctx: Context, registry: Registry, expected: string | null, input: Selection) {
  const { work, workflow, contractDigest, basis, comparison } = input;
  requireThat(authorized(ctx, work, "bind"), "forbidden");
  current(ctx, basis);
  const prior = await bookAt(ctx, work, expected);
  requireThat(prior || ctx.auth.absent(work) === "verified", "unresolved");
  const r = verified(ctx, registry, workflow, contractDigest);
  requireThat(visible(ctx, comparison) && ctx.auth.review(prior?.rows ?? [], input), "stale", "comparison");
  const rev = crypto.randomUUID();
  const base = { rev, work, workflow, contractDigest, scope: ctx.s.path, basis };
  const rows: Binding[] = [];
  if (input.state === "empty") {
    requireThat(!r.effective.uses.length && !input.requirements && input.proof && visible(ctx, input.proof));
    rows.push({ ...base, state: "empty", proof: input.proof, id: hash([work, rev]) });
  } else {
    requireThat(input.state === "declared" && input.requirements?.length && input.requirements.length === r.effective.uses.length);
    const requirements = new Map(input.requirements.map(item => [item.use, item]));
    for (const use of r.effective.uses) {
      const req = requirements.get(use.id);
      requireThat(req, "missing", use.id);
      const id = hash([work, rev, use.id]);
      if (req.state === "bound") {
        await target(ctx, r, work, use, req.artifact, true);
        rows.push({ ...base, state: "bound", id, use, artifact: req.artifact });
      } else {
        requireThat(req.state === "pending" && !req.artifact);
        rows.push({ ...base, state: "pending", id, use });
      }
    }
  }
  const book = { rows, resolution: r, rev, comparison };
  await persist(ctx, work, prior, book);
  return book;
}

export async function bind(ctx: Context, registry: Registry, expected: string,
  input: Parameters<import("../contract").ArtifactsApi["bind"]>[1]["selection"]) {
  const { work, workflow, contractDigest, basis, artifact } = input;
  requireThat(authorized(ctx, work, "bind"), "forbidden");
  current(ctx, basis);
  const prior = await bookAt(ctx, work, expected);
  const row = prior?.rows.find(b => b.use?.id === input.use);
  requireThat(prior && row?.state === "pending" && input.state === "bound" && same(row.workflow, workflow) &&
    row.contractDigest === contractDigest && same(row.basis, basis), "conflict");
  const r = verified(ctx, registry, workflow, contractDigest);
  await target(ctx, r, work, row.use, artifact, true);
  const rev = crypto.randomUUID();
  const rows: Binding[] = prior.rows.map(b => b === row
    ? { ...row, rev, state: "bound", artifact } : { ...b, rev });
  await persist(ctx, work, prior, { ...prior, rev, rows });
  return rows;
}

// Only the transaction's validated members determine the value. The host
// independently attests the exact ordered cut, never a scalar or a bypass.
async function condition(ctx: Context, book: Book, work: WorkRef, use: Use, ref: Ref,
  { h, stored }: Awaited<ReturnType<typeof target>>) {
  const when = use.when;
  requireThat(when, "unresolved", use.id);
  const { field } = when;
  const repeats = stored.definition.parts?.filter(part => part.repeat);
  requireThat(book.rows.filter(row => row.use?.when).length === 1 && repeats?.length === 1 &&
    field === repeats[0]!.key + "Count" && same(ctx.auth.definition(stored.revision.definition), stored.definition),
    "unresolved", field);
  const keys = stored.revision.parts.map(p => p.part!).filter(key => matches(repeats[0]!, key));
  requireThat(keys.length && keys.every((key, i) => !i || key > keys[i - 1]!), "unresolved", field);
  const proof = { space: ref.space, kind: "predicate", id: field, rev: book.rev,
    digest: hash([ctx.s.path, work, book.rev, field, use.id, ref, keys]) };
  if (stored.window) requireThat(await ctx.auth.windows?.current?.(stored.window, ctx.tx) === true, "unresolved", field);
  // Ordinary reads use separate snapshots. Reject a selection or ACL that
  // changed during validation. Writers read the same documents via tx.doc.
  requireThat(await ctx.get(selected, work) === book.rev && same(await ctx.get(heads, ref.id), h) &&
    ctx.auth.predicateValue(work, use, ref, proof) === true, "unresolved", field);
  const active = applies(when, keys.length);
  requireThat(active !== undefined, "unresolved", field);
  return { active, proof };
}

export async function inspect(ctx: Context, registry: Registry, work: WorkRef, action: string, bindingRev: string) {
  const check: Check = { action, work, bindingRev, expected: [], actual: [], owner: null, fixers: [], source: null,
    missing: [], status: "satisfied", checkedAt: ctx.options.now() };
  const targets: Ref[] = [];
  const proof: Ref[] = [];
  try {
    requireThat(authorized(ctx, work, "check"), "forbidden");
    requireThat(registry.actions.includes(action), "invalid", "action");
    const book = await bookAt(ctx, work);
    requireThat(book, "unresolved", "selection");
    requireThat(book.rev === bindingRev, "stale", "bindingRev");
    const first = book.rows[0]!;
    const r = verified(ctx, registry, first.workflow, first.contractDigest);
    requireThat(same(book.resolution, r) && same(book.rows.flatMap(row => row.use ? [row.use] : []), r.effective.uses) &&
      book.rows.every(row => same(row.basis, first.basis)), "changed_definition");
    check.source = r.source;
    proof.push(r.source);
    current(ctx, first.basis);
    for (const row of book.rows) {
      if (row.state === "empty") {
        requireThat(!r.effective.uses.length && visible(ctx, row.proof), "unresolved");
        proof.push(row.proof);
        continue;
      }
      const { use } = row;
      if (!use.before.includes(action)) continue;
      requireThat(row.state === "bound", use.when ? "unresolved" : "missing", use.id);
      const ref = row.artifact;
      const { h, stored } = await target(ctx, r, work, use, ref, false);
      const evidence = await ctx.get(marks, ref.id, ref.rev);
      if (use.when) await validateRevision(ctx, stored, evidence?.lock?.proof);
      const fact = use.when && await condition(ctx, book, work, use, ref, { h, stored });
      const predicate = fact?.proof;
      if (predicate) {
        proof.push(predicate);
        if (stored.window) {
          // The writer pins once per head. Another use cannot replace
          // this live window dependency with a different historical cut.
          requireThat(book.rows.every(b => b.state !== "bound" || b.artifact.id !== ref.id || !b.use.before.includes(action) ||
            same(b.artifact, ref)), "unresolved", use.id);
          proof.push(stored.window);
        }
      }
      if (fact?.active !== false && use.require !== "locked") {
        const writer = ctx.auth.role(ref.id, stored.revision.author, use.role, predicate);
        requireThat(writer && permitted(ctx, h, ref.id, "write", stored.revision.author, predicate), "forbidden", use.id);
        proof.push(writer);
      }
      requireThat(ctx.auth.principal(h.owner), "forbidden");
      targets.push(ref);
      proof.push(ref, stored.revision.definition, { ...ref, kind: "acl", rev: h.aclRev, digest: hash(h.grants) });
      if (fact?.active === false) continue;
      check.owner = h.owner;
      check.expected.push(ref);
      const latest = h.rev === ref.rev ? stored : await disclosed(ctx, ref.id, h.rev);
      requireThat(latest, "unresolved");
      check.actual!.push(artifactRef(latest.revision));
      if (!use.when) await validateRevision(ctx, stored, evidence?.lock?.proof);
      const signing = use.require === "approved";
      const role = signing ? use.signer! : use.role;
      const right = signing ? "sign" : use.require === "present" ? "write" : "lock";
      check.fixers = [h.owner, ...h.grants.map(g => g.recipient)].filter(who =>
        ctx.auth.principal(who) && permitted(ctx, h, ref.id, right, who, predicate) && ctx.auth.role(ref.id, who, role, predicate));
      if (use.require !== "present") {
        const witness = signing ? evidence?.signatures.find(a => a.proof.role === role) : evidence?.lock;
        const a = witness?.proof;
        requireThat(a && a.kind === (signing ? "approval" : "lock"), signing ? "approval_needed" : "unlocked", use.id);
        requireThat(a.role === role && same(a.artifact, ref) && same(a.definition, stored.revision.definition) &&
          check.fixers.includes(a.by) && witness && witness.membership === membership(h, a.by) &&
          same(witness.authority, ctx.auth.role(ref.id, a.by, role, predicate)), "forbidden", use.id);
        discloseAttestation(ctx, a);
        proof.push(a.ref, witness.authority);
      }
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    check.status = error.status === "conflict" ? "stale" : error.status;
    check.missing.push({ field: check.status === "forbidden" ? "artifact" : error.field, code: check.status, remedy: check.status });
    if (check.status === "forbidden") Object.assign(check, { expected: [], actual: [], owner: null, fixers: [], source: null });
  }
  return { check, targets, proof };
}
