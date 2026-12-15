// §5.delegation. Serialize joins, question edges and completion with Pi's
// transaction. Alternatives are blocked only when none has a productive exit.
import type { Tx } from "@earendil-works/pi-durable";
import type { TrustedScope } from "../contract/evidence";
import type { Interruption, Selector, WaitRef, WorkEvent, WorkRef } from "../contract/work";
import { affected, append, checkpoints, domain, identity, detail, digest, graph, id, joins, locate, terminal,
  type Caller, type State, type Waiting, type WorkHost } from "./records";

export class Refusal extends Error {
  constructor(override readonly cause: string, readonly cycle?: WaitRef[]) { super(cause); }
}

async function unlink(tx: Tx, key: string, nodes: string[]) {
  for (const node of nodes) {
    const list = await affected.get(tx, node) ?? [];
    await affected.put(tx, list.filter(entry => entry.join !== key), node);
  }
}

export async function edges(host: WorkHost, tx: Tx, node: string, key: string, nodes: string[], any: boolean,
  assignment?: string) {
  const previous = await graph.get(tx, node);
  if (previous?.nodes.length && previous.id !== key) throw new Refusal("busy");
  let remaining = host.limits.graph;
  const stack = new Set([node]);
  const visited = new Set<string>();
  const path: string[] = [];
  async function blocked(next: string): Promise<boolean> {
    if (--remaining < 0) throw new Refusal("overloaded");
    if (stack.has(next)) {
      if (!path.length) path.push(...stack, next);
      return true;
    }
    visited.add(next);
    stack.add(next);
    try {
      const queue = await host.dependencies(tx, next, remaining);
      if (queue.length > remaining) throw new Refusal("overloaded");
      for (const dependency of queue) if (await blocked(dependency)) return true;
      const children = await graph.get(tx, next);
      return !!children?.nodes.length && await blockedSet(children.nodes, children.any);
    } finally { stack.delete(next); }
  }
  async function blockedSet(set: string[], alternatives: boolean) {
    for (const dependency of set) if (await blocked(dependency) !== alternatives) return !alternatives;
    return alternatives;
  }
  if (nodes.length && await blockedSet(nodes, any)) {
    throw new Refusal("cycle", path.map(n => ({ id: digest([key, n]), rev: key, since: host.now() })));
  }
  if (assignment) {
    for (const dependency of visited) {
      const links = await affected.get(tx, dependency) ?? [];
      if (links.length >= host.limits.graph && !links.some(entry => entry.join === key)) throw new Refusal("overloaded");
    }
    await unlink(tx, key, previous?.visited ?? []);
    for (const dependency of visited) {
      const links = await affected.get(tx, dependency) ?? [];
      await affected.put(tx, [...links, { assignment, join: key }], dependency);
    }
  }
  await graph.put(tx, { id: key, nodes, any, visited: assignment ? [...visited] : [] }, node);
}

export async function clear(tx: Tx, node: string, key: string) {
  const entry = await graph.get(tx, node);
  if (entry?.id === key) {
    await unlink(tx, key, entry.visited ?? []);
    await graph.put(tx, { id: key, nodes: [], any: false }, node);
  }
}

export function selection(state: State, selector: Selector) {
  const ids = selector.pieces ?? state.slots.map(s => s.view.id);
  if (!["named", "one", "all", "any"].includes(selector.kind) ||
    (selector.kind === "one" && ids.length !== 1) || (["one", "named"].includes(selector.kind) && !selector.pieces) ||
    !ids.length || ids.length > state.slots.length || ids.length !== new Set(ids).size ||
    ids.some(i => !locate(state, i)) || (selector.until !== undefined && !Number.isSafeInteger(selector.until)) ||
    (selector.after !== undefined && (!/^\d+$/.test(selector.after) || BigInt(selector.after) > BigInt(state.high))))
    throw new Refusal("selection");
  return ids;
}

function measure(state: State, item: Waiting, now: number, interrupt?: Interruption) {
  const selected = item.ids.map(i => locate(state, i)!);
  item.positions = selected.map(({ view: { id, rev, state } }) => ({ id, rev, state }));
  const ready = selected.filter(s => terminal(s.view.state)).sort((a, b) =>
    Number(BigInt(a.finished?.seq ?? a.view.lastSeq) - BigInt(b.finished?.seq ?? b.view.lastSeq)) || a.view.slot - b.view.slot);
  const pending = selected.filter(s => !terminal(s.view.state));
  const join = item.join;
  const any = join.selector === "any";
  const winner = ready.find(s => !any || BigInt(s.finished?.seq ?? s.view.lastSeq) > BigInt(item.after ?? "0"));
  const considered = any ? (winner ? [winner] : []) : ready;
  const cause = interrupt ?? (join.deadline !== undefined && join.deadline <= now ? "deadline"
    : pending.some(s => s.open) ? "question"
    : pending.some(s => s.view.state === "paused") ? "pause"
    : pending.some(s => s.view.freshness !== "current") ? "stale"
    : pending.some(s => s.view.state === "interrupted") ? "unavailable"
    : considered.some(s => s.view.state === "cancelled") ? "cancel"
    : considered.some(s => s.view.state === "failed") ? "failure"
    : any && !winner && !pending.length ? "unavailable" : undefined);
  join.interrupt = cause;
  join.state = cause ? "interrupted" : (any ? !!winner : !pending.length) ? "ready" : "waiting";
  join.ready = ready.length;
  join.pending = pending.length;
  join.watermark = state.high;
  join.rev = id();
  join.detail = detail(item.scope, "join", join.id, join.rev, item.ids);
  return { winner, pending };
}

