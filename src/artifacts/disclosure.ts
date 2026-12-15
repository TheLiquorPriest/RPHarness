// §5.contracts. Check the entire projection against current authority, including
// immutable Pi snapshots and cached write results. A historical read may be stale.
import type { Attestation, Binding, Receipt, Resolution, WorkRef } from "../contract";
import { definitionRef, fits } from "./declarations";
import { artifactRef, authorized, bindings, type Book, type Context, heads, permitted, requireThat, revisions, same,
  type Stored, visible, visibleBasis } from "./store";

export async function allowed(ctx: Context, id: string) {
  const h = await ctx.get(heads, id);
  requireThat(h && permitted(ctx, h, id, "read"), "forbidden");
  return h;
}

export function discloseResolution(ctx: Context, r: Resolution): boolean {
  if (r.status === "invalid") return visible(ctx, r.source) && r.errors.every(e => visible(ctx, e.origin));
  return r.status !== "resolved" || (visible(ctx, r.source) && Object.entries(r.origins).every(([name, origin]) =>
    visible(ctx, origin) && visible(ctx, definitionRef(origin, name, r.effective.definitions[name]!))));
}

export function discloseStored(ctx: Context, stored: Stored) {
  const r = stored.revision;
  requireThat(same(r.scope, ctx.s.path) && r.branch === ctx.s.path.branch && r.space === ctx.s.path.space &&
    ctx.auth.principal(r.author) && r.audience.every(id => ctx.auth.principal(id)) &&
    (!r.origin || authorized(ctx, r.origin, "read")) && visibleBasis(ctx, r.basis) &&
    ["current", "stale"].includes(ctx.auth.basis(r.basis)) && visible(ctx, r.definition) && visible(ctx, artifactRef(r)) &&
    (!r.reasonRef || visible(ctx, r.reasonRef)) && (!stored.window || visible(ctx, stored.window)) &&
    stored.parts.every(p => visible(ctx, p.ref) && p.sources.every(v => visible(ctx, v)) &&
      p.nested?.every(v => visible(ctx, v))), "forbidden");
}

export async function disclosed(ctx: Context, id: string, rev: string) {
  const stored = await ctx.get(revisions, id, rev);
  requireThat(stored && stored.revision.rev === rev && stored.revision.artifact === id, "unresolved");
  discloseStored(ctx, stored);
  return stored;
}

export function discloseAttestation(ctx: Context, a: Attestation) {
  requireThat(same(a.scope, ctx.s.path) && ctx.auth.principal(a.by) &&
    [a.ref, a.artifact, a.definition].every(r => visible(ctx, r)), "forbidden");
}

export async function discloseBook(ctx: Context, book: Book, work: WorkRef) {
  requireThat(authorized(ctx, work, "read") && visible(ctx, book.comparison) && discloseResolution(ctx, book.resolution), "forbidden");
  for (const row of book.rows) {
    requireThat(same(row.work, work) && same(row.scope, ctx.s.path) && row.rev === book.rev &&
      same(row.workflow, book.resolution.source) && row.contractDigest === book.resolution.digest &&
      visibleBasis(ctx, row.basis) && ["current", "stale"].includes(ctx.auth.basis(row.basis)) &&
      (row.state !== "empty" || visible(ctx, row.proof)), "forbidden");
    if (row.artifact) {
      const ref = row.artifact;
      await allowed(ctx, ref.id);
      const stored = await disclosed(ctx, ref.id, ref.rev);
      requireThat(same(ref, artifactRef(stored.revision)) && ctx.auth.appliesTo(row.use, work, stored.revision), "forbidden");
    }
  }
}

export async function discloseBindings(ctx: Context, rows: Binding[]) {
  const checked = new Set<string>();
  for (const row of rows) {
    if (checked.has(row.rev)) continue;
    const book = await ctx.get(bindings, row.work, row.rev);
    requireThat(book && book.rev === row.rev, "unresolved");
    await discloseBook(ctx, book, row.work);
    checked.add(row.rev);
  }
}

export function discloseReceipt(ctx: Context, receipt: Receipt) {
  requireThat([...receipt.prior, ...receipt.changes, ...receipt.resultRefs,
    ...(receipt.destinationRef ? [receipt.destinationRef] : [])].every(r => visible(ctx, r)), "forbidden");
}

export async function definitionAt(ctx: Context, id: string, rev: string) {
  const h = await allowed(ctx, id);
  requireThat(permitted(ctx, h, id, "interpret"), "forbidden");
  const stored = await disclosed(ctx, id, rev);
  requireThat(fits(stored.definition, ctx.limits) && (await allowed(ctx, id)).aclRev === h.aclRev, "unresolved");
  return stored.definition;
}
