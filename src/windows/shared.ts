// §5.contracts. Adapter from the existing shared-window tools and speech paths to
// Pi cuts. Inspecting a window grants no right to seat anyone or run a command.
// The host binds one reader for actorless methods and resolves tool checkpoints.
import type { AgentRef, SharedWindowView, ToolAdmission, TrustedScope } from "../contract";
import { commitWindow, type Action, type Command, type WindowWriter } from "./actions";
import type { MemberRole, ReplyWindow, SharedWindows, WindowAnswer, WindowChange } from "./api";
import { hearers, laidOut, partText } from "./kept";
import type { KeptLayout } from "./open";
import { visible } from "./pages";
import { access, bytes, check, heads, WindowError, type Cut, type Store, type Target, type WindowOptions } from "./storage";

export interface WindowRun {
  writer: WindowWriter;
  reader(by?: AgentRef): TrustedScope;
  // An agent, role or reference is never a credential. Resolve an actual durable
  // operation or owner press. An unbound bare request must return undefined.
  checkpoint(action: Action, admission?: ToolAdmission): Promise<{
    scope: TrustedScope; command: Omit<Command, "action" | "admission">;
  } | undefined>;
  role(by: AgentRef, name: string): MemberRole | undefined;
  writes(by: AgentRef): Promise<string[]>;
  ownsMember(owner: AgentRef, key: string): Promise<boolean>;
  legacy(scope: TrustedScope, name: string): Promise<SharedWindowView | undefined>;
  // Supplied by the turn's one protected reply producer, never a second draft.
  reply(): ReplyWindow;
  settled(): Promise<void>;
}

async function membership(db: Store, t: Target, cut: Cut) {
  const list = await db.all(cut, "members");
  for (const row of list) db.require(t, "read", row);
  const owner = list.find(r => r.as === "owner");
  check(owner, "unknown");
  return { owner: owner.who, writers: list.filter(r => r.as === "writer").map(r => r.who),
    readers: list.filter(r => r.as === "reader").map(r => r.who) };
}

async function whole(db: Store, t: Target, c: Cut) {
  const view: SharedWindowView = { name: c.name, life: c.life, weighty: c.weighty, members: await membership(db, t, c),
    parts: [], conversation: [], inside: [], lock: null };
  for (const row of await db.all(c, "children")) if (await visible(db, t, row)) view.inside.push(row.name);
  const parts = new Map<string, SharedWindowView["parts"][number]>();
  for (const row of await db.all(c, "parts")) {
    if (!await visible(db, t, row)) continue;
    const part = { name: row.name, order: row.order, versions: [] };
    parts.set(row.name, part);
    view.parts.push(part);
  }
  for (const row of await db.all(c, "locks")) {
    db.require(t, "read", row);
    const lock = { at: row.at, by: row.by };
    if (!row.part) view.lock = lock;
    else {
      const part = parts.get(row.part);
      if (part) part.lock = lock;
    }
  }
  // Compatibility read only. Page and range callers never enter this path.
  let remaining = db.limits.documentBytes;
  for (const section of ["history", "speech"] as const) {
    for (let i = 1; i <= c.sections[section].count; i++) {
      const row = await db.row(c, section, i);
      if (!await visible(db, t, row)) continue;
      const b = await db.body(t, row.detail);
      check(b.length <= remaining, "overloaded");
      const text = await db.slice(b, 0, b.length);
      remaining -= bytes(text);
      check(remaining >= 0, "overloaded");
      const { at, turn } = row;
      if (row.section === "history") {
        parts.get(row.part)?.versions.push({ version: row.version, by: row.by, at, turn, text });
      } else view.conversation.push({ id: row.id, from: row.from, at, turn, text, source: row.detail });
    }
  }
  check(bytes(view) <= db.limits.documentBytes, "overloaded");
  return view;
}

async function fileOnly(db: Store, name: string) {
  const t = db.auth.resolve({ name });
  if (t?.state !== "legacy") return;
  db.require(t, "read");
  check(t.id && !t.artifact && !await db.get(heads, t.id), "forbidden");
  return t;
}

async function view(db: Store, name: string, legacy: WindowRun["legacy"], rev?: string) {
  const old = rev === undefined && await fileOnly(db, name);
  if (old) return legacy(db.s, old.name);
  const t = db.target({ name });
  const h = await db.head(t);
  if (!h) return;
  return whole(db, t, rev ? await db.cut(t, rev) : h.cut);
}

export function readShared(o: WindowOptions, s: TrustedScope, name: string, legacy: WindowRun["legacy"], rev?: string) {
  return access(o, s, "read", db => view(db, name, legacy, rev));
}

