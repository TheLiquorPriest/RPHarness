// §5.contracts. The Pi transaction that changes an artifact also owns its window.
// A lock or speech advances the inspection cut without changing the content identity.
// Window-specific authority is supplied privately alongside the artifact authority.
import type { Tx } from "@earendil-works/pi-durable";
import type { Attestation, JsonValue, PartChange, Ref, TrustedScope, WindowRow } from "../contract";
import type { WindowMember } from "./api";
import { isWindowName, REPLY } from "./kept";
import { bodies, check, chunks, cutDigest, cuts, encode, hash, heads, rows, same, seals, Store, WindowError,
  type Body, type Cut, type Head, type Row, type Seat, type Target, type WindowAuthority, type WindowOptions } from "./storage";

const revision = () => crypto.randomUUID();
const index = () => ({ key: revision(), count: 0, digest: hash([]) });

export function nextCut(db: Store, t: Target, before?: Cut): Cut {
  const ref = { id: t.id, rev: revision(), space: db.s.path.space, kind: "window", digest: "" };
  return {
    ref, content: before?.content ?? ref, name: t.name, life: t.life, artifact: t.artifact,
    weighty: t.weighty, membership: t.membership, previous: before?.ref, scope: db.s.path,
    n: (before?.n ?? 0) + 1, sections: before ? structuredClone(before.sections) : {
      parts: index(), locks: index(), members: index(), history: index(), speech: index(), children: index(),
    },
  };
}

export async function append(db: Store, cut: Cut, row: WindowRow) {
  const section = cut.sections[row.section];
  section.digest = hash([section.digest, row]);
  await db.put(rows, row, cut.ref.id, row.section, section.key, ++section.count);
}

export async function members(db: Store, cut: Cut, list: WindowMember[]) {
  check(list.filter(m => m.as === "owner").length === 1 && list.every(m => m.who && ["owner", "writer", "reader"].includes(m.as)) &&
    new Set(list.map(m => m.who)).size === list.length, "forbidden");
  cut.sections.members = index();
  for (const { who, as } of list) await append(db, cut, { section: "members", who, as });
}

export async function start(db: Store, t: Target, expected?: WindowMember[]) {
  db.require(t, "create");
  const cut = nextCut(db, t);
  const initial = db.auth.initial(t);
  check(!expected || same(initial.members, expected), "forbidden");
  await members(db, cut, initial.members);
  for (const name of initial.children) {
    check(isWindowName(name) && name.startsWith(t.name + "/"));
    await append(db, cut, { section: "children", name });
  }
  return cut;
}

export async function save(db: Store, t: Target, cut: Cut, retired?: true) {
  // Only the owning transaction can publish a cut. Recheck the namespace at the last write.
  check(same(t, db.target({ id: t.id })));
  cut.ref.digest = cutDigest(db.namespace, cut);
  await db.put(cuts, cut, t.id, cut.ref.rev);
  await db.put(heads, { cut, retired }, t.id);
}

async function body(db: Store, cut: Cut, value: JsonValue, sources: Ref[], row: Body["row"]) {
  check(sources.every(r => db.auth.visible(r)), "forbidden");
  const text = typeof value === "string";
  const raw = text ? value : encode(value);
  check(raw.isWellFormed() && Buffer.byteLength(raw) <= db.limits.documentBytes, "overloaded");
  const ref = row.detail;
  const chunk = db.limits.chunk;
  // Fixed UTF-16 addressing even for a pair straddling two documents. Chord normalizes
  // lone surrogates in JSON strings, so store the exact code units as bytes.
  for (let i = 0; i * chunk < raw.length; i++) {
    const end = (i + 1) * chunk;
    const extra = /[\uD800-\uDBFF]/.test(raw[end - 1] ?? "") ? 1 : 0;
    const encoded = Buffer.from(raw.slice(i * chunk, end + extra), "utf16le").toString("base64");
    const prior = await db.get(chunks, ref.digest, chunk, i);
    if (prior === undefined) await db.put(chunks, encoded, ref.digest, chunk, i);
    else check(prior === encoded, "unreadable");
  }
  await db.put(bodies, { ref, text, length: raw.length, chunk, sources, row, n: cut.n }, ref.id, ref.rev);
  await append(db, cut, row);
}

export async function speak(db: Store, cut: Cut, text: string, from: string, sources: Ref[]) {
  const id = "l" + (cut.sections.speech.count + 1);
  const detail = { ...cut.ref, kind: "window-speech", rev: revision(), digest: hash(text) };
  await body(db, cut, text, sources, { section: "speech", id, from, detail, at: db.options.now(), turn: db.s.path.turn ?? "" });
  return id;
}