function checkpoint(scope: TrustedScope, caller: Caller) {
  return [domain(scope), scope.principal, scope.generation, caller.session, caller.checkpoint];
}

export async function register(host: WorkHost, tx: Tx, state: State, scope: TrustedScope, caller: Caller, selector: Selector) {
  const ids = selection(state, selector);
  if (state.joins.length >= host.limits.observers) throw new Refusal("overloaded");
  const joinId = id();
  const assignment = state.summary.assignment;
  const who: WorkRef = caller.work ?? { assignment, attempt: caller.checkpoint, session: caller.session };
  const item: Waiting = { ids, positions: [], scope, caller, after: selector.after, join: {
    assignment, caller: who, checkpoint: caller.checkpoint, generation: scope.generation, id: joinId,
    selector: selector.kind, detail: detail(scope, "join", joinId, joinId, ids), rev: joinId,
    watermark: state.high, ready: 0, pending: 0, state: "waiting", deadline: selector.until
  }};
  const { winner, pending } = measure(state, item, host.now());
  if (item.join.state === "waiting") {
    const key = checkpoint(scope, caller);
    if ((await checkpoints.get(tx, key))?.join) throw new Refusal("busy");
    await checkpoints.put(tx, { join: joinId }, key);
    await edges(host, tx, caller.node, joinId, pending.map(s => s.placement!.node), selector.kind === "any", assignment);
    state.joins.push(item);
  } else if (winner) item.join.winningEvent = winner.finished?.event ?? winner.event;
  await joins.put(tx, item, assignment, ++state.joinCount);
  await append(tx, digest(["joins", assignment, identity(scope)]), String(state.joinCount));
  await joins.put(tx, item, assignment, joinId, item.join.rev);
  await joins.put(tx, item, assignment, joinId);
  return item.join;
}

// A placement or delivery keeps the same pending pieces, but writes a Pi
// table. Resolve their graph before admission. The resulting cut is used
// only for the ensuing event in this transaction.
export async function beforeAdmission(host: WorkHost, tx: Tx, state: State, piece: string) {
  const failures = new Map<string, Refusal>();
  for (const { join, caller, ids } of state.joins) {
    if (!ids.includes(piece)) continue;
    const pending = ids.map(id => locate(state, id)!).filter(s => !terminal(s.view.state));
    try {
      await edges(host, tx, caller.node, join.id, pending.map(s => s.placement!.node), join.selector === "any", join.assignment);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      failures.set(join.id, error);
    }
  }
  return failures;
}

export async function progress(host: WorkHost, tx: Tx, state: State, event: WorkEvent,
  signal?: Interruption | "detach", only?: string, checked?: Map<string, Refusal>) {
  const finished: Waiting[] = [];
  for (const item of [...state.joins]) {
    const join = item.join;
    if (only && join.id !== only) continue;
    if (event.work.piece && !item.ids.includes(event.work.piece)) continue;
    const { winner, pending } = measure(state, item, host.now(), signal === "detach" ? undefined : signal);
    if (signal === "detach") join.state = "detached";
    if (join.state === "waiting") {
      try {
        if (checked?.has(join.id)) throw checked.get(join.id);
        if (!checked) await edges(host, tx, item.caller.node, join.id, pending.map(s => s.placement!.node), join.selector === "any", join.assignment);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        join.state = "interrupted";
        join.interrupt = error.cause === "cycle" ? "cycle" : "unavailable";
        if (error.cycle) join.cycle = detail(item.scope, "cycle", join.id, join.rev, error.cycle);
      }
    }
    if (join.state !== "waiting") {
      await clear(tx, item.caller.node, join.id);
      await checkpoints.put(tx, {}, checkpoint(item.scope, item.caller));
      join.winningEvent = join.selector === "any" && winner && !join.interrupt ? winner.finished?.event ?? winner.event : event.id;
      state.joins.splice(state.joins.indexOf(item), 1);
      finished.push(item);
    }
    await joins.put(tx, item, join.assignment, join.id, join.rev);
    await joins.put(tx, item, join.assignment, join.id);
  }
  return finished;
}
