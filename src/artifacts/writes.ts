// §5.contracts. Revision, index entries, attestation and the operation's receipt are
// one Pi commit. Reject by throwing so even window changes in the same Tx roll back.
import type { ArtifactReply, ArtifactRevision, ArtifactRight, ArtifactsApi, Attestation, Binding, ContractWrite,
  JsonValue, Receipt, Ref, Selection, TrustedScope, WorkRef } from "../contract";
import { bind, bookAt, replace } from "./bindings";
import { discloseAttestation, discloseBindings, discloseBook, disclosed, discloseReceipt, discloseStored } from "./disclosure";
import { edit, validateRevision } from "./content";
import { definitionIssue, fits, hash, type Registry } from "./declarations";
import { access, accessHistory, artifactRef, attestations, authorized, bindings, catalog, type Context, current, type Existing, type Head, heads, history, listing, marks, ordinal, type DataOptions as Options,
  membership, permitted, receipts, Refusal, requireThat, revisions, same, type Stored, visible } from "./store";

type Operation = "create" | "revise" | "lock" | "amend" | "sign" | "share" | "bind";
type Input<K extends Operation> = Parameters<ArtifactsApi[K]>[1];
type Command = { [K in Operation]: { kind: K; input: Input<K> } }[Operation];
const rights: ArtifactRight[] = ["read", "write", "lock", "sign", "interpret", "share", "bind"];

function receipt(s: TrustedScope, op: string): Receipt {
  return { op, index: 0, state: "committed", changes: [], prior: [], resultRefs: [], seq: "0", attempt: s.path.attempt ?? s.generation };
}

async function write<T>(o: Options, s: TrustedScope, existing: Existing | undefined, op: string, request: unknown,
  authorize: (ctx: Context) => Promise<string>, apply: (ctx: Context, registry: Registry, result: Receipt) => Promise<T>,
  selection?: Selection): Promise<ContractWrite<T>> {
  const result = receipt(s, op);
  try {
    return await access(o, s, "write", async ctx => {
      requireThat(typeof op === "string" && op.trim() && fits(request, ctx.limits));
      const stamp = await authorize(ctx);
      const digest = hash([ctx.s, request]);
      const memo = await ctx.get(receipts, op);
      if (memo) {
        requireThat(digest === memo.digest, "conflict");
        requireThat(memo.stamp === stamp, "forbidden");
        const replay = memo.reply as unknown as ContractWrite<T>;
        requireThat(replay.ok, "unresolved");
        discloseReceipt(ctx, replay.receipt);
        if ("affected" in replay) {
          const { revision, affected, attestation } = replay as unknown as Extract<ArtifactReply, { ok: true }>;
          const stored = await disclosed(ctx, revision.artifact, revision.rev);
          if (attestation || revision.state === "amended") {
            requireThat(same(stored.revision.parts, revision.parts) && same(artifactRef(stored.revision), artifactRef(revision)), "stale");
            const evidence = await ctx.get(marks, revision.artifact, revision.rev);
            await validateRevision(ctx, stored, evidence?.lock?.proof);
          }
          for (const ref of replay.receipt.prior) if (ref.kind === "artifact") await disclosed(ctx, ref.id, ref.rev);
          await discloseBindings(ctx, affected);
          if (attestation) discloseAttestation(ctx, attestation);
        } else {
          requireThat(selection, "unresolved");
          for (const r of [...replay.receipt.prior, ...replay.receipt.changes]) {
            const book = await ctx.get(bindings, selection.work, r.rev);
            requireThat(book, "unresolved");
            await discloseBook(ctx, book, selection.work);
            for (const row of book.rows) {
              if (!row.artifact) continue;
              const h = await ctx.get(heads, row.artifact.id);
              requireThat(h && permitted(ctx, h, row.artifact.id, "bind"), "forbidden");
            }
          }
        }
        return replay;
      }
      const value = await apply(ctx, await o.port.registry(ctx.s), result);
      discloseReceipt(ctx, result);
      result.seq = String(await ctx.next("receipt." + ctx.s.principal)) as Receipt["seq"];
      const reply = { ok: true as const, ...value, receipt: result };
      await ctx.put(receipts, { digest, stamp: await authorize(ctx), reply: reply as unknown as JsonValue }, op);
      return reply;
    }, existing);
  } catch (error) {
    // Inside a caller's Tx, let the error unwind the entire operation.
    if (existing || !(error instanceof Refusal)) throw error;
    const status = error.status;
    return { ok: false, status, checks: [], receipt: { ...receipt(s, op), state: status === "conflict" ? "conflict" : "refused", cause: status } };
  }
}

