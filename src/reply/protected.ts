// The view is a projection of the committed Pi head. It has no file writer.
// Only the owning transaction can change a part or the release frontier.
import type { AgentRef, Receipt, Ref, ReleaseCut, WindowRow } from "../contract";
import type { ReplyWindow } from "../windows/api";
import type { WindowWriter } from "../windows/actions";
import { check, family, same, Store } from "../windows/storage";
import { isPartName, type DraftPart } from "./draft";

type Meta = Omit<DraftPart, "text" | "held"> & { ref: Ref; revision: number };
export type Frontier = {
  window?: Ref;
  parts: Meta[];
  next: number;
  pending?: string;
  last?: string;
  done?: string;
};
export type Placement = {
  cut: ReleaseCut; part: Ref; order: number; text: string; receipt: Receipt; final: boolean; names: string[];
};
export const frontier = family<Frontier>("reply");
export const placements = family<Placement>("placement");

export async function state(db: Store) {
  const t = db.target({ name: "reply" });
  check(t.name === "reply" && t.life === "turn" && !t.artifact && "turn" in db.s && db.s.turn && db.s.turn === db.s.path.turn, "forbidden");
  const found = await db.get(frontier, t.id);
  const head = await db.head(t);
  check(same(head?.cut.ref, found?.window) && (!head || same(head.cut.scope, db.s.path)));
  const value = found ?? { parts: [], next: 0 };
  const parts: DraftPart[] = [];
  const fields: WindowRow[] = [];
  const sources: Ref[] = [];
  if (head) {
    const rows = await db.all(head.cut, "parts");
    check(rows.length === value.parts.length && rows.length <= db.limits.scan, "overloaded");
    let left = db.limits.bytes;
    for (const [i, row] of rows.entries()) {
      db.require(t, "read", row);
      const { ref, revision: _, ...meta } = value.parts[i]!;
      check(same(row.detail, ref) && meta.name === row.name && meta.order === i + 1);
      const body = await db.body(t, ref);
      fields.push(row, body.row);
      sources.push(...body.sources);
      check(body.length <= left, "overloaded");
      const text = await db.value(body);
      check(typeof text === "string" && (left -= Buffer.byteLength(text)) >= 0, "overloaded");
      parts.push({ ...meta, text });
    }
  }
  db.live();
  return { t, value, parts, fields, sources };
}

export const recordDraft: NonNullable<WindowWriter["draft"]> = async (e, cmd, window, refs, options) => {
  const db = new Store(options, e.scope, e.auth, e.seat, e.tx);
  const t = db.target({ name: "reply" });
  const old = await db.get(frontier, t.id);
  const a = cmd.action;
  check(t.name === "reply" && t.life === "turn" && window.id === t.id && e.scope.path.turn &&
    (a.kind === "make" || a.kind === "write") && !("owner" in a.by) &&
    !old?.done && !old?.pending && (old?.window?.rev ?? null) === cmd.expected &&
    (a.kind === "make") === !old && refs.length <= db.limits.scan, "forbidden");
  const by = a.by;
  const parts = refs.map((ref, i): Meta => {
    const before = old?.parts[i];
    const name = ref.part;
    check(name && isPartName(name) && (!before || before.name === name));
    if (a.kind === "write" && a.part !== name) {
      check(before && same(before.ref, ref));
      return before;
    }
    check(before?.releasedAt === undefined && ref.id === window.id, "forbidden");
    return { name, ref, by, order: i + 1, beats: before?.beats, revision: (before?.revision ?? 0) + 1,
      edits: (before?.edits ?? 0) + Number(!!before),
      since: before && a.kind === "write" ? [...before.since, a.change] : [] };
  });
  check(!old || parts.length >= old.parts.length && a.kind === "write" && parts.some(p => p.name === a.part));
  await db.put(frontier, { ...old, window, parts, next: old?.next ?? 0 }, t.id);
  return true;
};

export function protectedView(allowed: (current: Awaited<ReturnType<typeof state>>) => boolean) {
  let current: Awaited<ReturnType<typeof state>> | undefined;
  const held = new Map<string, NonNullable<DraftPart["held"]>>();
  const seen = new Map<string, number>();
  function read() {
    if (!current) return;
    check(allowed(current), "forbidden");
    return current;
  }
  function parts() {
    return (read()?.parts ?? []).map(p => structuredClone({ ...p, held: held.get(p.name),
      since: p.since.slice(seen.get(p.name) ?? 0) }));
  }
  const denied = (): never => { throw new Error("forbidden"); };
  const view: ReplyWindow = {
    parts, part: name => parts().find(p => p.name === name),
    isReleased: name => view.part(name)?.releasedAt !== undefined,
    get released() { return !!read()?.value.done; },
    file: () => undefined,
    made() {}, out() { if (!view.released) denied(); },
    markReleased(names) { if (!names.every(n => view.isReleased(n))) denied(); },
    write: denied, edit: denied,
    revision: name => read()?.value.parts.find(p => p.name === name)?.revision ?? 0,
    hold(name, thing) {
      const p = view.part(name);
      if (p) held.set(name, { thing, edits: p.edits });
    },
    adoptWritten(name, by) {
      const p = view.part(name);
      if (!p || !same(p.by, by)) return;
      seen.set(name, p.since.length + (seen.get(name) ?? 0));
      return p;
    },
    seen() {
      const changes = parts().filter(p => p.since.length).map(p => ({ part: p.name, edits: p.since }));
      for (const p of read()?.parts ?? []) seen.set(p.name, p.since.length);
      return changes;
    },
    joined: between => view.joinParts(parts(), between),
    joinParts: (items, between) => items.map(p => p.text.replace(/^\s*\n/, "").trimEnd()).filter(t => t.trim()).join(between),
  };
  return { view, snapshot: () => read()?.value, install(next: Awaited<ReturnType<typeof state>>) {
    for (const part of next.parts) if (!part.since.length) seen.delete(part.name);
    current = next;
  }, invalidate() { current = undefined; } };
}
