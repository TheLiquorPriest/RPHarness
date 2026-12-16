// §5.contracts and §5.3. Pi Durable session documents own shared windows. A cut
// contains only section addresses and watermarks, never a transcript or a part body.
// The host resolves namespaces, current membership and field visibility under its grant.
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type SessionDocFamilyToken, type Tx } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import type { Attestation, JsonValue, Receipt, Ref, ScopeRef, TrustedScope, Unavailable,
  WindowRight as Right, WindowRow, WindowTarget as Target } from "../contract";
import type { HeldSeat } from "../durable/seats";
import type { WindowLife, WindowMember } from "./api";
import { isWindowName } from "./kept";

export type Limits = { nodes: number; documentBytes: number; chunk: number; bytes: number; scan: number; rows: number };
export type Seat = HeldSeat["seat"];
export type Address = { name: string } | { id: string } | { artifact: string };
export type { Target, Right };
export interface WindowAuthority {
  resolve(address: Address): Target | undefined;
  initial(target: Target): { members: WindowMember[]; children: string[] };
  allows(target: Target, right: Right, row?: WindowRow | Ref): boolean;
  visible(ref: Ref): boolean;
  /** Extract only reference fields declared by the effective typed schema. */
  references(target: Target, key: string, value: JsonValue): Ref[];
  // Revalidate the producer's attestation against the role, definition and exact artifact.
  proof(target: Target, content: Ref, proof: Attestation, parts: Ref[]): boolean;
  // Check the live directory, optional head membership and field together.
  read?(target: Target, field?: WindowRow | Ref, members?: Index): boolean;
  pin(target: Target, ref: Ref, fence: string, held: boolean): boolean;
  pinOwner(fence: string): string;
  owns(tx: Tx): boolean;
  current(): boolean;
}
export interface WindowOptions {
  hold(scope: TrustedScope): Promise<HeldSeat>;
  withAuthority<T>(scope: TrustedScope, mode: "read" | "write" | "project", run: (auth: WindowAuthority) => Promise<T>): Promise<T>;
  limits(scope: TrustedScope): Limits;
  now(): number;
  cursorKey: Uint8Array;
}

export function encode(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw new WindowError("unreadable");
    return v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
  });
}
export const hash = (value: unknown) => createHash("sha256").update(encode(value)).digest("hex");
export const same = (a: unknown, b: unknown) => hash([a]) === hash([b]);
export const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
export class WindowError extends Error {
  constructor(readonly code: Unavailable) { super(code); }
}
export function check(condition: unknown, code: Unavailable = "stale"): asserts condition {
  if (!condition) throw new WindowError(code);
}

type Section = WindowRow["section"];
export type Row<S extends Section> = Extract<WindowRow, { section: S }>;
export type Index = { key: string; count: number; digest: string };
export type Cut = {
  ref: Ref; content: Ref; name: string; life: WindowLife; artifact?: string; weighty?: true;
  scope: ScopeRef; membership: string; previous?: Ref; origin?: Ref; n: number;
  sections: Record<Section, Index>;
};
export type Head = { cut: Cut; pin?: { fence: string; window: Ref; head: Ref; owner: string }; retired?: true };

export function cutDigest(namespace: string, cut: Cut) {
  const ref = { ...cut.ref, digest: "" };
  return hash([namespace, { ...cut, ref, content: cut.content.rev === ref.rev ? ref : cut.content }]);
}
export type Body = {
  ref: Ref; length: number; chunk: number; text: boolean; sources: Ref[];
  row: Row<"history"> | Row<"speech">; n: number;
};
type Family<T> = SessionDocFamilyToken<{ value: JsonValue }, null> & { readonly data?: T };
export function family<T>(name: string): Family<T> {
  return defineDocFamily<{ value: JsonValue }, null>({
    kind: "rph.shared." + name, scope: "session", family: true, version: 1,
    initial: () => ({ value: null }), checkpointWhen: () => true,
  });
}
export const heads = family<Head>("head");
export const cuts = family<Cut>("cut");
export const seals = family<Attestation>("seal");
export const rows = family<WindowRow>("row");
export const bodies = family<Body>("body");
export const chunks = family<string>("chunk");
export const published = family<Ref>("published");
export const receipts = family<{ digest: string; ref: Ref; line?: string; receipt?: Receipt;
  identity?: string; intent?: import("../contract").EffectIntent }>("receipt");

