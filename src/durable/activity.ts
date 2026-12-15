// §5.resiliency. Pi Durable publishes task changes per Session. The host needs
// synchronous totals across its seats, including writes before publication and
// effects outside Pi. Never infer ownership from an open database or a task id.
import type { Harness, HarnessInspection, Storage, TaskId } from "@earendil-works/pi-durable";
import type { ActivitySnapshot, HostUserScope } from "../contract";

type Count = "pendingWrites" | "uncheckpointed" | "unresolved";
type Counts = Record<Count, number> & { opening: number; failed: boolean };
type Reason = Extract<ActivitySnapshot, { state: "unknown" }>["reason"];
type Verify = (scope: HostUserScope) => "ready" | Reason;

export class Activity {
  readonly #users = new Map<string, Counts>();
  #closed = false;

  // One instance per authenticated host. Verification includes the inventory of
  // stores that have not opened here, lease, generation, grant and admission gate.
  constructor(readonly host: string, private readonly verify: Verify) {}

  #counts(user: string) {
    let totals = this.#users.get(user);
    if (!totals) {
      totals = { pendingWrites: 0, uncheckpointed: 0, unresolved: 0, opening: 0, failed: false };
      this.#users.set(user, totals);
    }
    return totals;
  }

  snapshot = (scope: HostUserScope): ActivitySnapshot => {
    if (this.#closed) return { state: "unknown", reason: "closed" };
    if (!this.host || scope.host !== this.host || !scope.user || !scope.principal || !scope.generation || !scope.grant) return { state: "unknown", reason: "forbidden" };
    let verified;
    try { verified = this.verify(scope); } catch { return { state: "unknown", reason: "unavailable" }; }
    if (verified !== "ready") return { state: "unknown", reason: verified };
    const { pendingWrites, uncheckpointed, unresolved, opening, failed } = this.#counts(scope.user);
    if (failed || opening) return { state: "unknown", reason: failed ? "unresolved" : "unavailable" };
    if (pendingWrites || uncheckpointed || unresolved) return { state: "busy", pendingWrites, uncheckpointed, unresolved };
    return { state: "idle", pendingWrites: 0, uncheckpointed: 0, unresolved: 0 };
  };

  begin(user: string, kind: Count | "opening"): () => void {
    const totals = this.#counts(user);
    totals[kind]++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      totals[kind]--;
    };
  }

  uncertain(user: string) { this.#counts(user).failed = true; }
  close() { this.#closed = true; }
}

export class SeatActivity {
  readonly #active = new Map<TaskId, () => void>();
  readonly #opening: () => void;
  #closing = false;
  constructor(readonly ledger: Activity, readonly user: string) {
    this.#opening = ledger.begin(user, "opening");
  }

  begin(kind: Count) { return this.ledger.begin(this.user, kind); }
  uncertain() { this.ledger.uncertain(this.user); }

  // Pi still owns the storage, the transaction and its receipt. Count a write
  // before the backend starts it, through publication on the Session line.
  observeStorage(storage: Storage) {
    const commit = storage.commit.bind(storage);
    storage.commit = async (batches, receive, context) => {
      const done = this.begin("pendingWrites");
      try {
        const result = await commit(batches, (index, seq) => {
          if (this.#observing) this.#publications.set(seq, this.begin("pendingWrites"));
          receive(index, seq);
        }, context);
        if (result.kind === "refused") this.uncertain();
        return result;
      } catch (error) {
        this.uncertain();
        throw error;
      } finally {
        done();
      }
    };
  }
  readonly #publications = new Map<number, () => void>();
  #observing = false;
  observe(harness: Harness, inspection: HarnessInspection) {
    const set = (id: TaskId, busy: boolean) => {
      if (busy && !this.#active.has(id)) this.#active.set(id, this.begin("uncheckpointed"));
      else if (!busy) {
        this.#active.get(id)?.();
        this.#active.delete(id);
      }
    };
    for (const { record, state } of inspection.tasks) {
      if (state.kind === "blocked") this.uncertain();
      set(record.id, state.kind === "running" || state.kind === "pending" || state.kind === "completing" || record.abortRequested);
    }
    harness.observeCommits({
      advance: ({ changes, seq }) => {
        for (const change of changes) {
          if (change.type !== "task") continue;
          const { state, id, abortRequested } = change.value;
          set(id, state.status !== "terminal" && (abortRequested || state.status === "pending" || state.status === "running" || state.status === "completing"));
        }
        this.#publications.get(seq)?.();
        this.#publications.delete(seq);
      },
      end: () => {
        if (!this.#closing || this.#publications.size) this.uncertain();
        for (const done of this.#active.values()) done();
        this.#active.clear();
      },
    });
    // Harness commits may be queued behind another invocation before Storage
    // sees them. Keep the admission counted until the Session returns its result.
    const commit = harness.commit.bind(harness);
    harness.commit = (change, context, options) => {
      const done = this.begin("pendingWrites");
      try { return commit(change, context, options).finally(done); }
      catch (error) { done(); throw error; }
    };
    this.#observing = true;
  }

  ready() { this.#opening(); }
  closing() {
    this.#closing = true;
    return this.begin("pendingWrites");
  }
}
