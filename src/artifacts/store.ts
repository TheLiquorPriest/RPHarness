// §5.contracts. Pi Durable owns serialization, snapshots and crash recovery. Each indexed
// fact is a session document. The host chooses the authenticated store even without a chat.
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type SessionDocFamilyToken, type Tx } from "@earendil-works/pi-durable";
import type { ArtifactRevision, ArtifactRight, Attestation, Basis, Binding, CheckStatus, ContractsPort, Definition,
  EffectIntent, Fence, FenceDecision, JsonValue, PartChange, Receipt, Ref, Resolution, ScopeRef, Selection, TrustedScope, WorkRef } from "../contract";
import type { HeldSeat } from "../durable/seats";
import type { WorkflowEntry } from "../files/api";
import { hash, type Library, type Limits } from "./declarations";

export type Resolved = Extract<Resolution, { status: "resolved" }>;
export type Book = { rows: Binding[]; resolution: Resolved; comparison: Ref; rev: string };
export type Head = {
  owner: string; rev: string; aclRev: string; count: number;
  grants: { recipient: string; rights: ArtifactRight[]; rev: string }[];
  linked: WorkRef[]; pin?: string;
};
export type Part = { ref: Ref; sources: Ref[]; nested: Ref[]; length: number; chunk: number; text: boolean; breaks: number[] };
export type Stored = { revision: ArtifactRevision; definition: Definition; parts: Part[]; window?: Ref };
export type Witness = { proof: Attestation; authority: Ref; membership: string };
export type Marks = { count: number; lock?: Witness; signatures: Witness[] };
export type Reservation = { fence: Fence; identity: string; intent: EffectIntent; decision: FenceDecision; local: boolean;
  confirmed: boolean; paired?: boolean; targets: Ref[]; release?: { part: Ref; order: number } };

export interface WindowBridge {
  // All writes join the supplied Tx. The adapter checks real membership, version and namespace.
  // When present, orderedKeys covers every merged part. Reindex rows in the same
  // Tx, retaining the exact body references and sources of untouched parts.
  write(tx: Tx, id: string, previous: Ref | undefined, changes: PartChange[], reason?: Ref,
    orderedKeys?: readonly string[]): Promise<{ window: Ref; parts: Ref[] }>;
  lock(tx: Tx, window: Ref, parts: Ref[], proof: Attestation): Promise<boolean>;
  valid(window: Ref, parts: Ref[], lock: Attestation | undefined, tx?: Tx): Promise<boolean>;
  // An immutable cut can be valid after it ceases to be the live selection.
  current?(window: Ref, tx?: Tx): Promise<boolean>;
  identified(window: Ref, name: string): boolean;
  value(part: Ref, tx?: Tx): Promise<JsonValue>;
  slice(part: Ref, from: number, to: number): Promise<string>;
  pin(tx: Tx, window: Ref, fence: string, held: boolean): Promise<boolean>;
}

export interface Authority extends Library {
  // A local coherent view. The host holds file, grant and source versions through the
  // callback, including persistence. No nested seat calls from within a Pi transaction.
  workflows(): WorkflowEntry[];
  workflow(name: string): WorkflowEntry | undefined;
  definition(ref: Ref): Definition | undefined;
  right(id: string, who: string, right: ArtifactRight, predicate?: Ref): boolean;
  role(id: string, who: string, role: string, predicate?: Ref): Ref | undefined;
  visible(ref: Ref): boolean;
  principal(id: string): boolean;
  workPath(work: WorkRef): ScopeRef | undefined;
  basis(basis: Basis): "current" | "stale" | "forbidden" | "unresolved";
  work(work: WorkRef, operation: "read" | "bind" | "check"): boolean;
  // A missing local record does not prove there were no legacy obligations.
  absent(work: WorkRef): "verified" | "unknown";
  review(previous: Binding[], selection: Selection): boolean;
  appliesTo(use: NonNullable<Binding["use"]>, work: WorkRef, artifact: ArtifactRevision): boolean;
  // Authenticate a witness derived from the selected documents in this reader/writer.
  predicateValue(work: WorkRef, use: NonNullable<Binding["use"]>, artifact: Ref, proof: Ref): boolean | undefined;
  // Independent checkpoint lookup comparing every intent field, action and expected binding.
  checkpoint?(intent: EffectIntent, action: string): { bindingRev: string; local: boolean } | undefined;
  held?(fence: Fence): boolean;
  // Verify exact destination and revision against the writer's Tx or the peer's durable record.
  confirmed?(intent: EffectIntent, receipt: Receipt, tx?: Tx): Promise<boolean>;
  windows?: WindowBridge;
}

