// §5.recovery. Carry a proved release within one Pi seat. The source remains
// immutable. A branch gets fresh identities and independently admitted members,
// never inherited authority, tasks or attestations.
import type { CarryWindowsOptions, PartChange, Ref, ReleaseCut, TrustedChatScope } from "../contract";
import { nextCut, replaceParts, save, speak, start, type Existing } from "./commit";
import { isCarryableTurnWindow, REPLY } from "./kept";
import { bytes, check, hash, receipts, same, Store, type Target, type WindowAuthority, type WindowOptions } from "./storage";

export interface Carry {
  from: TrustedChatScope;
  source: WindowAuthority;
  sourceOptions?: WindowOptions;
  options: CarryWindowsOptions;
  op: string;
  index: number;
  // Verify the complete paired cut, destination, selected source and action fence.
  authorize(existing: Existing, cut: ReleaseCut, window: Ref, target: Target): Promise<boolean>;
  // For a contracted destination, import through inTransaction().create with the
  // authorized definition and retain the source link. No copied lock or signature.
  create?(existing: Existing, target: Target, parts: PartChange[], origin: Ref): Promise<Ref>;
  settle(existing: Existing, source: Ref, destination: Ref): Promise<boolean>;
}

/** Capture alongside the other release positions, under their existing Pi Tx. */
export async function windowCut(o: WindowOptions, existing: Existing, names: readonly string[]) {
  const db = new Store(o, existing.scope, existing.auth, existing.seat, existing.tx);
  const windows: Ref[] = [];
  const parts: Ref[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const t = db.target({ name });
    check(!seen.has(t.id));
    seen.add(t.id);
    const h = await db.head(t);
    check(h, "unknown");
    windows.push(h.cut.ref);
    for (const row of await db.all(h.cut, "parts")) {
      db.require(t, "read", row);
      await db.body(t, row.detail);
      parts.push(row.detail);
    }
  }
  return { windows, parts };
}

export async function carryShared(o: WindowOptions, existing: Existing, ref: Ref, carry: Carry) {
  const { scope, tx, seat, auth } = existing;
  const { from, source, options, op, index } = carry;
  const before = new Store(carry.sourceOptions ?? o, from, source, seat, tx);
  const after = new Store(o, scope, auth, seat, tx);
  const cut = options.cut;
  check(cut?.state === "complete" && cut.prepare && cut.completion && cut.lead && same(cut.scope, from.path) &&
    (options.asOf === undefined || options.asOf === "release") && op && Number.isSafeInteger(index) && index >= 0,
  "unknown");
  check(scope.user === from.user && scope.host === from.host && scope.path.space === from.path.space &&
    from.turn && from.path.turn === from.turn && scope.path.turn && !same(scope.path, from.path), "forbidden");
  check(bytes(cut) <= before.limits.documentBytes && cut.windows.filter(w => same(w, ref)).length === 1);
  const old = before.target({ id: ref.id });
  before.require(old, "carry", ref);
  const h = await before.head(old);
  check(h && !h.pin);
  const c = await before.cut(old, ref.rev);
  const name = c.name;
  const selected = options.names?.some(n => name === n || name.startsWith(n + "/"));
  check(same(ref, c.ref) && name !== REPLY && !name.startsWith(REPLY + "/") &&
    (isCarryableTurnWindow(name) || (c.life === "scene" && selected)) && selected !== false, "forbidden");
  const t = after.target({ name });
  after.require(t, "carry");
  check(old.id !== t.id && t.name === name && t.life === c.life && !!t.artifact === !!old.artifact &&
    await carry.authorize(existing, cut, ref, t), "forbidden");
  const digest = hash([scope, from, options, ref, t.id]);
  const memo = await after.get(receipts, op, index);
  const current = await after.head(t);
  if (memo) {
    check(memo.digest === digest && current && same((await after.cut(t, memo.ref.rev)).ref, memo.ref));
    return memo.ref;
  }
  check(!current);
  const parts: PartChange[] = [];
  const expected = cut.parts.filter(r => r.id === old.id);
  for (const row of await before.all(c, "parts")) {
    before.require(old, "carry", row);
    check(same(expected[parts.length], row.detail));
    const b = await before.body(old, row.detail);
    parts.push({ key: row.name, value: await before.value(b), sources: [row.detail, ...b.sources] });
  }
  check(expected.length === parts.length);
  let made;
  if (t.artifact) {
    check(carry.create, "forbidden");
    const content = await carry.create(existing, t, parts, ref);
    const result = await after.head(t);
    check(result && same(result.cut.content, content) && !result.cut.sections.locks.count);
    made = nextCut(after, t, result.cut);
  } else {
    made = await start(after, t);
    await replaceParts(after, t, made, parts);
  }
  made.origin = ref;
  for (let i = 1; i <= c.sections.speech.count; i++) {
    const row = await before.row(c, "speech", i);
    before.require(old, "carry", row);
    const b = await before.body(old, row.detail);
    const text = await before.value(b);
    check(typeof text === "string");
    await speak(after, made, text, row.from, [row.detail, ...b.sources]);
  }
  await save(after, t, made);
  await after.put(receipts, { digest, ref: made.ref }, op, index);
  check(await carry.settle(existing, ref, made.ref), "forbidden");
  before.live();
  after.live();
  return made.ref;
}