export async function replaceParts(db: Store, t: Target, cut: Cut, changes: PartChange[], reason?: Ref,
  orderedKeys?: readonly string[]) {
  check(changes.length <= db.limits.nodes && new Set(changes.map(c => c.key)).size === changes.length);
  const prior = await db.all(cut, "parts");
  const parts = new Map(prior.map(p => [p.name, p]));
  // Only part declarations supply an order. A field edit keeps the original
  // insertion order, including the positions of the fields it replaces.
  const merged = new Set(parts.keys());
  for (const change of changes) merged.add(change.key);
  check(orderedKeys === undefined || (Array.isArray(orderedKeys) && orderedKeys.length === merged.size));
  const keys = Array.from(orderedKeys ?? merged);
  for (const key of keys) check(merged.delete(key));
  check(!merged.size);
  let changed = false;
  for (const { key, value, sources } of changes) {
    check(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(key));
    const old = parts.get(key);
    const detail: Ref = { ...cut.ref, kind: "window-part", part: key, rev: revision(), digest: hash(value) };
    changed ||= detail.digest !== old?.detail.digest;
    const version = (old?.version ?? 0) + 1;
    const row: Row<"history"> = { section: "history", part: key, version, by: db.s.principal,
      at: db.options.now(), turn: db.s.path.turn ?? "", reasonRef: reason, detail };
    const nested = t.artifact ? db.auth.references(t, key, value) : [];
    await body(db, cut, value, [...sources, ...nested], row);
    parts.set(key, { section: "parts", name: key, order: old?.order ?? parts.size + 1, version, detail });
  }
  check(!cut.previous || changed);
  cut.sections.parts = index();
  cut.content = cut.ref;
  const refs: Ref[] = [];
  for (const [i, key] of keys.entries()) {
    const p = { ...parts.get(key)!, order: i + 1 };
    db.require(t, "read", p);
    await db.body(t, p.detail);
    await append(db, cut, p);
    refs.push(p.detail);
  }
  return refs;
}

export function writable(h: Head | undefined, t: Target) {
  check(!h || (!h.pin && !h.retired && h.cut.membership === t.membership));
}

async function write(db: Store, id: string, previous: Ref | undefined, changes: PartChange[], reason?: Ref,
  orderedKeys?: readonly string[]) {
  const t = db.target({ artifact: id });
  check(t.name !== REPLY && !t.name.startsWith(REPLY + "/"), "forbidden");
  const h = await db.head(t);
  writable(h, t);
  check(same(previous, h?.cut.content));
  const proof = previous && await db.get(seals, t.id, previous.rev);
  check(!!proof === !!reason);
  if (proof) {
    db.require(t, "amend", proof.ref);
    check(reason && db.auth.visible(reason), "forbidden");
    const parts = (await db.all(h!.cut, "parts")).map(p => p.detail);
    check(db.auth.proof(t, previous!, proof, parts), "forbidden");
  } else db.require(t, h ? "revise" : "create", previous);
  const cut = h ? nextCut(db, t, h.cut) : await start(db, t);
  cut.sections.locks = index();
  const parts = await replaceParts(db, t, cut, changes, reason, orderedKeys);
  await save(db, t, cut);
  return { window: cut.content, parts };
}

async function validate(db: Store, window: Ref, parts: Ref[], lock?: Attestation) {
  const t = db.target({ id: window.id });
  const h = await db.head(t);
  check(h && t.artifact && h.cut.membership === t.membership);
  // A pinned binding may still use an older immutable content revision.
  const c = await db.cut(t, window.rev);
  check(same(c.content, window) && c.membership === t.membership && c.sections.parts.count === parts.length);
  for (const [i, part] of parts.entries()) {
    const row = await db.row(c, "parts", i + 1);
    check(row.order === i + 1 && row.name === part.part && same(row.detail, part));
    db.require(t, "read", row);
    await db.value(await db.body(t, part));
  }
  const actual = await db.get(seals, t.id, window.rev);
  check(same(actual, lock));
  if (actual) check(db.auth.proof(t, window, actual, parts), "forbidden");
  return { h, t };
}

async function lockContent(db: Store, window: Ref, parts: Ref[], proof: Attestation) {
  const { h, t } = await validate(db, window, parts);
  writable(h, t);
  db.require(t, "lock", window);
  check(same(h.cut.content, window) && proof.kind === "lock" && proof.by === db.s.principal &&
    proof.artifact.kind === "artifact" && proof.artifact.id === t.artifact && proof.artifact.space === window.space &&
    proof.ref.kind === "attestation" && proof.ref.digest === proof.digest && proof.ref.id === t.artifact &&
    proof.ref.space === window.space && same(proof.scope, db.s.path) && db.auth.proof(t, window, proof, parts));
  const cut = nextCut(db, t, h.cut);
  await append(db, cut, { section: "locks", by: proof.by, at: proof.at });
  await db.put(seals, proof, t.id, window.rev);
  await save(db, t, cut);
}

