// §4.88, §5.revisions, §5.delivery. The public reader and private Pi commit hooks share
// an authenticated seat. Host callbacks provide grants and historical visibility, never refs.
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import type { Basis, Delivery, EvidenceApi, Ref, ReleaseCut, Sequence, SourceNote, TrustedScope } from "../contract/evidence";
import type { Page, RangeRequest, ReadBudget, Unavailable } from "../contract/reads";
import type { SessionsApi } from "../contract/harness";
import type { WorkEvent } from "../contract/work";
import { missing, page, range, unavailable } from "./reads";
import { bounded, Budget, isRef, sequence, check, cut, dependency, effect, held, index, key, noteList, outbox, partition, snapshot, valid, type Read } from "./storage";
import { EvidenceTransaction, claimOf, fresh, packetOf, type DeliveryHost, type ResultHistory, type StoredNote } from "./transaction";

export function createEvidence(host: DeliveryHost) {
  const root = (scope: TrustedScope) => partition(scope, host.store(scope));
  const limits = (scope: TrustedScope) => host.limits(scope);
  const readBudget = (scope: TrustedScope, request: ReadBudget = {}, fixed = 0) => {
    const { bytes, scan } = limits(scope);
    const asked = Math.min(scan, request.scan ?? scan);
    check(Number.isSafeInteger(asked) && asked > 0, "overloaded");
    return new Budget({ scan: asked + fixed, bytes: Math.min(bytes, request.bytes ?? bytes) });
  };
  const guard = async <T>(scope: TrustedScope, input: unknown, read: () => Promise<T>, fail: (why: Unavailable) => T) => {
    try {
      bounded(input, limits(scope).bytes);
      return await read();
    } catch (error) {
      if (error instanceof Error && (error.message === "overloaded" || error.message === "unreadable")) return fail(error.message);
      throw error;
    }
  };
  const transaction = (scope: TrustedScope, tx: Tx) => new EvidenceTransaction(host, scope, tx);

  async function commit<T>(scope: TrustedScope, write: (writer: EvidenceTransaction, tx: Tx) => Promise<T>, history?: ResultHistory): Promise<T> {
    check(valid(host, scope, { action: "record", value: null }), "forbidden");
    return held(host, scope, async (seat) => {
      check(!seat.closing, "closed");
      const committed = await seat.harness.commit(async tx => {
        const result = await write(transaction(scope, tx), tx);
        check(valid(host, scope, { action: "record", value: null }), "forbidden");
        return result;
      }, seat.own);
      if (history) await history.follow(seat);
      return committed;
    });
  }

  // Recovery has no permission to start work, read results or dispatch. A host
  // authenticates the original owner even if the grant has since expired.
  async function recover<T>(scope: TrustedScope, op: string, change: (writer: EvidenceTransaction) => Promise<T>) {
    check(valid(host, scope, { action: "recover", op }), "forbidden");
    return held(host, scope, seat => seat.harness.commit(async tx => {
      const result = await change(transaction(scope, tx));
      check(valid(host, scope, { action: "recover", op }), "forbidden");
      return result;
    }, seat.own));
  }

  async function taskOperation(scope: TrustedScope, conversation: ConversationId, task: number) {
    const invocation = key(scope, conversation, task);
    return held(host, scope, async seat => {
      const item = await snapshot(seat, readBudget(scope))<{ invocation: string; op: string }>(
        effect, key(host.store(scope), "invocation", conversation, task));
      if (!item) return;
      check(item.invocation === invocation && valid(host, scope, { action: "recover", op: item.op }), "forbidden");
      return item.op;
    });
  }

  async function visible(scope: TrustedScope, recipient: string, refs: Ref[], budget?: Budget): Promise<boolean> {
    bounded(refs, limits(scope).bytes);
    const allowed = () => refs.every(ref => isRef(ref, scope.path.space) && valid(host, scope, { action: "inspect", ref }));
    if (!allowed()) return false;
    const result = await host.port.resolve(scope, structuredClone(refs), recipient);
    if (result.status !== "resolved" || !allowed() || result.sources.length !== refs.length) return false;
    if (budget) budget.consume(result.sources);
    else bounded(result.sources, limits(scope).bytes);
    const found = new Set(result.sources.map(m => key(m.source)));
    return refs.every(ref => found.has(key(ref)));
  }

  async function readField(scope: TrustedScope, ref: Ref, name: string, request: RangeRequest, expected?: string) {
    const allowed = () => isRef(ref, scope.path.space) && valid(host, scope, { action: "range", ref, field: name });
    const denied = () => missing(scope, ref, name, request, "forbidden");
    if (!allowed()) return denied();
    const result = await held(host, scope, (seat) => range(host, scope, snapshot(seat, readBudget(scope, request, 1)),
      root(scope), ref, name, request, expected));
    return allowed() ? result : denied();
  }

  const reads: EvidenceApi = {
    range: readField,
    async coverage(scope, query) {
      const { work, request, recipient } = query;
      const allowed = () => valid(host, scope, { action: "coverage", work, request, recipient });
      if (!allowed()) return unavailable(scope, "forbidden");
      return held(host, scope, async (seat) => {
        const read = snapshot(seat, readBudget(scope, query, 1));
        const group = key(root(scope), scope.path, scope.generation, work, recipient);
        const list = request === undefined ? group : key(group, request);
        const high = await read<number>(index, list);
        const custody: (() => boolean)[] = [];
        const result = await page<Delivery>(host, scope, query, list, high ?? 0, async (at) => {
          const item = await read<Delivery>(index, key(list, at));
          if (!item) return;
          const permitted = () => allowed() && valid(host, scope, { action: "delivery", delivery: item, work });
          if (!permitted() || item.recipient !== recipient || request !== undefined && item.request !== request) return null;
          if (host.custody && recipient === scope.principal) {
            const claim = await claimOf(read, host, scope, work, item);
            if (host.child || claim.placement) {
              check(host.child && claim.placement, "forbidden");
              const current = await host.child(work, item, claim, read);
              check(current(), "forbidden");
              custody.push(current);
            }
          }
          const refs = [item.source, ...item.recoveryRef ? [item.recoveryRef] : [], ...item.requiredBy ? [item.requiredBy] : []];
          if (!await visible(scope, recipient, refs, read.budget) || !permitted()) return null;
          return item;
        }, high === undefined ? "unknown" : undefined);
        if (custody.length) await host.prepareChild?.();
        return allowed() && custody.every(current => current()) &&
          result.items.every(delivery => valid(host, scope, { action: "delivery", delivery, work }))
          ? result : unavailable<Delivery>(scope, "forbidden");
      });
    },

    async refresh(scope, changed, request = {}) {
      type Result = { source: Ref; status: "held" | "replaced" };
      const allowed = () => valid(host, scope, { action: "refresh", changed });
      if (!allowed() || changed.some((ref) => ref.space !== scope.path.space)) return unavailable(scope, "forbidden");
      if (request.signal?.aborted) return unavailable(scope, "cancelled");
      if (changed.length > host.limits(scope).scan) return unavailable(scope, "overloaded");
      const unique = new Map(changed.map(r => [key(r), r]));
      const refs = [...unique.values()];
      return held(host, scope, async (seat) => {
        const read = snapshot(seat, readBudget(scope, request));
        const branch = scope.path.branch;
        const prefix = root(scope);
        if (request.cursor === undefined) {
          if (seat.closing) return unavailable<Result>(scope, "unavailable");
          await seat.harness.commit((tx) => transaction(scope, tx).invalidate(refs), seat.own);
        }
        const lists: { list: string; from: number; to: number }[] = [];
        let count = refs.length;
        for (const ref of refs) {
          const list = key(prefix, branch, "derived", ref);
          const n = await read<number>(index, list) ?? 0;
          lists.push({ list, from: count, to: count + n });
          count += n;
        }
        let cursor = 0;
        const result = await page<Result>(host, scope, request, ["refresh", refs, lists], count, async (at) => {
          while (lists[cursor] && lists[cursor]!.to < at) cursor++;
          const list = at > refs.length ? lists[cursor] : undefined;
          const source = list ? await read<Ref>(index, key(list.list, at - list.from)) : refs[at - 1];
          if (!source) return;
          if (!valid(host, scope, { action: "inspect", ref: source })) return null;
          if (list && (unique.has(key(source)) || await alreadyCovered(read, lists, list.from, source))) return null;
          const next = await read<Ref>(dependency, key(prefix, branch, "replacement", source));
          const replaced = next && await fresh(read, prefix, host, scope, next) && valid(host, scope, { action: "inspect", ref: next });
          return { source, status: replaced ? "replaced" : "held" };
        });
        return allowed() ? result : unavailable<Result>(scope, "forbidden");
      });
    },
  };

  const api: EvidenceApi = {
    range: (scope, ref, field, req) => guard(scope, [ref, field, req], () => reads.range(scope, ref, field, req),
      why => missing(scope, ref, field, req, why)),
    coverage: (scope, query) => guard<Page<Delivery>>(scope, query, () => reads.coverage(scope, query), why => unavailable(scope, why)),
    refresh: (scope, refs, req) => guard<Page<{ source: Ref; status: "held" | "replaced" }>>(scope, [refs, req],
      () => reads.refresh(scope, refs, req), why => unavailable(scope, why)),
  };

  const readNotes: NonNullable<SessionsApi["notes"]> = async (scope, reader, refs, request) => {
    const allowed = () => valid(host, scope, { action: "notes", reader, refs });
    if (!allowed()) return unavailable(scope, "forbidden");
    const lineage = host.lineage(scope, reader);
    bounded(lineage, limits(scope).bytes);
    if (!lineage.length || lineage.some((origin, i) => !origin.incarnation || (origin.through !== undefined && !sequence(origin.through)) ||
      (origin.through === undefined && (i > 0 || key(origin.path) !== key(scope.path))))) return unavailable(scope, "unknown");
    if (refs.length > host.limits(scope).scan || lineage.length > host.limits(scope).scan) return unavailable(scope, "overloaded");
    return held(host, scope, async (seat) => {
      const read = snapshot(seat, readBudget(scope, request, 1));
      let high: Sequence = "0";
      for (const origin of lineage) {
        if (origin.through !== undefined) {
          if (BigInt(origin.through) > BigInt(high)) high = origin.through;
          continue;
        }
        for (const ref of refs) {
          const list = noteList(root(scope), reader, origin, ref);
          const last = await read<Sequence>(index, key(list, "latest")) ?? "0";
          check(sequence(last), "unreadable");
          if (BigInt(last) > BigInt(high)) high = last;
        }
      }
      const result = await page<SourceNote>(host, scope, request, ["notes", reader, refs, lineage], refs.length, async (at, cut) => {
        const source = refs[at - 1]!;
        if (!await fresh(read, root(scope), host, scope, source)) return null;
        for (const origin of lineage) {
          const original = { ...scope, path: origin.path };
          const prefix = partition(original, host.store(scope));
          const list = noteList(prefix, reader, origin, source);
          const through = origin.through && BigInt(origin.through) < BigInt(cut) ? origin.through : cut;
          let lo = 1;
          let hi = await read<number>(index, list) ?? 0;
          let item: SourceNote | undefined;
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const row = await read<StoredNote>(index, key(list, mid));
            if (!row || !sequence(row.seq)) return;
            if (BigInt(row.seq) > BigInt(through)) hi = mid - 1;
            else { item = row.item; lo = mid + 1; }
          }
          if (!item) continue;
          const allowedNote = () => allowed() && valid(host, scope, { action: "note", reader, note: item! }) &&
            host.confirms(scope, { note: item!, reader, origin });
          if (key(item.scope, item.source, item.session, item.author) !== key(origin.path, source, origin.session, origin.author) ||
            !allowedNote() || !await fresh(read, prefix, host, original, source) ||
            !await fresh(read, prefix, host, original, item.note) || !await fresh(read, root(scope), host, scope, item.note) ||
            !await visible(scope, reader, [source, item.note], read.budget) || !allowedNote()) return null;
          return item;
        }
        return null;
      }, undefined, high);
      const current = host.lineage(scope, reader);
      bounded(current, limits(scope).bytes);
      return allowed() && key(current) === key(lineage) &&
        result.items.every(note => valid(host, scope, { action: "note", reader, note })) ? result : unavailable<SourceNote>(scope, "forbidden");
    });
  };

  const notes: NonNullable<SessionsApi["notes"]> = (scope, reader, refs, req) =>
    guard<Page<SourceNote>>(scope, [reader, refs, req], () => readNotes(scope, reader, refs, req), why => unavailable(scope, why));

  // Read only the first unacknowledged packet. The next event requires its
  // own lease, even if the two events came from one request and one agent.
  async function head(scope: TrustedScope, publish: boolean, signal?: AbortSignal) {
    const current = () => !signal?.aborted && valid(host, scope, { action: "outbox", publish });
    check(current(), "forbidden");
    return held(host, scope, async seat => {
      const read = snapshot(seat, readBudget(scope));
      const list = key(root(scope), scope.path, scope.generation, "pending");
      const high = await read<number>(index, list) ?? 0;
      const last = await read<number>(outbox, key(list, "ack")) ?? 0;
      check(Number.isSafeInteger(high) && Number.isSafeInteger(last) && last >= 0 && high >= last, "unreadable");
      check(current(), "forbidden");
      if (high === last) return;
      const at = last + 1;
      const event = await read<WorkEvent>(index, key(list, at));
      check(event && sequence(event.seq) && event.seq !== "0" && event.sourceStore === host.store(scope) &&
        key(event.scope) === key(scope.path) && event.generation === scope.generation &&
        key(await read(outbox, key(event.sourceStore, "event", event.id))) === key(event) &&
        await read(outbox, key(event.sourceStore, "event", event.id, "root")) === root(scope) &&
        valid(host, scope, { action: "outbox", publish, event }), "forbidden");
      const verified = event.kind === "delivery" ? await packetOf(read, host, scope, event) : undefined;
      const packet = verified?.packet;
      const allowed = () => current() && (!verified?.current || verified.current()) && (publish
        ? valid(host, scope, { action: "publish", event, packet })
        : !!packet && valid(host, scope, { action: "delivery", delivery: packet.delivery, work: event.work }));
      check(allowed(), "forbidden");
      if (packet) {
        const { source, requiredBy, recoveryRef, recipient } = packet.delivery;
        const refs = [source, ...requiredBy ? [requiredBy] : [], ...recoveryRef ? [recoveryRef] : []];
        check(await visible(scope, recipient, refs, read.budget) && allowed(), "forbidden");
        const seen = new Set<string>();
        for (const ref of [scope.grant, ...refs]) check(await fresh(read, root(scope), host, scope, ref, seen), "stale");
        // Visibility can yield while membership or supplemental proofs change.
        if (verified?.current) await host.prepareChild?.();
        check(allowed(), "forbidden");
      }
      if (!publish) return { packet };
      const reply = await host.port.publish(scope, structuredClone(event));
      bounded(reply, limits(scope).bytes);
      const ack = structuredClone(reply);
      check(allowed(), "forbidden");
      if (verified?.current) await host.prepareChild?.();
      check(allowed(), "forbidden");
      await seat.harness.commit(async tx => {
        check(allowed(), "forbidden");
        await transaction(scope, tx).acknowledge(event, ack, at);
        check(allowed(), "forbidden");
      }, seat.own);
      return { packet };
    });
  }

  async function pending(scope: TrustedScope, signal?: AbortSignal) {
    return (await head(scope, false, signal))?.packet;
  }

  async function flush(scope: TrustedScope, signal?: AbortSignal): Promise<number> {
    return await head(scope, true, signal) ? 1 : 0;
  }

  async function verify(scope: TrustedScope, basis: Basis, checkPosition?: (tx: Tx, writer: EvidenceTransaction) => Promise<void>): Promise<void> {
    bounded(basis, limits(scope).bytes);
    check(valid(host, scope, { action: "record", value: null }), "forbidden");
    check((await host.port.validate(scope, basis)).status === "current", "stale");
    await commit(scope, async (writer, tx) => {
      if (checkPosition) await checkPosition(tx, writer);
      await writer.verify(basis);
      check(valid(host, scope, { action: "record", value: null }), "forbidden");
    });
  }

  async function completeCut(scope: TrustedScope, prepare: string): Promise<ReleaseCut | undefined> {
    return held(host, scope, async (seat) => {
      const read = snapshot(seat, readBudget(scope));
      const value = await read<ReleaseCut>(cut, key(key(root(scope), "cut", prepare), "complete"));
      if (!value || value.prepare !== prepare || value.state !== "complete" || key(value.scope) !== key(scope.path)) return;
      const canCarry = () => valid(host, scope, { action: "carry", cut: value }) && host.confirms(scope, { cut: value });
      if (!canCarry()) return;
      const seen = new Set<string>();
      for (const ref of [...value.parts, ...value.windows]) {
        if (!await fresh(read, root(scope), host, scope, ref, seen)) return;
      }
      if (canCarry()) return value;
    });
  }

  async function authorizeSources(scope: TrustedScope, recipient: string, refs: Ref[]) {
    check(refs.length <= host.limits(scope).scan, "overloaded");
    check(await visible(scope, recipient, refs), "forbidden");
  }

  function alternative(scope: TrustedScope, source: Ref, alternative: Ref, field: string, recipient: string) {
    return source.digest !== alternative.digest && isRef(alternative, scope.path.space) &&
      host.confirms(scope, { source, alternative, field, recipient });
  }

  const excerpt = (scope: TrustedScope, ref: Ref, field: string, request: RangeRequest) =>
    readField(scope, ref, field, request, ref.digest);

  const authorized = (scope: TrustedScope, refs: readonly Ref[]) =>
    refs.every(ref => valid(host, scope, { action: "inspect", ref }));

  return { api, notes, limits, authorized, recover, taskOperation, alternative, excerpt, transaction, commit, pending, flush, verify, completeCut, authorizeSources };
}

async function alreadyCovered(read: Read, lists: { list: string; from: number }[], before: number, source: Ref) {
  for (const one of lists) {
    if (one.from >= before) break;
    if (await read(dependency, key(one.list, source))) return true;
  }
  return false;
}