export class Store {
  private remaining: number;
  readonly namespace: string;
  readonly limits: Limits;
  constructor(readonly options: WindowOptions, readonly s: TrustedScope, readonly auth: WindowAuthority,
    readonly seat?: Seat, readonly tx?: Tx, readonly signal?: AbortSignal) {
    check(s.host && s.user && s.principal && Object.hasOwn(s, "chat") && s.generation && s.grant?.rev &&
      s.path.space && s.path.branch && s.path.epoch && (!tx || auth.owns(tx)), "forbidden");
    this.limits = options.limits(s);
    check(Object.values(this.limits).every(n => Number.isSafeInteger(n) && n > 0), "overloaded");
    this.remaining = this.limits.nodes;
    this.namespace = hash([s.host, s.user, s.chat, s.path.space, s.path.branch,
      ...(s.grant.kind === "local" && s.path.turn ? [s.grant.digest] : [])]);
    this.live();
  }

  live() {
    check(!this.signal?.aborted, "cancelled");
    check(this.auth.current(), "forbidden");
  }
  target(address: Address) {
    this.live();
    const t = this.auth.resolve(address);
    check(t?.id && t.access && t.membership && isWindowName(t.name), "forbidden");
    check(!("id" in address) || address.id === t.id, "forbidden");
    check(!("artifact" in address) || address.artifact === t.artifact, "forbidden");
    check(t.state === "active", t.state === "retired" ? "removed" : "unknown");
    return { ...t };
  }
  require(t: Target, right: Right, field?: WindowRow | Ref, members?: Index) {
    if (right === "read" && this.auth.read) {
      check(!this.signal?.aborted, "cancelled");
      check(this.auth.read(t, field, members), "forbidden");
      return;
    }
    this.live();
    check(this.auth.allows(t, right, field), "forbidden");
  }
  async get<T>(token: Family<T>, ...key: unknown[]): Promise<T | undefined> {
    this.live();
    check(--this.remaining >= 0, "overloaded");
    const id = hash([this.namespace, ...key]);
    const doc = this.tx ? await this.tx.doc(token, id, null) : await this.seat!.harness.snapshot(token, id, this.seat!.own);
    this.live();
    return doc?.value == null ? undefined : JSON.parse(JSON.stringify(doc.value)) as T;
  }
  async put<T>(token: Family<T>, value: T, ...key: unknown[]) {
    this.live();
    check(this.tx && this.auth.owns(this.tx), "forbidden");
    check(--this.remaining >= 0 && bytes(value) <= this.limits.documentBytes, "overloaded");
    const doc = await this.tx.doc(token, hash([this.namespace, ...key]), null);
    doc.value = copyJson(value, { omitUndefinedProperties: true });
    this.live();
  }
  // Acquire the immutable chunk once. Charge the same read and, if new,
  // write visits. Recheck the writer after acquisition and after mutation.
  async chunk(digest: string, size: number, index: number, encoded: string) {
    this.live();
    check(this.tx, "forbidden");
    check(--this.remaining >= 0, "overloaded");
    const doc = await this.tx.doc(chunks, hash([this.namespace, digest, size, index]), null);
    this.live();
    if (doc.value !== null) {
      check(doc.value === encoded, "unreadable");
      return;
    }
    check(this.auth.owns(this.tx), "forbidden");
    check(--this.remaining >= 0 && bytes(encoded) <= this.limits.documentBytes, "overloaded");
    doc.value = encoded;
    this.live();
  }
  async head(t: Target) {
    this.require(t, "read");
    const h = await this.get(heads, t.id);
    check(!h?.retired, "removed");
    if (h) {
      check(h.cut.ref.digest === cutDigest(this.namespace, h.cut), "unreadable");
      check(h.cut.ref.id === t.id && h.cut.name === t.name && h.cut.life === t.life && h.cut.artifact === t.artifact);
      check(h.cut.membership === t.membership && h.cut.sections.members);
      this.require(t, "read", h.cut.ref, h.cut.sections.members);
    }
    return h;
  }
  async cut(t: Target, rev: string) {
    const c = await this.get(cuts, t.id, rev);
    check(c && c.ref.rev === rev && c.ref.id === t.id && c.artifact === t.artifact && c.life === t.life);
    check(c.ref.digest === cutDigest(this.namespace, c), "unreadable");
    this.require(t, "read", c.ref);
    return c;
  }
  async row<S extends Section>(c: Cut, section: S, n: number) {
    const i = c.sections[section];
    check(n > 0 && n <= i.count, "unreadable");
    const row = await this.get(rows, c.ref.id, section, i.key, n);
    check(row?.section === section, "unreadable");
    return row as Row<S>;
  }
  async all<S extends Section>(c: Cut, section: S) {
    const result: Row<S>[] = [];
    for (let i = 1; i <= c.sections[section].count; i++) result.push(await this.row(c, section, i));
    return result;
  }
  async body(t: Target, ref: Ref) {
    this.require(t, "read", ref);
    check(ref.id === t.id && ref.space === this.s.path.space);
    const b = await this.get(bodies, t.id, ref.rev);
    check(b && same(ref, b.ref) && same(ref, b.row.detail));
    this.require(t, "read", b.row);
    check(b.sources.every(x => this.auth.visible(x)), "forbidden");
    return b;
  }
  async slice(b: Body, from: number, to: number, extend = false) {
    check(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to && to <= b.length);
    check(to - from <= this.limits.documentBytes, "overloaded");
    check(Number.isSafeInteger(b.chunk) && b.chunk > 0, "unreadable");
    const first = Math.floor(from / b.chunk);
    const endChunk = Math.ceil(to / b.chunk);
    let text = "";
    for (let i = first; i < endChunk;) {
      // Pi tracks distinct document acquisitions in this one transaction.
      // Read a bounded group of one body's chunks between live checks.
      // Separate snapshots still need independent observations.
      const count = this.tx ? Math.min(endChunk - i, this.limits.rows) : 1;
      if (count === 1) {
        append(await this.get(chunks, b.ref.digest, b.chunk, i), i);
        i++;
        continue;
      }
      this.live();
      check((this.remaining -= count) >= 0, "overloaded");
      const docs = await Promise.all(Array.from({ length: count }, (_, n) =>
        this.tx!.doc(chunks, hash([this.namespace, b.ref.digest, b.chunk, i + n]), null)));
      this.live();
      for (const doc of docs) append(doc.value, i++);
    }
    function append(raw: JsonValue | undefined, i: number) {
      check(typeof raw === "string" && raw, "unreadable");
      const chunk = Buffer.from(raw, "base64").toString("utf16le");
      const end = Math.min(b.chunk, to - i * b.chunk);
      const extra = extend && to === (i + 1) * b.chunk && chunk.length > b.chunk;
      text += chunk.slice(Math.max(0, from - i * b.chunk), end + Number(extra));
    }
    check(text.length === to - from || (extend && text.length === to - from + 1), "unreadable");
    return text;
  }
  async value(b: Body): Promise<JsonValue> {
    const raw = await this.slice(b, 0, b.length);
    const value = b.text ? raw : JSON.parse(raw);
    check(hash(value) === b.ref.digest, "unreadable");
    return value;
  }
}

export async function access<T>(o: WindowOptions, scope: TrustedScope, mode: "read" | "write" | "project",
  run: (db: Store) => Promise<T>, signal?: AbortSignal) {
  const s = structuredClone(scope);
  check(!signal?.aborted, "cancelled");
  return o.withAuthority(s, mode, async auth => {
    check(!signal?.aborted, "cancelled");
    const held = await o.hold(s);
    try {
      const execute = async (tx?: Tx) => {
        const db = new Store(o, s, auth, held.seat, tx, signal);
        const value = await run(db);
        db.live();
        return value;
      };
      return mode === "write" ? await held.seat.harness.commit(execute, held.seat.own) : await execute();
    } finally { held.release(); }
  });
}