export interface Options extends DataOptions { port: ContractsPort }
export interface DataOptions {
  hold(scope: TrustedScope): Promise<HeldSeat>;
  withAuthority<T>(scope: TrustedScope, mode: "read" | "write" | "recover", run: (auth: Authority) => Promise<T>): Promise<T>;
  limits(scope: TrustedScope): Limits;
  now(): number;
  cursorKey: Uint8Array;
  releaseAction: string;
  port: Pick<ContractsPort, "registry">;
}

export class Refusal extends Error {
  constructor(readonly status: Exclude<CheckStatus, "satisfied"> | "conflict", readonly field = "artifact") {
    super(status);
  }
}
export function requireThat(ok: unknown, status: Refusal["status"] = "invalid", field?: string): asserts ok {
  if (!ok) throw new Refusal(status, field);
}
export function same(a: unknown, b: unknown): boolean {
  return hash([a]) === hash([b]);
}
export function artifactRef(r: ArtifactRevision): Ref {
  return { space: r.space, kind: "artifact", id: r.artifact, rev: r.rev, digest: r.contentDigest };
}
export function permitted(ctx: Context, head: Head, id: string, right: ArtifactRight, who = ctx.s.principal, predicate?: Ref): boolean {
  return ctx.auth.right(id, who, right, predicate) && (who === head.owner ||
    head.grants.some(g => g.recipient === who && g.rights.includes(right)));
}
export function membership(head: Head, who: string) {
  return who === head.owner ? "owner" : head.grants.find(g => g.recipient === who)?.rev;
}
export function current(ctx: Context, basis: Basis) {
  requireThat(same(ctx.s.path, basis.scope), "stale");
  requireThat(visibleBasis(ctx, basis), "forbidden");
  const state = ctx.auth.basis(basis);
  if (state !== "current") throw new Refusal(state);
}

export function visible(ctx: Context, ref: Ref): boolean {
  return !!ref && ref.space === ctx.s.path.space && [ref.kind, ref.id, ref.rev, ref.digest].every(v => typeof v === "string" && !!v)
    && (ref.part === undefined || typeof ref.part === "string")
    && Object.keys(ref).every(k => ["space", "kind", "id", "rev", "digest", "part"].includes(k)) && ctx.auth.visible(ref);
}

export function visibleBasis(ctx: Context, basis: Basis): boolean {
  return same(ctx.s.path, basis.scope) && Object.keys(basis).every(k => ["scope", "sources", "contracts", "reads"].includes(k))
    && basis.sources.every(r => visible(ctx, r)) && basis.contracts.every(r => visible(ctx, r))
    && basis.reads.every(p => same(ctx.s.path, p.scope) && Object.keys(p).every(k => ["scope", "query", "collection", "visibility"].includes(k))
      && [p.query, p.collection, p.visibility].every(r => visible(ctx, r)));
}

export function authorized(ctx: Context, work: WorkRef, operation: "read" | "bind" | "check") {
  return !!work.assignment && !!work.attempt && same(ctx.auth.workPath(work), ctx.s.path) && ctx.auth.work(work, operation);
}