async function since(db: Store, name: string, seen: number) {
  if (await fileOnly(db, name)) return [];
  const t = db.target({ name });
  const h = await db.head(t);
  const out: WindowChange[] = [];
  if (!h) return out;
  const c = h.cut;
  let remaining = db.limits.documentBytes;
  for (const section of ["history", "speech"] as const) {
    for (let n = c.sections[section].count; n > 0; n--) {
      const row = await db.row(c, section, n);
      if (!await visible(db, t, row)) continue;
      const b = await db.body(t, row.detail);
      if (b.n <= seen) break;
      check(b.length <= remaining, "overloaded");
      const text = await db.slice(b, 0, b.length);
      remaining -= bytes(text);
      check(remaining >= 0, "overloaded");
      const change = { window: c.name, from: seen, to: b.n };
      if (row.section === "history") out.push({ ...change, part: row.part, by: row.by, text });
      else out.push({ ...change, by: row.from, said: [{ id: row.id, source: row.detail, text, from: row.from, at: row.at, turn: row.turn }] });
    }
  }
  return out.reverse().sort((a, b) => a.to - b.to);
}

export function sharedWindows(run: WindowRun, layout?: () => Promise<KeptLayout | undefined>, admission?: ToolAdmission): SharedWindows {
  const answer = async (s: TrustedScope, name: string, rev?: string): Promise<WindowAnswer> => {
    try {
      const view = await readShared(run.writer, s, name, run.legacy, rev);
      return view ? { ok: view } : { refused: "no_window", window: name };
    } catch (e) {
      if (!(e instanceof WindowError)) throw e;
      return { refused: "not_member", window: name };
    }
  };
  const change = async (action: Action) => {
    const request = await run.checkpoint(action, admission);
    check(request, "forbidden");
    const { scope, command } = request;
    const result = await commitWindow(run.writer, scope, { ...command, action, admission });
    return { scope, ...result };
  };
  const apply = async (a: Action): Promise<WindowAnswer> => {
    try {
      const { scope, cut, receipt } = await change(a);
      return { ...await answer(scope, cut.name, cut.ref.rev), receipt };
    } catch (e) {
      if (!(e instanceof WindowError)) throw e;
      return { refused: e.code === "forbidden" ? "not_writer" : e.code === "stale" ? "stale" : "unavailable", window: a.name };
    }
  };
  return {
    forCall: a => sharedWindows(run, layout, a),
    async reopen(by, name) {
      try {
        const result = await access(run.writer, run.reader(by), "read", async db => {
          const t = db.auth.resolve({ name });
          if (t?.state !== "legacy" && t?.opening !== "inspect") return;
          const ok = await view(db, name, run.legacy);
          check(ok, "unknown");
          return { ok };
        });
        return result ?? apply({ kind: "reopen", by, name });
      } catch (e) {
        if (!(e instanceof WindowError)) throw e;
        return { refused: "not_member", window: name };
      }
    },
    make: (by, name, made) => apply({ kind: "make", by, name, made }),
    write: (by, name, part, edit, reason) => apply({ kind: "write", by, name, part, change: edit, reason }),
    lock: (by, name, part) => apply({ kind: "lock", by, name, part }),
    members: (by, name, change) => apply({ kind: "members", by, name, change }),
    async say(by, name, text) {
      try {
        const { scope, cut, line, replay, receipt } = await change({ kind: "say", by, name, text });
        check(line);
        const members = await access(run.writer, scope, "read", async db => {
          const t = db.target({ name });
          const h = await db.head(t);
          check(h && h.cut.membership === cut.membership);
          return membership(db, t, cut);
        });
        return { line, members, receipt, replay, hear: replay ? [] : hearers(members, "owner" in by ? undefined : by.key), weighty: cut.weighty };
      } catch (e) {
        if (!(e instanceof WindowError)) throw e;
        return { refused: "not_member", window: name };
      }
    },
    read: (by, name) => answer(run.reader(by), name),
    async owner(name) {
      const result = await answer(run.reader(), name);
      return "ok" in result ? result.ok.members.owner : undefined;
    },
    async text(by, name, part) {
      const result = await answer(run.reader(by), name);
      if (!("ok" in result) || (part && partText(result.ok, part) === undefined)) return;
      const role = run.role(by, name);
      if (role) return laidOut(result.ok, role, await layout?.(), part).text;
    },
    since: (name, seen) => access(run.writer, run.reader(), "read", db => since(db, name, seen)),
    role: (by, name) => run.role(by, name),
    writes: by => run.writes(by),
    ownsMember: (by, key) => run.ownsMember(by, key),
    reply: () => run.reply(),
    settled: () => run.settled(),
    // Stock carry uses the exact cut. Never advertise a legacy timestamp as proof.
    turnWatermarks: () => ({}),
  };
}