function bindingRef(ctx: Context, work: WorkRef, rev: string): Ref {
  return { space: ctx.s.path.space, kind: "binding", id: hash(work), rev, digest: hash([work, rev]) };
}
export function rebind(o: Options, s: TrustedScope, op: string, expected: string | null, selection: Selection, existing?: Existing) {
  const input = structuredClone(selection);
  return write(o, s, existing, op, ["rebind", expected, input], async ctx => {
    requireThat(authorized(ctx, input.work, "bind") && authorized(ctx, input.work, "read"), "forbidden");
    return hash([ctx.s.grant, input.work]);
  }, async (ctx, registry, result) => {
    requireThat(expected === null || !!expected);
    const book = await replace(ctx, registry, expected, input);
    if (expected) result.prior.push(bindingRef(ctx, input.work, expected));
    result.changes.push(bindingRef(ctx, input.work, book.rev));
    result.resultRefs = [...result.changes];
    return { bindingRev: book.rev };
  }, input);
}

async function attest(ctx: Context, registry: Registry, h: Head, stored: Stored, role: string, kind: Attestation["kind"], receipt: Receipt) {
  const artifact = artifactRef(stored.revision);
  const by = ctx.s.principal;
  const lock = kind === "lock";
  const authority = ctx.auth.role(artifact.id, by, role);
  const member = membership(h, by);
  requireThat(permitted(ctx, h, artifact.id, lock ? "lock" : "sign") && registry.roles.includes(role) && authority && member, "forbidden");
  const m = await ctx.get(marks, artifact.id, artifact.rev) ?? { count: 0, signatures: [] };
  requireThat(!(lock && m.lock), "conflict");
  await validateRevision(ctx, stored, m.lock?.proof);
  const data = { artifact, kind, scope: ctx.s.path, definition: stored.revision.definition, role, by,
    at: ctx.options.now(), op: receipt.op, index: receipt.index };
  const digest = hash([data, authority, member]);
  const ref = { ...artifact, kind: "attestation", rev: crypto.randomUUID(), digest };
  const proof: Attestation = { ...data, ref, digest };
  if (lock) {
    if (stored.window) requireThat(await ctx.auth.windows?.lock(ctx.tx!, stored.window, stored.revision.parts, proof), "stale");
    m.lock = { proof, authority, membership: member };
  } else {
    m.signatures = [...m.signatures.filter(a => a.proof.role !== role), { proof, authority, membership: member }];
  }
  await ctx.put(attestations, proof, artifact.id, artifact.rev, ++m.count);
  await ctx.put(marks, m, artifact.id, artifact.rev);
  receipt.changes.push(ref);
  return proof;
}

// Maintain a compact index for each reader. A grant change never leaves a
// visible hole or exposes an unrelated reader's catalog version.
async function index(ctx: Context, id: string, h: Head, recipient?: string) {
  const readers = new Set([h.owner, ...h.grants.filter(g => g.rights.includes("read")).map(g => g.recipient)]);
  for (const who of new Set([...readers, ...(recipient ? [recipient] : [])])) {
    let count = (await ctx.get(listing, who))?.count ?? 0;
    const pos = await ctx.get(ordinal, who, id);
    if (!pos && readers.has(who)) {
      await ctx.put(catalog, id, who, ++count);
      await ctx.put(ordinal, count, who, id);
    } else if (pos && !readers.has(who)) {
      const last = await ctx.get(catalog, who, count);
      requireThat(last && pos <= count, "unresolved");
      if (pos !== count) {
        await ctx.put(catalog, last, who, pos);
        await ctx.put(ordinal, pos, who, last);
      }
      await ctx.put(ordinal, 0, who, id);
      count--;
    }
    await ctx.put(listing, { count, version: crypto.randomUUID() }, who);
  }
}

