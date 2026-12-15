// §5.contracts, §5.recovery. Every admitted shared-window effect compares the
// physical head and records its outcome and producer checkpoint in the same Pi Tx.
// A contracted body can only change through the artifact service in this transaction.
import type { AgentRef, Receipt, Ref, ToolAdmission, TrustedScope } from "../contract";
import { mend, type PartEdit } from "../reply/draft";
import type { SharedWindows, WindowMember } from "./api";
import { append, members, nextCut, replaceParts, save, speak, start, writable, type Existing } from "./commit";
import { isWindowName, memberOf, REPLY } from "./kept";
import { access, bytes, check, hash, receipts, same, seals, Store, type Cut, type Target, type WindowOptions } from "./storage";

type BodyChange =
  | { kind: "make"; made: Parameters<SharedWindows["make"]>[2] }
  | { kind: "write"; part: string; change: PartEdit; reason?: string }
  | { kind: "lock"; part?: string };
export type Action = { name: string; by: AgentRef | { owner: true } } & (BodyChange
  | { kind: "members"; change: Parameters<SharedWindows["members"]>[2] }
  | { kind: "say"; text: string }
  | { kind: "into"; part: string; text: string; life: Target["life"] }
  | { kind: "move"; to: string }
  | { kind: "retire" | "reopen" });
export type Command = {
  action: Action; op: string; index: number; expected: string | null;
  admission?: ToolAdmission; sources: Ref[]; reason?: Ref;
};
export interface WindowWriter extends WindowOptions {
  // Compare the entire persisted request, actor, generation, basis, authority and any
  // required action fence. A replay only grants access to an existing receipt.
  authorize(existing: Existing, target: Target, command: Command, replay: boolean): Promise<boolean>;
  receipt?(existing: Existing, command: Command, proposed: Receipt, cut: Cut): Promise<Receipt>;
  settle(existing: Existing, target: Target, command: Command, receipt: Receipt, cut: Cut): Promise<boolean>;
  // Optional typed translation into the private artifact service. No raw string fallback.
  artifact?(existing: Existing, target: Target, command: Command): Promise<Ref>;
  // The real draft producer must verify the accepted part, release state and fence
  // and checkpoint its pointer here. No file writes, rendering or emission in a Tx.
  draft?(existing: Existing, command: Command, window: Ref, parts: Ref[], options: WindowOptions): Promise<boolean>;
}

function changed(list: WindowMember[], add: WindowMember[], remove: string[]) {
  const held = new Map(list.map(m => [m.who, m]));
  for (const who of remove) {
    check(held.get(who)?.as !== "owner", "forbidden");
    held.delete(who);
  }
  for (const m of add) {
    check(m.as !== "owner" && held.get(m.who)?.as !== "owner", "forbidden");
    held.set(m.who, m);
  }
  return Array.from(held.values());
}

async function plain(db: Store, t: Target, before: Cut | undefined, a: Action & BodyChange, cmd: Command) {
  if (a.kind === "make") {
    check(!before && a.made.life === t.life && a.made.weighty === t.weighty && !("owner" in a.by));
    const owner: WindowMember = { who: memberOf(a.by), as: "owner" };
    const c = await start(db, t, changed([owner], a.made.members ?? [], []));
    await replaceParts(db, t, c, (a.made.parts ?? []).map(p => ({ key: p.name, value: p.text, sources: cmd.sources })));
    return c;
  }
  check(before);
  const c = nextCut(db, t, before);
  const parts = await db.all(c, "parts");
  const old = parts.find(p => p.name === a.part);
  const locks = await db.all(c, "locks");
  const locked = locks.some(l => l.part === undefined || l.part === a.part);
  if (a.kind === "lock") {
    check(!locked && (!a.part || old));
    await append(db, c, { section: "locks", by: db.s.principal, at: db.options.now(), part: a.part });
  } else {
    if (locked) {
      db.require(t, "amend", c.content);
      check(cmd.reason && db.auth.visible(cmd.reason) && a.reason?.trim(), "forbidden");
    }
    check(old || "text" in a.change);
    const text = old ? await db.value(await db.body(t, old.detail)) : "";
    check(typeof text === "string");
    const result = mend(text, a.change);
    check(result.ok);
    await replaceParts(db, t, c, [{ key: a.part, value: result.text, sources: cmd.sources }], cmd.reason);
  }
  return c;
}

