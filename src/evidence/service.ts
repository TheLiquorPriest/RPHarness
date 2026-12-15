// §4.88, §5.revisions, §5.delivery. The public reader and private Pi commit hooks share
// an authenticated seat. Host callbacks provide grants and historical visibility, never refs.
import type { Tx } from "@earendil-works/pi-durable";
import type { Basis, Delivery, EvidenceApi, Ref, ReleaseCut, Sequence, SourceNote, TrustedScope } from "../contract/evidence";
import type { SessionsApi } from "../contract/harness";
import type { WorkEvent } from "../contract/work";
import { missing, page, range, unavailable } from "./reads";
import { check, cut, dependency, held, index, key, noteList, outbox, partition, snapshot, valid, type EvidenceHost, type Read } from "./storage";
import { EvidenceTransaction, fresh, type StoredNote } from "./transaction";

export function createEvidence(host: EvidenceHost) {
  const root = (scope: TrustedScope) => partition(scope, host.store(scope));
  const transaction = (scope: TrustedScope, tx: Tx) => new EvidenceTransaction(host, scope, tx);

  async function commit<T>(scope: TrustedScope, write: (writer: EvidenceTransaction, tx: Tx) => Promise<T>): Promise<T> {
    check(valid(host, scope, { action: "record", value: null }), "forbidden");
    return held(host, scope, (seat) => {
      check(!seat.closing, "closed");
      return seat.harness.commit((tx) => write(transaction(scope, tx), tx), seat.own);
    });
  }

  async function visible(scope: TrustedScope, recipient: string, refs: Ref[]): Promise<boolean> {
    if (refs.some((ref) => ref.space !== scope.path.space)) return false;
    const result = await host.port.resolve(scope, refs, recipient);
    return result.status === "resolved" && refs.every((ref) => result.sources.some((m) => key(m.source) === key(ref)));
  }

  const api: EvidenceApi = {
    async range(scope, ref, name, request) {
      const allowed = () => ref.space === scope.path.space && valid(host, scope, { action: "range", ref, field: name });
      const denied = () => missing(scope, ref, name, request, "forbidden");
      if (!allowed()) return denied();
      const result = await held(host, scope, (seat) => range(host, scope, snapshot(seat), root(scope), ref, name, request));
      return allowed() ? result : denied();
    },

    async coverage(scope, query) {
      const { work, request, recipient } = query;
      const allowed = () => valid(host, scope, { action: "coverage", work, request, recipient });
      if (!allowed()) return unavailable(scope, "forbidden");
      return held(host, scope, async (seat) => {
        const read = snapshot(seat);
        const group = key(root(scope), scope.path, scope.generation, work, recipient);
        const list = request === undefined ? group : key(group, request);
        const high = await read<number>(index, list);
        const result = await page<Delivery>(host, scope, query, list, high ?? 0, async (at) => {
          const item = await read<Delivery>(index, key(list, at));
          if (!item) return;
          if (!valid(host, scope, { action: "delivery", delivery: item, work })) return null;
          const refs = [item.source, ...item.recoveryRef ? [item.recoveryRef] : [], ...item.requiredBy ? [item.requiredBy] : []];
          if (!await visible(scope, recipient, refs)) return null;
          return item;
        }, high === undefined ? "unknown" : undefined);
        return allowed() ? result : unavailable<Delivery>(scope, "forbidden");
      });
    },

    async refresh(scope, changed, request = {}) {
      type Result = { source: Ref; status: "held" | "replaced" };
      const allowed = () => valid(host, scope, { action: "refresh", changed });
      if (!allowed() || changed.some((ref) => ref.space !== scope.path.space)) return unavailable(scope, "forbidden");
      if (request.signal?.aborted) return unavailable(scope, "cancelled");
      if (changed.length > host.limits(scope).scan) return unavailable(scope, "overloaded");
      const refs = [...new Map(changed.map((r) => [key(r), r])).values()];
      return held(host, scope, async (seat) => {
        const read = snapshot(seat);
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
        const result = await page<Result>(host, scope, request, ["refresh", refs, lists], count, async (at) => {
          const list = lists.find((one) => one.from < at && one.to >= at);
          const source = list ? await read<Ref>(index, key(list.list, at - list.from)) : refs[at - 1];
          if (!source) return;
          if (!valid(host, scope, { action: "inspect", ref: source })) return null;
          if (list && (refs.some((r) => key(r) === key(source)) || await alreadyCovered(read, lists, list.from, source))) return null;
          const next = await read<Ref>(dependency, key(prefix, branch, "replacement", source));
          const replaced = next && await fresh(read, prefix, branch, next) && valid(host, scope, { action: "inspect", ref: next });
          return { source, status: replaced ? "replaced" : "held" };
        });
        return allowed() ? result : unavailable<Result>(scope, "forbidden");
      });
    },
  };

  const notes: NonNullable<SessionsApi["notes"]> = async (scope, reader, refs, request) => {
    const allowed = () => valid(host, scope, { action: "notes", reader, refs });
    if (!allowed()) return unavailable(scope, "forbidden");
    const lineage = host.lineage(scope, reader);
    if (!lineage.length || lineage.some((origin, i) => !origin.incarnation ||
      (origin.through === undefined && (i > 0 || key(origin.path) !== key(scope.path))))) return unavailable(scope, "unknown");
    if (refs.length > host.limits(scope).scan || lineage.length > host.limits(scope).scan) return unavailable(scope, "overloaded");
    return held(host, scope, async (seat) => {
      const read = snapshot(seat);
      const high = await read<Sequence>(index, key("sequence", host.store(scope))) ?? "0";
      const result = await page<SourceNote>(host, scope, request, ["notes", reader, refs, lineage], refs.length, async (at, cut) => {
        const source = refs[at - 1]!;
        if (!await fresh(read, root(scope), scope.path.branch, source)) return null;
        for (const origin of lineage) {
          const list = noteList(root(scope), reader, origin, source);
          const through = origin.through && BigInt(origin.through) < BigInt(cut) ? origin.through : cut;
          let lo = 1;
          let hi = await read<number>(index, list) ?? 0;
          let item: SourceNote | undefined;
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const row = await read<StoredNote>(index, key(list, mid));
            if (!row) return;
            if (BigInt(row.seq) > BigInt(through)) hi = mid - 1;
            else { item = row.item; lo = mid + 1; }
          }
          if (!item) continue;
          if (!valid(host, scope, { action: "note", reader, note: item }) ||
            !await fresh(read, root(scope), scope.path.branch, item.note) ||
            !await visible(scope, reader, [source, item.note])) return null;
          return item;
        }
        return null;
      }, undefined, high);
      return allowed() && key(host.lineage(scope, reader)) === key(lineage) ? result : unavailable<SourceNote>(scope, "forbidden");
    });
  };

  // Each retry publishes the identical event. Only a matching durable intake ack advances
  // the outbox. No local crash path claims that a recipient saw the source.
  async function flush(scope: TrustedScope, signal?: AbortSignal): Promise<number> {
    check(valid(host, scope, { action: "record", value: null }), "forbidden");
    return held(host, scope, async (seat) => {
      const read = snapshot(seat);
      const list = key(root(scope), scope.path, scope.generation, "pending");
      const high = await read<number>(index, list) ?? 0;
      const last = await read<number>(outbox, key(list, "ack")) ?? 0;
      const end = Math.min(high, last + host.limits(scope).scan);
      let done = 0;
      for (let at = last + 1; at <= end && !signal?.aborted; at++) {
        const event = await read<WorkEvent>(index, key(list, at));
        check(event && valid(host, scope, { action: "publish", event }), "forbidden");
        const ack = await host.port.publish(scope, structuredClone(event));
        await seat.harness.commit((tx) => transaction(scope, tx).acknowledge(event, ack, at), seat.own);
        done++;
      }
      return done;
    });
  }

  async function verify(scope: TrustedScope, basis: Basis, checkPosition?: (tx: Tx) => Promise<void>): Promise<void> {
    check((await host.port.validate(scope, basis)).status === "current", "stale");
    await commit(scope, async (writer, tx) => {
      if (checkPosition) await checkPosition(tx);
      await writer.verify(basis);
    });
  }

  async function completeCut(scope: TrustedScope, prepare: string): Promise<ReleaseCut | undefined> {
    return held(host, scope, async (seat) => {
      const value = await snapshot(seat)<ReleaseCut>(cut, key(key(root(scope), "cut", prepare), "complete"));
      if (value?.state === "complete" && key(value.scope) === key(scope.path) &&
        valid(host, scope, { action: "carry", cut: value })) return value;
    });
  }

  async function authorizeSources(scope: TrustedScope, recipient: string, refs: Ref[]) {
    check(refs.length <= host.limits(scope).scan, "overloaded");
    check(await visible(scope, recipient, refs), "forbidden");
  }

  return { api, notes, transaction, commit, flush, verify, completeCut, authorizeSources };
}

async function alreadyCovered(read: Read, lists: { list: string; from: number }[], before: number, source: Ref) {
  for (const one of lists) {
    if (one.from >= before) break;
    if (await read(dependency, key(one.list, source))) return true;
  }
  return false;
}