async function change(ctx: Context, registry: Registry, cmd: Command, result: Receipt) {
  const { artifact: id, expectedRev, definition, basis } = cmd.input;
  const { s } = ctx;
  current(ctx, basis);
  const previous = await ctx.get(heads, id);
  requireThat(!previous?.pin && (previous?.rev ?? null) === expectedRev && (cmd.kind === "create") === !previous, "conflict");
  const h: Head = previous ?? { owner: s.principal, rev: "", count: 0, aclRev: crypto.randomUUID(), grants: [], linked: [] };
  const d = ctx.auth.definition(definition);
  requireThat(d && definition.space === s.path.space && fits(d, ctx.limits) && !definitionIssue(d), "changed_definition");
  let stored = previous ? await ctx.get(revisions, id, h.rev) : undefined;
  requireThat(!previous || (stored && same(stored.definition, d) && same(stored.revision.definition, definition)), "changed_definition");
  if (stored) discloseStored(ctx, stored);
  const prior = previous ? await ctx.get(marks, id, h.rev) : undefined;
  if (stored) result.prior.push(artifactRef(stored.revision));
  let attestation: Attestation | undefined;
  if (cmd.kind === "revise" || cmd.kind === "create" || cmd.kind === "amend") {
    if (cmd.kind === "amend") {
      requireThat(prior?.lock && same(prior.lock.proof.ref, cmd.input.lock), "stale");
      requireThat(cmd.input.reasonRef && ctx.auth.visible(cmd.input.reasonRef), "missing");
      requireThat(permitted(ctx, h, id, "lock") && ctx.auth.role(id, s.principal, prior.lock.proof.role), "forbidden");
    } else requireThat(!prior?.lock, "conflict");
    const revision: ArtifactRevision = {
      artifact: id, rev: crypto.randomUUID(), definition, space: s.path.space, branch: s.path.branch, scope: s.path,
      author: s.principal, at: ctx.options.now(), audience: [h.owner, ...h.grants.filter(g => g.rights.includes("read")).map(g => g.recipient)],
      aclRev: h.aclRev, parts: [], contentDigest: "", basis, origin: null, state: cmd.kind === "amend" ? "amended" : "draft",
      ...(stored && { parent: h.rev }), ...(cmd.kind === "amend" && { reasonRef: cmd.input.reasonRef }),
    };
    stored = await edit(ctx, revision, d, stored, cmd.input.parts, cmd.kind === "amend" ? prior!.lock!.proof : undefined);
    h.rev = revision.rev;
    await ctx.put(revisions, stored, id, h.rev);
    await ctx.put(history, h.rev, id, ++h.count);
    result.changes.push(artifactRef(revision));
    if (cmd.kind === "amend" && cmd.input.relock) attestation = await attest(ctx, registry, h, stored, prior!.lock!.proof.role, "lock", result);
  }
  requireThat(stored, "unresolved");
  const ref = artifactRef(stored.revision);
  if (cmd.kind === "lock") {
    requireThat(same(cmd.input.parts, stored.revision.parts), "stale");
    attestation = await attest(ctx, registry, h, stored, cmd.input.role, "lock", result);
  }
  if (cmd.kind === "sign") {
    requireThat(["approve", "decline"].includes(cmd.input.decision));
    attestation = await attest(ctx, registry, h, stored, cmd.input.role, cmd.input.decision === "approve" ? "approval" : "decline", result);
  }
  if (cmd.kind === "share") {
    const { aclRev, recipient, rights: granted } = cmd.input;
    requireThat(h.aclRev === aclRev, "conflict");
    requireThat(recipient?.trim() && recipient !== h.owner && Array.isArray(granted) && new Set(granted).size === granted.length);
    requireThat(granted.every(r => rights.includes(r) && permitted(ctx, h, id, r)), "forbidden");
    result.prior.push({ ...ref, kind: "acl", rev: h.aclRev, digest: hash(h.grants) });
    h.grants = h.grants.filter(g => g.recipient !== recipient);
    if (granted.length) h.grants.push({ recipient, rights: granted, rev: crypto.randomUUID() });
    requireThat(fits(h.grants, ctx.limits));
    h.aclRev = crypto.randomUUID();
    await ctx.next("access");
    result.changes.push({ ...ref, kind: "acl", rev: h.aclRev, digest: hash(h.grants) });
  }
  const affected: Binding[] = [];
  if (cmd.kind === "bind") {
    const { bindingRev, selection } = cmd.input;
    requireThat(same(selection.artifact, ref) && bindingRev && authorized(ctx, selection.work, "read"), "stale");
    const rows = await bind(ctx, registry, bindingRev, selection);
    affected.push(...rows.filter(row => row.use?.id === selection.use));
    result.changes.push(bindingRef(ctx, selection.work, rows[0]!.rev));
  } else {
    if (!previous || cmd.kind === "share") {
      await ctx.put(accessHistory, { owner: h.owner, grants: h.grants, aclRev: h.aclRev }, id, h.aclRev);
    }
    await ctx.put(heads, h, id);
    await index(ctx, id, h, cmd.kind === "share" ? cmd.input.recipient : undefined);
    for (const work of h.linked) {
      if (!authorized(ctx, work, "read")) continue;
      const book = await bookAt(ctx, work);
      if (book) affected.push(...book.rows.filter(row => row.artifact?.id === id));
    }
  }
  discloseStored(ctx, stored);
  if (attestation) discloseAttestation(ctx, attestation);
  result.resultRefs = [ref, ...result.changes.filter(c => c.kind !== "artifact")];
  return { revision: { ...stored.revision, aclRev: h.aclRev }, affected, ...(attestation && { attestation }) };
}