type Family<T> = SessionDocFamilyToken<{ data: JsonValue }, null> & { readonly valueType?: T };
function family<T>(suffix: string): Family<T> {
  return defineDocFamily<{ data: JsonValue }, null>({
    kind: "rph.artifact." + suffix, version: 1, scope: "session", family: true,
    initial: () => ({ data: null }), checkpointWhen: () => true,
  });
}
export const heads = family<Head>("head");
export const accessHistory = family<Pick<Head, "owner" | "grants" | "aclRev">>("acl");
export const revisions = family<Stored>("revision");
export const partIndex = family<{ part: Part; window: boolean }>("part");
export const positions = family<string>("position");
export const partCount = family<number>("cardinality");
export const bodies = family<string>("body");
export const history = family<string>("history");
export const catalog = family<string>("catalog");
export const listing = family<{ count: number; version: string }>("listing");
export const ordinal = family<number>("ordinal");
export const marks = family<Marks>("marks");
export const attestations = family<Attestation>("attestation");
export const bindings = family<Book>("bindings");
export const selected = family<string>("selected");
export const counters = family<number>("counter");
export const pins = family<string | null>("pin");
export const reservations = family<Reservation>("fence");
export const negatives = family<string>("refusal");
export const receipts = family<{ digest: string; stamp: string; reply: JsonValue }>("receipt");

export class Context {
  readonly namespace: string;
  private visits = 0;
  constructor(readonly options: DataOptions, readonly s: TrustedScope, readonly auth: Authority,
    readonly limits: Limits, readonly seat: HeldSeat["seat"], readonly tx?: Tx) {
    this.namespace = hash([s.host, s.user, s.chat, s.path.space, s.path.branch,
      ...(s.grant.kind === "local" && s.path.turn ? [s.grant.digest] : [])]);
  }
  key(...parts: unknown[]) { return hash([this.namespace, ...parts]); }

  async get<T>(token: Family<T>, ...parts: unknown[]): Promise<T | undefined> {
    requireThat(++this.visits <= this.limits.nodes, "unresolved");
    const key = this.key(...parts);
    const doc = this.tx ? await this.tx.doc(token, key, null) : await this.seat.harness.snapshot(token, key, this.seat.own);
    return doc?.data == null ? undefined : JSON.parse(JSON.stringify(doc.data)) as T;
  }
  async put<T>(token: Family<T>, value: T, ...parts: unknown[]) {
    const doc = await this.tx!.doc(token, this.key(...parts), null);
    doc.data = copyJson(value, { omitUndefinedProperties: true });
  }
  async next(name: string) {
    const n = (await this.get(counters, name) ?? 0) + 1;
    await this.put(counters, n, name);
    return n;
  }
}

export type Existing = { tx: Tx; seat: HeldSeat["seat"]; auth: Authority; scope: TrustedScope };
export async function access<T>(options: DataOptions, scope: TrustedScope, mode: "read" | "write" | "recover" | "lookup",
  run: (ctx: Context) => Promise<T>, existing?: Existing): Promise<T> {
  const s = structuredClone(scope);
  requireThat(Object.hasOwn(s, "chat") && s.host && s.user && s.principal && s.path.space && s.path.branch && s.path.epoch && s.generation && s.grant, "forbidden");
  const limits = options.limits(s);
  requireThat(Object.values(limits).every(n => Number.isSafeInteger(n) && n > 0));
  if (existing) {
    requireThat(same(s, existing.scope), "forbidden");
    return run(new Context(options, s, existing.auth, limits, existing.seat, existing.tx));
  }
  return options.withAuthority(s, mode === "lookup" ? "recover" : mode, async auth => {
    const held = await options.hold(s);
    try {
      const perform = (tx?: Tx) => run(new Context(options, s, auth, limits, held.seat, tx));
      return mode === "read" || mode === "lookup" ? await perform() : await held.seat.harness.commit(perform, held.seat.own);
    } finally {
      held.release();
    }
  });
}