export async function transact(o: WindowWriter, existing: Existing, request: Command) {
  const { tx, scope, seat, auth } = existing;
  const db = new Store(o, scope, auth, seat, tx);
  check(bytes(request) <= db.limits.documentBytes, "overloaded");
  const cmd = structuredClone(request);
  const { action, op, index, admission } = cmd;
  // Keep the admitted into request intact for replay, including the original CAS.
  const a: Action = action.kind !== "into" ? action : cmd.expected === null
    ? { kind: "make", name: action.name, by: action.by, made: { life: action.life, parts: [{ name: action.part, text: action.text }] } }
    : { kind: "write", name: action.name, by: action.by, part: action.part, change: { text: action.text } };
  check(op && Number.isSafeInteger(index) && index >= 0 && isWindowName(a.name) && (a.kind === "say" || !("owner" in a.by)), "forbidden");
  if (admission) check(same(scope, admission.scope) && op === admission.op && admission.invocation &&
    admission.intents.some(i => i.op === op && i.index === index && i.actor === scope.principal && same(i.basis, admission.basis) &&
      same(i.origin, admission.work)), "forbidden");
  const t = db.target({ name: a.name });
  const h = await db.head(t);
  const digest = hash([scope, cmd, t.id]);
  const prior = await db.get(receipts, op, index);
  check(await o.authorize(existing, t, cmd, !!prior), "forbidden");
  if (prior) {
    check(digest === prior.digest && prior.receipt);
    const cut = await db.cut(t, prior.ref.rev);
    check(same(cut.ref, prior.ref));
    return { cut, line: prior.line, replay: true, receipt: prior.receipt };
  }
  writable(h, t);
  check((h?.cut.ref.rev ?? null) === cmd.expected);
  check(cmd.sources.every(r => auth.visible(r)), "forbidden");
  const before = h?.cut;
  const right = a.kind === "make" ? "create" : a.kind === "write" ? "revise" : a.kind;
  db.require(t, right, before?.ref);
  // A reply requires its own admitted producer. Never create a competing draft here.
  const draft = t.name === REPLY || t.name.startsWith(REPLY + "/");
  if (action.kind === "into") {
    check(!draft && !t.artifact && admission && !("owner" in a.by), "forbidden");
    const who = memberOf(a.by);
    if (before) check((await db.all(before, "members")).some(m => m.as === "owner" && m.who === who), "forbidden");
  }
  if (draft) check(t.name === REPLY && !t.artifact && o.draft && (a.kind === "make" || a.kind === "write"), "forbidden");
  let cut: Cut;
  let line: string | undefined;
  if (a.kind === "make" || a.kind === "write" || a.kind === "lock") {
    if (t.artifact) {
      check(o.artifact && (a.kind === "make") === !before && (a.kind !== "lock" || a.part === undefined), "forbidden");
      const ref = await o.artifact(existing, t, cmd);
      const after = await db.head(t);
      check(after && after.cut.ref.rev !== before?.ref.rev && same(after.cut.content, ref));
      if (a.kind === "lock") check(await db.get(seals, t.id, ref.rev));
      else check(after.cut.content.rev !== before?.content.rev);
      cut = after.cut;
    } else {
      cut = await plain(db, t, before, a, cmd);
      await save(db, t, cut);
      if (draft) check(await o.draft!(existing, cmd, cut.ref, (await db.all(cut, "parts")).map(p => p.detail), o), "forbidden");
    }
  } else {
    check(before && !before.sections.locks.count);
    cut = nextCut(db, t, before);
    switch (a.kind) {
      case "members": {
        const old = (await db.all(before, "members")).map(({ who, as }) => ({ who, as }));
        const list = changed(old, a.change.add ?? [], a.change.remove ?? []);
        check(!same(old, list));
        await members(db, cut, list);
        cut.membership = hash([before.membership, cut.ref.rev, list]);
        break;
      }
      case "say":
        line = await speak(db, cut, a.text, scope.principal, cmd.sources);
        break;
      case "move":
        check(isWindowName(a.to) && a.to !== t.name && a.to !== REPLY && !a.to.startsWith(REPLY + "/"));
        cut.name = a.to;
        break;
      case "retire": case "reopen": break;
      default: throw new TypeError("action");
    }
    await save(db, t, cut, a.kind === "retire" ? true : undefined);
  }
  const proposed: Receipt = { op, index, attempt: admission?.work.attempt ?? scope.path.attempt ?? scope.generation,
    state: "committed", changes: [cut.ref], prior: before ? [before.ref] : [], resultRefs: [cut.ref], seq: String(cut.n) as Receipt["seq"] };
  const receipt = o.receipt ? await o.receipt(existing, cmd, proposed, cut) : proposed;
  check(receipt.op === op && receipt.index === index && receipt.attempt === proposed.attempt && receipt.state === "committed");
  await db.put(receipts, { digest, ref: cut.ref, line, receipt, identity: hash(scope), intent: admission?.intents[index] }, op, index);
  check(await o.settle(existing, t, cmd, receipt, cut), "forbidden");
  db.live();
  return { cut, line, replay: false, receipt };
}

export function commitWindow(o: WindowWriter, scope: TrustedScope, request: Command) {
  const captured = structuredClone(request);
  return access(o, scope, "write", db => transact(o, { tx: db.tx!, seat: db.seat!, scope: db.s, auth: db.auth }, captured));
}