// Lock and speech advance the inspection head while retaining the original
// content identity. Neither a historical cut nor its validity proves freshness.
async function currentContent(db: Store, window: Ref) {
  check(window.kind === "window" && window.space === db.s.path.space);
  const t = db.target({ id: window.id });
  const h = await db.head(t);
  check(t.artifact && h && same(h.cut.content, window) && same(h.cut.scope, db.s.path));
  const c = await db.cut(t, window.rev);
  check(same(c.ref, window) && same(c.content, window) && same(c.scope, db.s.path) && c.membership === t.membership);
  for (const section of ["members", "parts"] as const) {
    const index = c.sections[section];
    check(same(index, h.cut.sections[section]) && Number.isSafeInteger(index.count) && index.count >= 0);
    let digest = hash([]);
    for (let n = 1; n <= index.count; n++) {
      const row = await db.row(c, section, n);
      db.require(t, "read", row);
      if (row.section === "parts") {
        check(row.order === n && row.detail.kind === "window-part" && row.detail.part === row.name);
        await db.value(await db.body(t, row.detail));
      }
      digest = hash([digest, row]);
    }
    check(digest === index.digest);
  }
  // Snapshot reads are individually consistent. Reject a head change while
  // walking its immutable rows. During a write both lookups use the same Tx.
  check(same(h, await db.head(t)));
  db.require(t, "read", window);
  db.live();
}

async function pin(db: Store, window: Ref, fence: string, held: boolean) {
  const t = db.target({ id: window.id });
  check(t.artifact && fence && window.kind === "window" && window.space === db.s.path.space);
  const owner = db.auth.pinOwner(fence);
  const allowed = () => {
    db.require(t, held ? "pin" : "release", held ? window : undefined);
    check(db.auth.pin(t, window, fence, held), "forbidden");
    db.live();
  };
  allowed();
  // Releasing the exact pin is independent of ordinary content disclosure.
  // Recovery holds no read grant and cannot inspect an arbitrary window.
  const h = held ? await db.head(t) : await db.get(heads, t.id);
  check(h && h.cut.ref.id === t.id && h.cut.artifact === t.artifact &&
    h.cut.ref.digest === cutDigest(db.namespace, h.cut));
  const expected = { fence, window, head: h.cut.ref, owner };
  if (held) {
    writable(h, t);
    const cut = await db.cut(t, window.rev);
    check(same(window, cut.ref) && same(window, cut.content) && cut.membership === t.membership);
    h.pin = expected;
  } else {
    check(same(h.pin, expected));
    delete h.pin;
  }
  await db.put(heads, h, t.id);
  allowed();
}

export type Existing = { tx: Tx; seat: Seat; scope: TrustedScope; auth: WindowAuthority };

// Structurally implements the artifact writer's private WindowBridge. The caller supplies
// its Refusal constructor at assembly so a failed write unwinds the whole transaction.
export function windowBridge(o: WindowOptions, scope: TrustedScope, auth: WindowAuthority,
  refusal: (code: "stale" | "forbidden" | "unresolved") => Error) {
  const s = structuredClone(scope);
  async function run<T>(tx: Tx | undefined, fn: (db: Store) => Promise<T>, denied?: () => T): Promise<T> {
    try {
      if (tx) return await fn(new Store(o, s, auth, undefined, tx));
      const held = await o.hold(s);
      try { return await fn(new Store(o, s, auth, held.seat)); }
      finally { held.release(); }
    } catch (e) {
      if (!(e instanceof WindowError)) throw e;
      if (denied) return denied();
      throw refusal(e.code === "stale" || e.code === "forbidden" ? e.code : "unresolved");
    }
  }
  async function verify(tx: Tx, fn: (db: Store) => Promise<unknown>) {
    // Never turn a partial Tx failure into a normal return.
    await run(tx, fn);
    return true;
  }
  return {
    write: (tx: Tx, id: string, previous: Ref | undefined, changes: PartChange[], reason?: Ref,
      orderedKeys?: readonly string[]) => run(tx, db => write(db, id, previous, changes, reason, orderedKeys)),
    lock: (tx: Tx, window: Ref, parts: Ref[], proof: Attestation) => verify(tx, db => lockContent(db, window, parts, proof)),
    async current(input: Ref, tx?: Tx) {
      const window = { ...input };
      const valid = await run(tx, async db => {
        await currentContent(db, window);
        return true;
      }, () => false);
      return valid && auth.current();
    },
    valid: (window: Ref, parts: Ref[], lock: Attestation | undefined, tx?: Tx) =>
      run(tx, async db => {
        try {
          await validate(db, window, parts, lock);
          return true;
        } catch (e) {
          if (e instanceof WindowError) return false;
          throw e;
        }
      }),
    identified(window: Ref, name: string) {
      const t = auth.resolve({ name });
      return auth.current() && t?.state === "active" && !!t.artifact && window.kind === "window" &&
        window.space === s.path.space && window.id === t.id && auth.allows(t, "read", window);
    },
    value(part: Ref, tx?: Tx) {
      return run(tx, async db => {
        const t = db.target({ id: part.id });
        check(t.artifact && part.kind === "window-part", "forbidden");
        check(await db.head(t));
        return db.value(await db.body(t, part));
      });
    },
    slice(part: Ref, from: number, to: number) {
      return run(undefined, async db => {
        const t = db.target({ id: part.id });
        check(t.artifact && part.kind === "window-part", "forbidden");
        check(await db.head(t));
        return db.slice(await db.body(t, part), from, to);
      });
    },
    pin(tx: Tx, input: Ref, fence: string, held: boolean) {
      const window = { ...input };
      return verify(tx, db => pin(db, window, fence, held));
    },
  };
}