export function mutate<K extends Operation>(o: Options, s: TrustedScope, kind: K, input: Input<K>, existing?: Existing) {
  const cmd = structuredClone({ kind, input }) as Command;
  return write(o, s, existing, input.op, cmd, async ctx => {
    const id = cmd.input.artifact;
    requireThat(typeof id === "string" && id.trim());
    const h = await ctx.get(heads, id);
    const right = cmd.kind === "lock" || cmd.kind === "sign" || cmd.kind === "bind" || cmd.kind === "share" ? cmd.kind : "write";
    requireThat(h ? permitted(ctx, h, id, right) && permitted(ctx, h, id, "read")
      : kind === "create" && ctx.auth.right(id, ctx.s.principal, "write") && ctx.auth.right(id, ctx.s.principal, "read"), "forbidden");
    requireThat(visible(ctx, cmd.input.definition) && (cmd.kind !== "share" || ctx.auth.principal(cmd.input.recipient)), "forbidden");
    if (cmd.kind === "bind") requireThat(authorized(ctx, cmd.input.selection.work, "bind") &&
      authorized(ctx, cmd.input.selection.work, "read"), "forbidden");
    let role: string | undefined;
    if (cmd.kind === "lock" || cmd.kind === "sign") role = cmd.input.role;
    if (cmd.kind === "amend") {
      requireThat(h && permitted(ctx, h, id, "lock") && visible(ctx, cmd.input.reasonRef), "forbidden");
      role = (await ctx.get(marks, id, cmd.input.expectedRev))?.lock?.proof.role;
      requireThat(role, "stale");
    }
    const authority = role && ctx.auth.role(id, ctx.s.principal, role);
    requireThat(!role || authority, "forbidden");
    return hash([h && membership(h, ctx.s.principal), authority]);
  }, (ctx, registry, result) => change(ctx, registry, cmd, result));
}
