// §5.delivery, §5.revisions, §5.recovery. These writes join the Pi checkpoint or effect.
// Pi orders commits. Source identity, negative reads and recipients belong to the host.
import { LiveDoc, type CommitObservation, type Session, type ContextView, type ConversationId, type EntryId, type GenerationResult, type TaskId, type ToolTaskInput, type ToolTaskResult, type Tx } from "@earendil-works/pi-durable";
import type { Basis, Delivery, DeliveryPacket, EffectIntent, EventAck, EvidenceEdge, Receipt, Ref, ReleaseCut, Sequence, SourceMaterial, SourceNote, TrustedScope } from "../contract/evidence";
import { range } from "./reads";
import type { RequestPart } from "./request";
import type { BriefingAttempt, LeadBriefing } from "./briefing";
import { stampOf } from "../durable/spent";
import { checkView, replaceAtView, type LaidRequest } from "../durable/edits";
import type { Fence } from "../contract/contracts";
import { matchFence, matchReceipt, type Operation } from "./operations";
import type { WorkEvent, WorkRef } from "../contract/work";
import type { Seat } from "../durable/seat";
import { bounded, Budget, isRef, sequence, check, canonical, cut, delivery, dependency, digest, Documents, effect, field, inbox, index, key, note, noteList, outbox, partition, revision, valid, type Access, type EvidenceHost, type Read } from "./storage";

export type StoredSource = { source: Ref; basis: Basis; dependencies: Ref[] };
export type Effect = { intent: EffectIntent; target: Ref; receipt: Receipt };
type Outcome = Omit<Receipt, "op" | "index" | "seq" | "attempt" | "state"> & { state: Exclude<Receipt["state"], "pending"> };
type Observation = Omit<Delivery, "offeredSeq" | "placedSeq" | "visibleSeq" | "sentSeq" | "responseSeq" | "acknowledgedSeq">;
type ResultLink = { invocation: string; op: string; fact: string; input?: number; answer?: string };
export type StoredNote = { item: SourceNote; seq: Sequence };
export type Field = { total: number; chunk: number; digest: string };

function resultLink({ admission, fact }: Operation, input?: number, owner?: number): ResultLink {
  const ids = { invocation: admission.invocation, op: admission.op };
  return input === undefined ? { ...ids, fact: key(fact, admission.work) }
    : { ...ids, input, fact: key(fact, admission.work, input, owner) };
}

export const refsOf = (basis: Basis): Ref[] => [
  ...basis.sources, ...basis.contracts, ...basis.reads.flatMap((r) => [r.query, r.visibility, r.collection]),
];

export function address(root: string, ref: Ref): string {
  return key(root, ref.space, ref.kind, ref.id, ref.rev, ref.part);
}

function scoped(scope: TrustedScope, basis: Basis) {
  return key(basis.scope) === key(scope.path) && basis.reads.every(r => key(r.scope) === key(scope.path));
}

// Older external roots can acquire a local basis. Follow each node once even in
// diamonds, and check every producer stamp, including an empty query's predicate.
export async function fresh(read: Read, root: string, host: EvidenceHost, scope: TrustedScope, ref: Ref, seen = new Set<string>()): Promise<boolean> {
  const queue = [ref];
  while (queue.length) {
    const item = queue.pop()!;
    if (!isRef(item, scope.path.space)) return false;
    const identity = address(root, item);
    const hash = key(item);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const known = await read<Ref>(revision, key("identity", identity));
    if (known && key(known) !== hash) return false;
    if (await read<boolean>(dependency, key(root, scope.path.branch, "held", item))) return false;
    const stored = await read<StoredSource>(revision, identity);
    if (!stored) continue;
    check(Array.isArray(stored.dependencies) && stored.basis && Array.isArray(stored.basis.reads), "unreadable");
    read.budget.visit(stored.dependencies.length + stored.basis.reads.length);
    if (key(stored.source) !== hash || !scoped(scope, stored.basis) || !host.current(scope, stored.basis)) return false;
    for (const parent of stored.dependencies) queue.push(parent);
  }
  return true;
}

export async function requestGeneration(tx: Tx, conversation: ConversationId, wake?: number) {
  const live = (await tx.doc(LiveDoc, conversation)).run;
  const first = live?.inputs[0];
  check(live && !live.afterRun && first !== undefined, "unknown");
  const task = await tx.task(live.taskId);
  const input = await tx.submission(first);
  check(task?.kind === "pi.generation" && task.conversationId === conversation && !task.abortRequested &&
    task.state.status !== "terminal" && task.state.status !== "completing" &&
    input?.conversationId === conversation && input.status === "placed", "forbidden");
  if (wake !== undefined) check(input.type === "input" && input.entry === wake, "stale");
  return { task: live.taskId, input: first };
}

// Only a separately authenticated child can be both recipient and principal.
// The returned guard belongs to this one packet and its held writer.
export interface DeliveryHost extends EvidenceHost {
  // Only an independently acquired recovery lease can settle a prior child task.
  recoveryOp?: string;
  // Resolve the independent member outside Pi. The writer uses the
  // resulting registration only under this operation's held authority.
  prepareChild?(generation?: { conversation: ConversationId } & Awaited<ReturnType<typeof requestGeneration>>): Promise<string>;
  placement?(tx: Tx, budget: Budget, conversation: ConversationId,
    generation: Awaited<ReturnType<typeof requestGeneration>>, writer: EvidenceTransaction): Promise<string | undefined>;
  child?(work: WorkRef, row: Delivery, claim: RequestClaim, read: Read, tx?: Tx): Promise<() => boolean>;
}

// Only the immutable status row belongs to an event. The rolling delivery
// and the latest generation of this conversation may already have changed.
export async function packetOf(read: Read, host: DeliveryHost, scope: TrustedScope, event: WorkEvent, tx?: Tx) {
  const root = partition(scope, host.store(scope));
  const id = key(event.sourceStore, "event", event.id);
  const row = await read<Delivery>(delivery, event.id);
  check(row && row.status !== "unknown" && row.recipient && row.request && row.id && event.kind === "delivery" &&
    event.audience.length === 1 && event.audience[0] === row.recipient &&
    event.causeId === row.id && event.rev === row.source.rev && key(event.payloadRef) === key(row.source), "unknown");
  const group = key(root, scope.path, scope.generation, event.work, row.recipient);
  check(event.id === key(key(group, row.request, row.id), row.status), "conflict");
  const mark = { offered: row.offeredSeq, admitted: row.placedSeq, "request-visible": row.visibleSeq,
    transport: row.sentSeq, response: row.responseSeq, acknowledged: row.acknowledgedSeq }[row.status];
  check(sequence(mark) && mark !== "0" && BigInt(mark) < BigInt(event.seq) &&
    (row.status === "offered" || row.form !== "unknown"), "unknown");
  const claim = await requestClaim(read, host, scope, event.work, row);
  const identity = await read<{ seal?: string }>(outbox, key(id, "identity"));
  const packet = { event, delivery: row, task: claim.task, input: claim.input };
  check(identity?.seal === seal(packet, claim.custody, claim.placement), "conflict");
  read.budget.consume(packet);
  if (row.recipient !== scope.principal) return { packet };
  check(host.child && claim.placement, "forbidden");
  const current = await host.child(event.work, row, { ...claim, event }, read, tx);
  check(current(), "forbidden");
  return { packet, current };
}

type RequestClaim = { event?: WorkEvent; conversation: ConversationId; custody: string; task: number; input: number; placement?: string };

// A coverage index is only a locator. Check the exact child stage against
// the same sealed event used for replay, including unknown observations.
export async function claimOf(read: Read, host: DeliveryHost, scope: TrustedScope, work: WorkRef, row: Delivery) {
  const claim = await requestClaim(read, host, scope, work, row);
  if (host.child) {
    const store = host.store(scope);
    const group = key(partition(scope, store), scope.path, scope.generation, work, row.recipient);
    const stage = key(key(group, row.request, row.id), row.status);
    const id = key(store, "event", stage);
    const event = await read<WorkEvent>(outbox, id);
    const identity = await read<{ seal?: string }>(outbox, key(id, "identity"));
    check(event && event.id === stage && event.sourceStore === store && event.kind === "delivery" &&
      key(event.work) === key(work) && event.generation === scope.generation && key(event.scope) === key(scope.path) &&
      key(await read(delivery, stage)) === key(row) &&
      identity?.seal === seal({ event, delivery: row, task: claim.task, input: claim.input }, claim.custody, claim.placement), "unreadable");
    return { ...claim, event };
  }
  return claim;
}

async function requestClaim(read: Read, host: EvidenceHost, scope: TrustedScope, work: WorkRef,
  row: Pick<Delivery, "recipient" | "request" | "conversation">) {
  const root = partition(scope, host.store(scope));
  const claim = await read<RequestClaim>(delivery,
    key(root, "request", scope.path, scope.generation, work, row.recipient, row.request));
  check(claim && host.custody && claim.custody === host.custody && String(claim.conversation) === row.conversation &&
    [claim.conversation, claim.task, claim.input].every(n => Number.isSafeInteger(n) && n > 0), "forbidden");
  return claim;
}

function seal(packet: DeliveryPacket, custody: string, placement?: string) {
  return placement === undefined ? key(packet, custody) : key(packet, custody, placement);
}

type Contribution = { entry: number; op: string; digest: string };
type ResultProof = {
  owner: string;
  request: string;
  stamp: string;
  // Only positions in the last durable claim. A foreign invocation has
  // no result position and can never supply an operation or output.
  tasks: Map<TaskId, { identity: string; position?: number; owner?: TaskId }>;
  documents: Set<string>;
  limit: number;
  budget: Budget;
  covered?: boolean;
  recheckTasks?: boolean;
};

// One live runner, one prior claim. A cold or replaced seat always starts
// from the three original indexes and the actual Pi tool task.
export class ResultHistory {
  #session?: Session;
  #watch?: CommitObservation;
  #last?: ResultProof;
  readonly #documents = new Map<string, () => void>();

  close() {
    this.#watch?.detach();
    for (const detach of this.#documents.values()) detach();
    this.#documents.clear();
    this.#watch = undefined;
    this.#session = undefined;
    this.#last = undefined;
  }

  attach(session: Session) {
    if (this.#session === session) return;
    this.close();
    this.#session = session;
    this.#watch = session.observeCommits({
      advance: ({ changes }) => {
        const prior = this.#last;
        if (!prior) return;
        // Never scan an oversized publication. Exact document observations
        // can cover the indexes and operations, but not the Pi task table.
        if (changes.length > prior.limit) {
          if (prior.covered) prior.recheckTasks = true;
          else this.#last = undefined;
          return;
        }
        if (changes.some(change =>
          change.type === "task" ? prior.tasks.has(change.value.id) :
          change.type === "document" && change.record.kind === effect.definition.kind &&
            !!change.record.key && prior.documents.has(change.record.key))) this.#last = undefined;
      },
      end: () => this.close(),
    });
  }

  // Attach outside the mutation line, after the delivery commit. Until
  // every address is watched, the commit observer invalidates on overflow
  // as before. Spend only the visits left over from this same request.
  async follow(seat: Seat) {
    const prior = this.#last;
    if (this.#session !== seat.harness) return;
    for (const [id, detach] of this.#documents) {
      if (prior?.documents.has(id)) continue;
      detach();
      this.#documents.delete(id);
    }
    if (!prior || prior.documents.size > prior.limit) return;
    const missing = prior.documents.size - this.#documents.size;
    if (missing > prior.budget.remaining) return;
    const invalidate = () => { this.#last = undefined; };
    for (const id of prior.documents) {
      if (this.#documents.has(id)) continue;
      prior.budget.visit();
      const watch = await seat.harness.observeDoc(effect, id, {
        advance: invalidate,
        end: () => {
          this.#documents.delete(id);
          invalidate();
        },
      }, seat.own);
      if (!watch || this.#last !== prior) {
        watch?.detach();
        if (this.#last === prior) invalidate();
        return;
      }
      this.#documents.set(id, watch.detach);
    }
    prior.covered = true;
  }

  #owns(tx: Tx) {
    const session = this.#session;
    return session && "ownsTransaction" in session && typeof session.ownsTransaction === "function" && session.ownsTransaction(tx) === true;
  }

  async previous(docs: Documents, owner: string, task: TaskId) {
    const prior = this.#last;
    if (!prior || owner !== prior.owner || !this.#owns(docs.tx)) return;
    // Pi 1.10 can begin a callback while earlier writes are unpublished.
    // Its indexed conversation scan touches ALL_KEYS (session/keys.js).
    // Wait for that publication and its observer before using any position.
    // The page and the storage lookahead cost at most two rows.
    docs.budget.visit(2);
    await docs.tx.scanConversations({ ownerTaskId: task }, 1);
    if (prior !== this.#last) return;
    const claim = await docs.read<{ results: Contribution[] }>(delivery, prior.request);
    check(claim && key(claim) === prior.stamp, "unreadable");
    return { tasks: prior.tasks, results: claim.results, recheckTasks: prior.recheckTasks };
  }

  remember(tx: Tx, proof: ResultProof) {
    // For just one foreign result, the original two reads are cheaper.
    if (this.#owns(tx)) this.#last = proof.documents.size >= 3 ? proof : undefined;
  }
}

export class EvidenceTransaction {
  readonly #docs: Documents;
  readonly #root: string;
  readonly #store: string;
  readonly #branch: string;
  readonly #scan: number;
  #claim?: Omit<RequestClaim, "custody"> & { id: string };
  #latest?: { id: string; draft: Awaited<ReturnType<Documents["draft"]>> };

  constructor(private host: DeliveryHost, private scope: TrustedScope, tx: Tx) {
    this.#docs = new Documents(tx, new Budget(host.limits(scope)));
    this.#store = host.store(scope);
    this.#root = partition(scope, this.#store);
    this.#branch = scope.path.branch;
    this.#scan = host.limits(scope).scan;
  }

  #allow(access: Access): void {
    bounded(access, this.host.limits(this.scope).bytes);
    check(this.host.store(this.scope) === this.#store && valid(this.host, this.scope, access), "forbidden");
  }

  #record(value: unknown): void {
    this.#allow({ action: "record", value });
  }

  async high(): Promise<Sequence> {
    this.#record(null);
    return await this.#docs.read<Sequence>(index, key("sequence", this.#store)) ?? "0";
  }

  async #next(): Promise<Sequence> {
    const id = key("sequence", this.#store);
    const counter = await this.#docs.counter(id);
    const stored = counter.read<Sequence>();
    const high = stored === undefined ? "0" : stored;
    check(sequence(high), "unreadable");
    const seq = String(BigInt(high) + 1n) as Sequence;
    counter.put(seq, true);
    return seq;
  }

  // Validate the host's current stamp as well as local invalidation. Never enter a host
  // async validator or snapshot on Pi's mutation line.
  async verify(basis: Basis): Promise<void> {
    bounded(basis, this.host.limits(this.scope).bytes);
    check(scoped(this.scope, basis), "stale");
    check(basis.sources.length + basis.contracts.length + basis.reads.length * 3 <= this.#scan, "overloaded");
    const refs = [this.scope.grant, ...refsOf(basis)];
    this.#docs.budget.visit(refs.length);
    const seen = new Set<string>();
    for (const ref of refs) {
      check(await fresh(this.#docs.read, this.#root, this.host, this.scope, ref, seen), "stale");
    }
    check(this.host.current(this.scope, basis) === true, "stale");
  }

  // Store the transitive read set at derivation, so a withdrawal fences all descendants
  // immediately, even if the caller has only visited the first refresh page.
  async source(source: Ref, basis: Basis, edges: readonly Omit<EvidenceEdge, "recordedSeq">[] = []): Promise<void> {
    this.#record({ source, basis, edges });
    check(isRef(source, this.scope.path.space));
    await this.verify(basis);
    const dependencies = new Map<string, Ref>();
    const direct = refsOf(basis);
    check(edges.length <= this.#scan, "overloaded");
    for (const edge of edges) {
      check(key(edge.to) === key(source));
      if (edge.strength === "direct" && edge.relation !== "possible_match") direct.push(edge.from);
    }
    const seen = new Set<string>();
    for (const ref of direct) {
      check(await fresh(this.#docs.read, this.#root, this.host, this.scope, ref, seen), "stale");
      const parent = await this.#docs.read<StoredSource>(revision, address(this.#root, ref));
      check(!parent || key(ref) === key(parent.source));
      for (const item of [ref, ...parent?.dependencies ?? []]) {
        this.#docs.budget.visit();
        check(item.space === source.space && address(this.#root, item) !== address(this.#root, source));
        dependencies.set(key(item), item);
        check(dependencies.size <= this.#scan, "overloaded");
      }
    }
    for (const item of dependencies.values()) {
      await this.#docs.put(revision, key("identity", address(this.#root, item)), item);
    }
    const id = address(this.#root, source);
    await this.#docs.put(revision, key("identity", id), source);
    const stored: StoredSource = { source, basis, dependencies: [...dependencies.values()] };
    if (await this.#docs.put(revision, id, stored)) {
      const derived = (ref: Ref) => key(this.#root, this.#branch, "derived", ref);
      const link = async (child: Ref, parent: Ref) => {
        const list = derived(parent);
        if (await this.#docs.put(dependency, key(list, child), true)) await this.#docs.append(list, child);
      };
      for (const parent of dependencies.values()) await link(source, parent);
      // Existing descendants already occur in this reverse index. Extend all their
      // closures atomically or reject the registration, never publish a partial index.
      const list = derived(source);
      const high = await this.#docs.read<number>(index, list) ?? 0;
      for (let at = 1; at <= high && dependencies.size; at++) {
        const child = await this.#docs.read<Ref>(index, key(list, at));
        check(child && !dependencies.has(key(child)));
        const childId = address(this.#root, child);
        const row = await this.#docs.read<StoredSource>(revision, childId);
        check(row && key(row.source) === key(child), "unknown");
        const combined = new Map(row.dependencies.map(r => [key(r), r]));
        for (const [hash, parent] of dependencies) {
          await link(child, parent);
          combined.set(hash, parent);
        }
        check(combined.size <= this.#scan, "overloaded");
        await this.#docs.put(revision, childId, { ...row, dependencies: [...combined.values()] }, true);
      }
    }
    for (const edge of edges) {
      if (!await this.#docs.put(dependency, key(this.#root, "edge", edge.id), edge)) continue;
      const row: EvidenceEdge = { ...edge, recordedSeq: await this.#next() };
      await this.#docs.append(key(this.#root, "from", edge.from), row);
      await this.#docs.append(key(this.#root, "to", edge.to), row);
    }
  }

  async invalidate(refs: readonly Ref[]): Promise<void> {
    this.#allow({ action: "refresh", changed: refs });
    check(refs.length <= this.#scan, "overloaded");
    for (const ref of refs) {
      check(ref.space === this.scope.path.space);
      await this.#docs.put(revision, key("identity", address(this.#root, ref)), ref);
      await this.#docs.put(dependency, key(this.#root, this.#branch, "held", ref), true);
    }
  }

  // The producer binds one immutable opening, attachment or reader part at the actual
  // entry write. Grouped entries can bind several different named parts.
  async part(conversation: ConversationId, entry: EntryId, name: string, material: SourceMaterial, text: string) {
    this.#record({ conversation, entry, name, material });
    check((material.mode === "required" || material.mode === "reference") && ["utf16", "bytes", "tokens"].includes(material.unit));
    await this.verify({ scope: this.scope.path, sources: [material.source, ...material.requiredBy ? [material.requiredBy] : [],
      ...material.recoveryRef ? [material.recoveryRef] : []], reads: [], contracts: [] });
    check(material.source.digest === digest(text) && Number.isSafeInteger(material.size) && material.size >= 0);
    if (material.unit === "utf16") check(material.size === text.length);
    if (material.unit === "bytes") check(material.size === Buffer.byteLength(text));
    await this.field(material.source, name, text);
    const id = key(this.#root, this.#branch, "part", conversation, entry, material.source);
    await this.#docs.put(revision, id, { name, material });
  }

  async bound(conversation: ConversationId, entry: number, name: string, material: SourceMaterial): Promise<boolean> {
    this.#allow({ action: "inspect", ref: material.source });
    const id = key(this.#root, this.#branch, "part", conversation, entry, material.source);
    const recorded = await this.#docs.read(revision, id);
    return !!recorded && key(recorded) === key({ name, material });
  }

  async proves(conversation: ConversationId, recipient: string, part: RequestPart, value: string) {
    const { material, position } = part;
    if (!position || !this.host.confirms(this.scope, { part, recipient, conversation }, this.#docs.tx)) return false;
    if (position.entry !== undefined && !await this.bound(conversation, position.entry, position.part, material)) return false;
    if (position.form === "whole") return digest(value) === material.source.digest;
    if (position.form === "range" && position.sourceSpan) {
      this.#allow({ action: "range", ref: material.source, field: position.part });
      const result = await range(this.host, this.scope, this.#docs.read, this.#root, material.source, position.part, position.sourceSpan, material.source.digest);
      return result.to === position.sourceSpan.to && result.text === value && value.length > 0 &&
        result.total !== undefined && value.length < result.total;
    }
    if (position.form === "outline" || position.form === "pointer") {
      const alternative = position.alternative;
      return !!alternative && alternative.digest !== material.source.digest && alternative.digest === digest(value) &&
        this.host.confirms(this.scope, { alternative, source: material.source, field: position.part, recipient }, this.#docs.tx);
    }
    return false;
  }

  // A replacement never clears the old fence. Partial, synthetic and grouped material
  // stays held until its producer can prove the actual replacement.
  async replace(previous: Ref, next: Ref, conversation: ConversationId, view: ContextView,
    laid: LaidRequest, at: number, text: string): Promise<void> {
    this.#record({ previous, next });
    const source = laid.sources[at];
    check(previous.space === this.scope.path.space && source && "entry" in source && !source.entries, "unknown");
    const prior = await this.#docs.read<{ name: string; material: SourceMaterial }>(revision,
      key(this.#root, this.#branch, "part", conversation, source.entry, previous));
    check(prior && prior.material.unit !== "tokens", "unknown");
    const message = source.message;
    check(message === laid.messages[at] && message.role === "user" && typeof message.content === "string" &&
      digest(message.content) === previous.digest && digest(text) === next.digest && previous.digest !== next.digest, "unknown");
    const stored = await this.#docs.read<StoredSource>(revision, address(this.#root, next));
    check(stored && key(stored.source) === key(next) && !await fresh(this.#docs.read, this.#root, this.host, this.scope, previous));
    check(await fresh(this.#docs.read, this.#root, this.host, this.scope, next));
    await this.verify(stored.basis);
    await this.part(conversation, source.entry, prior.name, { ...prior.material, source: next,
      size: prior.material.unit === "utf16" ? text.length : Buffer.byteLength(text) }, text);
    const placed = await replaceAtView(this.#docs.tx, conversation, view, laid,
      [{ from: at, to: at + 1, messages: [{ ...message, content: text }] }]);
    check(placed.edits.length === 1 && placed.edits[0]?.target === source.entry);
    await this.#docs.put(dependency, key(this.#root, this.#branch, "replacement", previous), next);
  }

  async field(ref: Ref, name: string, text: string): Promise<void> {
    this.#record({ ref, field: name });
    check(!!name && isRef(ref, this.scope.path.space) && text.isWellFormed());
    const id = key(this.#root, "field", ref, name);
    const hash = digest(text);
    await this.#docs.put(revision, key("identity", address(this.#root, ref)), ref);
    const previous = await this.#docs.read<Field>(field, id);
    if (previous) {
      check(previous.digest === hash);
      return;
    }
    const chunk = this.host.limits(this.scope).chunk;
    check(Number.isSafeInteger(chunk) && chunk > 0, "overloaded");
    await this.#docs.put(field, id, { total: text.length, chunk, digest: hash });
    for (let at = 0; at < text.length; at += chunk) {
      const end = at + chunk;
      const overlap = /[\uD800-\uDBFF]/.test(text.charAt(end - 1));
      await this.#docs.put(field, key(id, at / chunk), text.slice(at, overlap ? end + 1 : end));
    }
  }

  async note(reader: string, item: SourceNote, text: string, noteText: string): Promise<Sequence> {
    this.#record({ reader, item });
    const origin = this.host.lineage(this.scope, reader)[0];
    check(origin && origin.through === undefined && !!origin.incarnation && item.source.space === this.scope.path.space &&
      item.note.space === this.scope.path.space && origin.author === item.author && origin.session === item.session &&
      key(origin.path) === key(this.scope.path) && key(item.scope) === key(origin.path) && digest(text) === item.source.digest);
    check(noteText.isWellFormed() && digest(noteText) === item.note.digest && text.isWellFormed());
    check(this.host.confirms(this.scope, { note: item, reader, origin }, this.#docs.tx), "forbidden");
    for (const ref of [item.source, item.note]) await this.#docs.put(revision, key("identity", address(this.#root, ref)), ref);
    await this.verify({ scope: this.scope.path, sources: [item.source, item.note], reads: [], contracts: [] });
    const list = noteList(this.#root, reader, origin, item.source);
    const id = key(list, item.note);
    const old = await this.#docs.read<StoredNote>(note, id);
    if (old) {
      check(key(old.item) === key(item));
      return old.seq;
    }
    const seq = await this.#next();
    await this.#docs.put(note, id, { item, seq });
    await this.#docs.append(list, { item, seq });
    await this.#docs.put(index, key(list, "latest"), seq, true);
    return seq;
  }

  async claim(work: WorkRef, request: string, recipient: string, conversation: ConversationId, view: ContextView,
    history?: ResultHistory, briefing?: ReturnType<BriefingAttempt["claim"]>) {
    this.#record({ work, request, recipient, conversation });
    check(!!request && !!recipient);
    await checkView(this.#docs.tx, conversation, view);
    const id = key(this.#root, "request", this.scope.path, this.scope.generation, work, recipient, request);
    const custody = this.host.custody;
    if (!custody) {
      check(!briefing, "forbidden");
      check(await this.#docs.put(delivery, id, conversation), "uncertain");
      return;
    }
    // Pi appends the result *after* the gate returns. Link only immutable
    // entries attributed by Pi to this producer's exact task. A synthetic,
    // edited or inherited contribution never inherits the result's proof.
    check(view.entries.length <= this.#scan, "overloaded");
    const generation = await requestGeneration(this.#docs.tx, conversation, briefing?.entry);
    const results: Contribution[] = [];
    const owner = key(this.#store, this.scope, custody, work, recipient, conversation, generation.input, !!this.host.child);
    const prior = await history?.previous(this.#docs, owner, generation.task);
    const tasks: ResultProof["tasks"] = new Map();
    const documents = new Set<string>();
    for (const [at, entry] of view.entries.entries()) {
      const task = entry.byTaskId;
      if (!task || entry.kind !== "pi.tool-result" || entry.conversationId !== conversation || entry.model?.length !== 1) continue;
      const message = entry.model[0];
      const contribution = view.contributions[at];
      if (message?.role !== "toolResult" || contribution?.length !== 1 || contribution[0] !== message) continue;
      const invocation = key(this.#store, "invocation", conversation, task);
      const link = key(this.#store, "tool-result", conversation, task);
      const identity = key(entry.id, task, message.toolCallId, message.toolName, message.isError);
      const keep = (position?: number, owner?: TaskId) => {
        if (!history) return;
        tasks.set(task, { identity, position, owner });
        documents.add(invocation);
        documents.add(link);
        if (position !== undefined) documents.add(key(this.#store, "operation", results[position]!.op));
      };
      const terminalOwner = async () => {
        this.#docs.budget.visit();
        const pi = await this.#docs.tx.task(task);
        const input = pi?.input as ToolTaskInput | undefined;
        const result = pi?.state.status === "terminal" ? pi.state.outcome.result as ToolTaskResult | undefined : undefined;
        check(pi?.kind === "pi.tool" && pi.conversationId === conversation && pi.owner &&
          input?.kind === "model" && input.callId === message.toolCallId && result?.kind === "model" &&
          result.entryId === entry.id, "unreadable");
        return pi.owner;
      };
      const saved = prior?.tasks.get(task);
      if (prior && saved?.identity === identity) {
        this.#docs.budget.visit();
        if (saved.position === undefined) {
          keep();
          continue;
        }
        const result = prior.results[saved.position];
        check(result && result.entry === entry.id, "unreadable");
        if (prior.recheckTasks) check(await terminalOwner() === saved.owner, "unreadable");
        this.#allow({ action: "recover", op: result.op });
        this.#docs.budget.consume(message.content);
        check(key(message.content) === result.digest, "unreadable");
        results.push(result);
        keep(results.length - 1, saved.owner);
        continue;
      }
      const item = await this.#docs.read<{ invocation: string; op: string }>(effect, invocation);
      const recorded = await this.#docs.read<ResultLink>(effect, link);
      if (recorded !== undefined) check(recorded && item && recorded.invocation === item.invocation &&
        recorded.op === item.op && recorded.fact, "unreadable");
      // Pi also writes errors without a tool admission. Untracked entries
      // and other scopes remain in entries without a link in results.
      if (item === undefined) continue;
      check(item && typeof item.op === "string" && item.op && typeof item.invocation === "string" && item.invocation, "unreadable");
      if (item.invocation !== key(this.scope, conversation, task)) {
        if (recorded) keep();
        continue;
      }
      const taskOwner = await terminalOwner();
      const row = await this.#recordedOperation(item.op);
      check(row && row.admission.invocation === item.invocation && row.fact.identity && row.fact.argsDigest &&
        row.fact.task === task && row.fact.call === message.toolCallId && row.fact.tool === message.toolName &&
        row.fact.conversation === conversation && !row.admission.parent && !row.fact.parent && row.fact.custody && row.admission.work.run &&
        (!recorded || recorded.fact === resultLink(row, recorded.input, taskOwner).fact), "unreadable");
      if (recorded) check(recorded.answer === (row.answer ? key(row) : undefined), "unreadable");
      if (!row.answer) {
        // A carrier can settle from a parked child without supplying an
        // answer of its own. The child's answer cannot fill that gap.
        check(message.isError || row.phase === "closed" && row.parked, "unknown");
      } else check(row.phase === "closed", "unreadable");
      // A previous post can have the same scope but a different checkpoint.
      // Never adopt its operation or excuse drift within the current run.
      if (row.fact.custody !== custody) {
        check(row.admission.work.run !== work.run, "forbidden");
        continue;
      }
      check(key(row.admission.work) === key(work), "forbidden");
      if (!row.answer) continue;
      check(recorded, "unreadable");
      // Pi hands a submission to a new generation after each tool round.
      // A kept child retains its custody across separate submissions too.
      if (this.host.child || recorded.input !== undefined) {
        check(recorded.input && Number.isSafeInteger(recorded.input) && recorded.input > 0, "unreadable");
        if (recorded.input !== generation.input) continue;
      }
      this.#docs.budget.consume(message.content);
      const digest = key(message.content);
      if (row.answer.visible === digest || row.answer.actual === key(message.content, message.isError)) {
        results.push({ entry: entry.id, op: item.op, digest });
        keep(results.length - 1, taskOwner);
      }
    }
    const entries = view.entries.map(entry => entry.id);
    const placement = recipient === this.scope.principal
      ? await this.host.placement?.(this.#docs.tx, this.#docs.budget, conversation, generation, this) : undefined;
    // A terminal Pi generation no longer carries its input. Index the first
    // authenticated request on this task, never a second copy of its proof.
    const subject = key(this.scope);
    let turns: number | undefined;
    if (placement) {
      turns = (await this.#docs.tx.doc(LiveDoc, conversation)).run?.turns;
      const address = key(this.#store, "placed-request", generation.task);
      const first = await this.#docs.read<string>(index, address);
      if (!first) await this.#docs.put(index, address, id);
    }
    const claim = { conversation, custody, entries, results, placement, subject, turns, ...generation, ...(briefing && { briefing }) };
    check(await this.#docs.put(delivery, id, claim), "uncertain");
    const stamp = history || briefing ? key(claim) : undefined;
    if (history && stamp) history.remember(this.#docs.tx, { owner, request: id, stamp, tasks, documents, limit: this.#scan, budget: this.#docs.budget });
    this.#claim = { id, conversation, placement, ...generation };
    return stamp;
  }

  // A visible request alone is insufficient. Match the generation's actual
  // tool-calling answer, including the carrier for a discovered child.
  async briefing(work: WorkRef, fact: Operation["fact"], lead: LeadBriefing) {
    this.#record(work);
    const { first, latest } = lead.comparison();
    const { conversation } = fact;
    const tx = this.#docs.tx;
    const generation = await requestGeneration(tx, conversation, latest.visible.entry);
    const task = await tx.task((fact.parent?.task ?? fact.task) as TaskId);
    const input = task?.input as ToolTaskInput | undefined;
    check(task?.owner === generation.task && task.conversationId === conversation && input?.kind === "model" &&
      input.callId === (fact.parent?.call ?? fact.call), "forbidden");
    const entry = await tx.entry(input.assistant);
    const answer = entry?.model?.[0];
    check(entry?.kind === "pi.assistant" && entry.conversationId === conversation && entry.byTaskId === generation.task &&
      (latest.assistant === undefined || latest.assistant === entry.id) &&
      answer?.role === "assistant" && answer.stopReason === "toolUse", "forbidden");
    const stamp = stampOf(answer);
    const { recipient, run, call, role } = latest.visible;
    check(stamp?.call === call && stamp.agent.id === recipient.id && stamp.agent.definition === recipient.definition &&
      stamp.run === run && stamp.operation === role, "stale");
    for (const attempt of new Set([first, latest])) {
      const visible = attempt.visible;
      const claim = await requestClaim(this.#docs.read, this.host, this.scope, work,
        { recipient: recipient.id, request: visible.request, conversation: String(conversation) });
      check(claim.input === generation.input && key(claim) === attempt.stamp, "stale");
      if (attempt === latest) {
        check(claim.task === generation.task, "stale");
        continue;
      }
      // Pi hands the same placed input to a new generation after tools.
      // Only the original task can attest its already checked answer.
      const prior = await tx.task(claim.task as TaskId);
      check(first.assistant && prior?.kind === "pi.generation" && !prior.abortRequested &&
        prior.conversationId === conversation && prior.state.status === "terminal" &&
        prior.state.outcome.status === "completed" &&
        (prior.state.outcome.result as GenerationResult).entryId === first.assistant, "stale");
    }
    return { receipt: first.receipt(), assistant: entry.id };
  }

  // A later stage must still be produced by the original Pi task. Cache the
  // checked request only for this transaction, across its immutable parts.
  async #seal(event: WorkEvent, row: Delivery, custody: string) {
    const id = key(this.#root, "request", this.scope.path, this.scope.generation, event.work, row.recipient, row.request);
    if (this.#claim?.id !== id) {
      const claim = await this.#docs.read<RequestClaim>(delivery, id);
      check(claim && claim.custody === custody, "forbidden");
      const generation = await requestGeneration(this.#docs.tx, claim.conversation);
      check(claim.task === generation.task && claim.input === generation.input, "stale");
      this.#claim = { id, conversation: claim.conversation, placement: claim.placement, ...generation };
    }
    const { task, input, conversation } = this.#claim;
    check(String(conversation) === row.conversation, "forbidden");
    return seal({ event, delivery: row, task, input }, custody, this.#claim.placement);
  }

  async observe(work: WorkRef, item: Observation): Promise<Delivery> {
    this.#record({ work, item });
    check(item.source.space === this.scope.path.space && !!item.request && !!item.recipient && !!item.id);
    const group = key(this.#root, this.scope.path, this.scope.generation, work, item.recipient);
    const id = key(group, item.request, item.id);
    const stage = key(id, item.status);
    const stageDraft = await this.#docs.draft(delivery, stage);
    const old = stageDraft.read<Delivery>();
    await this.#docs.put(delivery, key(stage, "identity"), item);
    if (old) return old;
    // Consecutive stages for a part share its rolling draft. Read it
    // anew for each transition and keep each stage immutable above.
    if (this.#latest?.id !== id) this.#latest = { id, draft: await this.#docs.draft(delivery, id) };
    const latest = this.#latest.draft;
    const prior = latest.read<Delivery>();
    if (!prior) check(item.status === "offered");
    else {
      check(key(prior.source, prior.conversation, prior.mode, prior.requiredBy, prior.recoveryRef) ===
        key(item.source, item.conversation, item.mode, item.requiredBy, item.recoveryRef));
      const next: Record<Delivery["status"], Delivery["status"][]> = {
        offered: ["admitted", "unknown"], admitted: ["request-visible", "unknown"],
        "request-visible": ["transport", "response", "acknowledged"], unknown: ["transport", "response"],
        transport: ["response", "acknowledged"], response: ["acknowledged"], acknowledged: [],
      };
      check(next[prior.status].includes(item.status));
      if (item.status === "acknowledged") check(prior.visibleSeq && prior.sentSeq);
    }
    const seq = await this.#next();
    const row: Delivery = { ...item, offeredSeq: prior?.offeredSeq ?? seq };
    const positions = {
      admitted: "placedSeq", "request-visible": "visibleSeq", transport: "sentSeq",
      response: "responseSeq", acknowledged: "acknowledgedSeq",
    } as const;
    for (const [status, prop] of Object.entries(positions)) {
      const field = prop as typeof positions[keyof typeof positions];
      if (prior?.[field]) row[field] = prior[field];
      if (item.status === status && !(status === "transport" && item.form === "unknown")) row[field] = seq;
    }
    stageDraft.put(row);
    latest.put(row, true);
    await this.#docs.append(group, row);
    await this.#docs.append(key(group, item.request), row);
    await this.enqueue({ id: stage, work, kind: "delivery", rev: item.source.rev, audience: [item.recipient], causeId: item.id, payloadRef: item.source }, row);
    return row;
  }

  async enqueue(input: Pick<WorkEvent, "id" | "work" | "kind" | "rev" | "audience" | "causeId" | "payloadRef">, row?: Delivery): Promise<WorkEvent> {
    this.#record(input);
    const { generation, path } = this.scope;
    check(input.id && input.work.assignment && input.work.attempt && input.rev && input.audience.length &&
      (!input.payloadRef || isRef(input.payloadRef, path.space)));
    const id = key(this.#store, "event", input.id);
    const stored = await this.#docs.draft(outbox, id);
    const previous = stored.read<WorkEvent>();
    const event: WorkEvent = previous ?? { ...input, scope: path, generation, sourceStore: this.#store, seq: await this.#next(), at: this.host.now() };
    const seal = row && this.host.custody ? await this.#seal(event, row, this.host.custody) : undefined;
    await this.#docs.put(outbox, key(id, "identity"), { input, generation, path, root: this.#root, seal });
    if (previous) return previous;
    stored.put(event);
    await this.#docs.put(outbox, key(this.#store, "event", event.id, "root"), this.#root);
    await this.#docs.append(key(this.#root, path, generation, "pending"), event);
    return event;
  }

  async acknowledge(event: WorkEvent, ack: EventAck, position: number): Promise<void> {
    const head = event.kind === "delivery" ? await packetOf(this.#docs.read, this.host, this.scope, event, this.#docs.tx) : undefined;
    const packet = head?.packet;
    const access = { action: "publish", event, packet } as const;
    this.#allow(access);
    if (packet) {
      check(ack.deliveryDigest === digest(canonical(packet)), "conflict");
      const { source, requiredBy, recoveryRef } = packet.delivery;
      const seen = new Set<string>();
      for (const ref of [this.scope.grant, source, requiredBy, recoveryRef]) {
        if (ref) check(await fresh(this.#docs.read, this.#root, this.host, this.scope, ref, seen), "stale");
      }
    }
    check(event.sourceStore === this.#store && sequence(event.seq) && event.generation === this.scope.generation &&
      key(event.scope) === key(this.scope.path) && event.id === ack.id && event.seq === ack.seq && event.sourceStore === ack.sourceStore &&
      event.generation === ack.generation && (ack.status === "recorded" || ack.status === "duplicate"));
    const list = key(this.#root, this.scope.path, this.scope.generation, "pending");
    check(key(await this.#docs.read(index, key(list, position))) === key(event));
    const id = key(list, "ack");
    const last = await this.#docs.read<number>(outbox, id) ?? 0;
    check(!head?.current || head.current(), "forbidden");
    if (position > last) {
      check(position === last + 1);
      await this.#docs.put(outbox, id, position, true);
    }
    this.#allow(access);
    check(!head?.current || head.current(), "forbidden");
  }

  // Return the ack to the producer only after the enclosing commit resolves.
  async receive(event: WorkEvent, apply: (tx: Tx) => Promise<void>): Promise<EventAck> {
    this.#allow({ action: "receive", event });
    const { sourceStore, generation, id, seq } = event;
    check(generation === this.scope.generation && key(event.scope) === key(this.scope.path) && sequence(seq) &&
      !!sourceStore && !!id && event.rev && event.work?.assignment && event.work.attempt && event.audience.length &&
      (!event.payloadRef || isRef(event.payloadRef, this.scope.path.space)));
    if (sourceStore === this.#store) {
      check(key(await this.#docs.read(outbox, key(sourceStore, "event", id))) === key(event));
      check(key(await this.#docs.read(outbox, key(sourceStore, "event", id, "root"))) === key(this.#root));
    } else check(this.host.confirms(this.scope, { event }, this.#docs.tx), "forbidden");
    const identity = key(event, this.#root);
    const byId = await this.#docs.put(inbox, key("id", sourceStore, id), identity);
    const bySeq = await this.#docs.put(inbox, key("seq", sourceStore, seq), identity);
    check(byId === bySeq);
    if (byId) await apply(this.#docs.tx);
    this.#allow({ action: "receive", event });
    return { sourceStore, generation, id, seq, status: byId ? "recorded" : "duplicate" };
  }

  // Only claim may compare a previous run's record. Every operation
  // returned to a caller must also pass the original custody check.
  async #recordedOperation(op: string) {
    this.#allow({ action: "recover", op });
    const row = await this.#docs.read<Operation>(effect, key(this.#store, "operation", op));
    if (row !== undefined) check(row?.admission?.op === op && row.fact && key(row.admission.scope) === key(this.scope), "forbidden");
    return row;
  }

  async #childRun({ fact }: Operation) {
    this.#docs.budget.visit(2);
    const pi = await this.#docs.tx.task(fact.task as TaskId);
    const live = (await this.#docs.tx.doc(LiveDoc, fact.conversation)).run;
    check(live?.inputs[0] && !live.afterRun && pi?.kind === "pi.tool" && pi.conversationId === fact.conversation &&
      pi.state.status !== "terminal" && pi.owner === (fact.parent?.task ?? live.taskId), "forbidden");
    return live;
  }

  async #link(row: Operation) {
    if (!this.host.child) return resultLink(row);
    const run = await this.#childRun(row);
    return resultLink(row, run.inputs[0], run.taskId);
  }

  async operation(op: string): Promise<Operation | undefined> {
    const row = await this.#recordedOperation(op);
    if (row) {
      check(!this.host.custody || this.host.custody === row.fact.custody, "forbidden");
      if (this.host.child && this.host.recoveryOp !== op) await this.#childRun(row);
      // JSON omits the explicit chatless discriminator. Restore only from the authenticated scope.
      Object.assign(row.admission.scope, { chat: this.scope.chat });
    }
    return row;
  }

  async answer(row: Operation, answer: NonNullable<Operation["answer"]>) {
    this.#record(answer);
    const op = row.admission.op;
    check(row.phase === "closed" && key(await this.operation(op)) === key(row));
    check(!row.answer || key(row.answer) === key(answer), "conflict");
    const closed = { ...row, answer };
    if (this.host.custody && !row.fact.parent) {
      // Pi drops task memos at settlement. Bind the exact closed record
      // while the producer still has the authenticated execute checkpoint.
      const id = key(this.#store, "tool-result", row.fact.conversation, row.fact.task);
      const previous = await this.#docs.read<ResultLink>(effect, id);
      const link = await this.#link(row);
      const next = { ...link, answer: key(closed) };
      check(key(previous) === key(link) || key(previous) === key(next), "unreadable");
      await this.#docs.put(effect, id, next, true);
    }
    await this.#docs.put(effect, key(this.#store, "operation", op), closed, true);
  }

  // Reserve every unit before opening a participant. Keep the original
  // task binding independent of the reverse index used for recovery.
  async invocation(row: Operation) {
    this.#record(row);
    const { admission, targets, fact } = row;
    const { invocation, op, intents } = admission;
    check(!this.host.custody || this.host.custody === fact.custody, "forbidden");
    check(key(admission.scope) === key(this.scope) && invocation === key(this.scope, fact.conversation, fact.task) &&
      !!op && row.negative === undefined && admission.fences.length === 0 &&
      row.phase === "reserved" && !row.started && intents.length === targets.length, "forbidden");
    check(intents.length <= this.#scan, "overloaded");
    check(fact.tool && fact.call && fact.identity && fact.argsDigest && (!!fact.parent === !!admission.parent));
    if (fact.parent) {
      const parent = await this.#docs.read<{ invocation: string; op: string }>(effect,
        key(this.#store, "invocation", fact.conversation, fact.parent.task));
      check(parent && parent.invocation === admission.parent && parent.op !== op && fact.parent.keyDigest, "forbidden");
      const owner = await this.operation(parent.op);
      check(owner?.phase === "dispatched" && owner.fact.call === fact.parent.call &&
        owner.admission.invocation === admission.parent, "forbidden");
    }
    check(await this.#docs.put(effect, key(this.#store, "invocation", fact.conversation, fact.task), { invocation, op }));
    if (this.host.custody && !fact.parent) {
      check(await this.#docs.put(effect, key(this.#store, "tool-result", fact.conversation, fact.task), await this.#link(row)));
    }
    check(await this.#docs.put(effect, key(this.#store, "operation", op), row));
    for (const [index, intent] of intents.entries()) {
      const target = targets[index]!;
      check(intent.op === op && intent.index === index && target.action && target.target.id === intent.target &&
        key(intent.origin, intent.basis) === key(admission.work, admission.basis));
      check((await this.reserve(intent, target.target)).created);
    }
  }

  async prepare(op: string, index: number, fence?: Fence) {
    const row = await this.operation(op);
    check(row && row.phase === "reserved");
    this.#record(row);
    const { admission, targets } = row;
    check(targets[index]?.bindingRev && !admission.fences.some(f => f.index === index));
    if (!fence) {
      check(row.started <= index);
      row.started = index + 1;
    } else {
      check(row.started === index + 1 && fence.index === index);
      matchFence(row, fence);
      row.admission = { ...admission, fences: [...admission.fences, fence] };
    }
    await this.#docs.put(effect, key(this.#store, "operation", op), row, true);
  }

  async negative(op: string, index: number) {
    const row = await this.operation(op);
    check(row && row.phase === "reserved" && row.started === index + 1 && !row.admission.fences.some(f => f.index === index));
    await this.#docs.put(effect, key(this.#store, "operation", op), { ...row, phase: "cancelling", negative: index }, true);
  }

  async dispatch(op: string) {
    const row = await this.operation(op);
    check(row && row.phase === "reserved");
    this.#record(row);
    const { admission, targets } = row;
    check(targets.filter(t => t.bindingRev).length === admission.fences.length);
    for (const fence of admission.fences) matchFence(row, fence);
    await this.verify(admission.basis);
    await this.verify({ ...admission.basis, sources: [this.scope.grant, ...admission.approvals,
      ...admission.intents.flatMap(i => i.consentRef ? [i.consentRef] : [])], reads: [], contracts: [] });
    for (const intent of admission.intents) this.#allow({ action: "effect", intent });
    await this.#docs.put(effect, key(this.#store, "operation", op), { ...row, phase: "dispatched" }, true);
    return admission;
  }

  async park(op: string, identity: string, parked: NonNullable<Operation["parked"]>) {
    const row = await this.operation(op);
    check(row?.phase === "dispatched" && row.fact.identity === identity);
    this.#record(parked);
    await this.#docs.put(effect, key(this.#store, "operation", op), { ...row, parked }, true);
  }

  async recovering(op: string) {
    const row = await this.operation(op);
    check(row, "unknown");
    if (row.phase === "reserved") {
      row.phase = "cancelling";
      await this.#docs.put(effect, key(this.#store, "operation", op), row, true);
    }
    return row;
  }

  async replayReceipt(intent: EffectIntent) {
    this.#allow({ action: "effect", intent });
    this.#allow({ action: "receipt", intent });
    const receipt = await this.recoveryReceipt(intent);
    check(receipt.state === "committed" && this.host.confirms(this.scope, { intent, receipt }, this.#docs.tx), "stale");
    return receipt;
  }

  async recoveryReceipt(intent: EffectIntent) {
    this.#allow({ action: "recover", op: intent.op });
    const id = key(this.#store, "intent", intent.op, intent.index);
    if (this.host.custody) {
      const row = await this.operation(intent.op);
      check(row && key(row.admission.intents[intent.index]) === key(intent) &&
        await this.#docs.read(effect, key(id, "owner")) === key(this.scope), "forbidden");
    }
    const found = await this.#docs.read<Effect>(effect, id);
    check(found && key(found.intent) === key(intent) && sequence(found.receipt.seq));
    return found.receipt;
  }

  // Remote sequences are in the coordinator's store, independent of Pi's
  // reservation sequence. Never use this path for a local write or a new intent.
  async importDecision(intent: EffectIntent, fenceId: string, receipt: Receipt) {
    bounded(receipt, this.host.limits(this.scope).bytes);
    const { op, index } = intent;
    const row = await this.operation(op);
    const fence = row?.admission.fences.find(f => f.index === index);
    check(row?.phase === "dispatched" && row.targets[index]?.local === false &&
      key(row.admission.intents[index]) === key(intent) && fence && fence.id === fenceId);
    matchFence(row, fence);
    const id = key(this.#store, "intent", op, index);
    const found = await this.#docs.read<Effect>(effect, id);
    check(found && key(found.intent, found.target) === key(intent, row.targets[index]!.target) &&
      await this.#docs.read(effect, key(id, "owner")) === key(this.scope) && receipt.state === "committed");
    check(this.host.committed?.(this.scope, intent, fence, receipt), "unresolved");
    if (found.receipt.state === "committed") {
      check(key(found.receipt) === key(receipt));
      return;
    }
    check(found.receipt.state === "pending");
    matchReceipt(intent, found.target, receipt, found.receipt, true);
    await this.#docs.put(effect, key(id, found.receipt.seq), found);
    await this.#docs.put(effect, id, { ...found, receipt }, true);
    check(this.host.committed?.(this.scope, intent, fence, receipt), "unresolved");
  }

  async abortUnit(row: Operation, intent: EffectIntent) {
    const { op, index } = intent;
    const current = await this.operation(op);
    check(current && key(current) === key(row) && key(intent) === key(row.admission.intents[index]));
    const id = key(this.#store, "intent", op, index);
    const found = await this.#docs.read<Effect>(effect, id);
    check(found && key(found.intent) === key(intent));
    if (["refused", "conflict", "declined"].includes(found.receipt.state)) return;
    check(["pending", "staged", "uncertain"].includes(found.receipt.state));
    const receipt: Receipt = { ...found.receipt, state: "refused", seq: await this.#next(), cause: "aborted" };
    await this.#docs.put(effect, key(id, found.receipt.seq), found);
    await this.#docs.put(effect, id, { ...found, receipt }, true);
    this.#allow({ action: "recover", op });
  }

  async closeOperation(row: Operation, answers: readonly (Receipt | "aborted")[]) {
    const { op, intents } = row.admission;
    const current = await this.operation(op);
    check(current && key(current) === key(row) && answers.length === intents.length);
    for (const intent of intents) {
      const id = key(this.#store, "intent", op, intent.index);
      const found = await this.#docs.read<Effect>(effect, id);
      const answer = answers[intent.index];
      check(found && key(found.intent) === key(intent) && answer);
      if (answer === "aborted") {
        check(["refused", "conflict", "declined"].includes(found.receipt.state));
      } else {
        // Reconciliation acknowledges the owning commit. It cannot mint a result.
        check(row.phase === "dispatched" && key(answer) === key(found.receipt) &&
          answer.state === "committed" && sequence(answer.seq) && answer.attempt === intent.origin.attempt &&
          answer.op === op && answer.index === intent.index);
      }
    }
    await this.#docs.put(effect, key(this.#store, "operation", op), { ...row, phase: "closed" }, true);
  }

  async reserve(intent: EffectIntent, target?: Ref): Promise<{ created: boolean; receipt: Receipt }> {
    this.#allow({ action: "receipt", intent });
    check(intent.actor === this.scope.principal && !!intent.kind && !!intent.target && !!intent.op && !!intent.argsDigest &&
      intent.origin?.attempt && intent.origin.assignment && Number.isSafeInteger(intent.index) && intent.index >= 0);
    if (this.host.custody) {
      const row = await this.operation(intent.op);
      check(row && key(row.admission.intents[intent.index]) === key(intent) &&
        (!target || key(row.targets[intent.index]?.target) === key(target)), "forbidden");
    }
    const id = key(this.#store, "intent", intent.op, intent.index);
    const found = await this.#docs.read<Effect>(effect, id);
    if (found) {
      check(await this.#docs.read(effect, key(id, "owner")) === key(this.scope));
      check(key(found.intent) === key(intent) && (!target || key(target) === key(found.target)));
      return { created: false, receipt: found.receipt };
    }
    this.#allow({ action: "effect", intent });
    check(target && isRef(target, this.scope.path.space) && target.id === intent.target);
    await this.verify(intent.basis);
    const receipt: Receipt = {
      op: intent.op, index: intent.index, attempt: intent.origin.attempt, state: "pending",
      changes: [], prior: [], resultRefs: [], seq: await this.#next(),
    };
    await this.#docs.put(effect, id, { intent, target, receipt });
    await this.#docs.put(effect, key(id, "owner"), key(this.scope));
    return { created: true, receipt };
  }

  async finish(intent: EffectIntent, expected: Sequence, outcome: Outcome): Promise<Receipt> {
    this.#allow({ action: "effect", intent });
    bounded(outcome, this.host.limits(this.scope).bytes);
    const id = key(this.#store, "intent", intent.op, intent.index);
    const found = await this.#docs.read<Effect>(effect, id);
    check(sequence(expected) && found && key(found.intent) === key(intent) &&
      ["op", "index", "attempt", "seq"].every(field => !Object.hasOwn(outcome, field)));
    check(await this.#docs.read(effect, key(id, "owner")) === key(this.scope));
    const operation = await this.operation(intent.op);
    if (this.host.custody) check(operation && key(operation.admission.intents[intent.index]) === key(intent), "forbidden");
    if (found.receipt.seq !== expected) {
      check(await this.#docs.read(effect, key(id, "outcome", expected)) === key(outcome, found.receipt));
      await this.verify(intent.basis);
      check(this.host.confirms(this.scope, { intent, receipt: found.receipt }, this.#docs.tx), "stale");
      return found.receipt;
    }
    const prior = found.receipt.state;
    const fence = operation?.admission.fences.find(f => f.index === intent.index);
    if (operation) {
      check(operation.phase === "dispatched" && operation.targets[intent.index]?.local !== false && key(operation.admission.intents[intent.index]) === key(intent));
      await this.verify({ scope: this.scope.path, reads: [], contracts: [],
        sources: [...operation.admission.approvals, ...intent.consentRef ? [intent.consentRef] : []] });
    }
    if (!["uncertain", "refused", "conflict", "declined"].includes(outcome.state)) await this.verify(intent.basis);
    const receipt: Receipt = { ...outcome, op: intent.op, index: intent.index, attempt: found.receipt.attempt, seq: await this.#next() };
    matchReceipt(intent, found.target, receipt, found.receipt);
    check(this.host.confirms(this.scope, { intent, receipt }, this.#docs.tx));
    if (fence) {
      check(operation && this.host.decide && receipt.state === "committed" && prior === "pending");
      matchFence(operation, fence);
      await this.host.decide(this.scope, fence, { state: "committed", fence: fence.id,
        receipt: { ...receipt, state: "committed" } }, this.#docs.tx);
    }
    await this.#docs.put(effect, key(id, expected), found);
    await this.#docs.put(effect, key(id, "outcome", expected), key(outcome, receipt));
    await this.#docs.put(effect, id, { ...found, receipt }, true);
    await this.enqueue({ id: key(id, receipt.seq), work: intent.origin, kind: "effect", audience: [intent.actor], rev: receipt.seq, causeId: intent.op, payloadRef: receipt.destinationRef });
    return receipt;
  }

  async release(value: ReleaseCut): Promise<void> {
    this.#record(value);
    check(key(value.scope) === key(this.scope.path) && !!value.prepare && !!value.lead);
    const id = key(this.#root, "cut", value.prepare);
    const { state, completion, ...positions } = value;
    const prepared = await this.#docs.read(cut, key(id, "prepared"));
    check(state === "prepared" || prepared);
    await this.#docs.put(cut, id, positions);
    const completed = await this.#docs.read(cut, key(id, "complete"));
    if (completed) {
      check(key(completed) === key(value));
      return;
    }
    if (state !== "unresolved") {
      check(sequence(value.high) && value.sessions.length && value.sessions.some(s => s.key === value.lead) &&
        (!value.writer || value.sessions.some(s => s.key === value.writer)) &&
        new Set(value.sessions.map(s => s.key)).size === value.sessions.length);
      check(this.host.confirms(this.scope, { cut: value }, this.#docs.tx), "stale");
      await this.verify({ scope: value.scope, sources: [...value.parts, ...value.windows], reads: [], contracts: [] });
      check(value.sessions.length <= this.#scan && value.high === await this.high(), "stale");
      for (const session of value.sessions) {
        check(!!session.incarnation && !!session.key && !!session.inbox && Number.isSafeInteger(session.entry) && Number.isSafeInteger(session.conversation) &&
          await this.#docs.tx.latestEntryId(session.conversation as ConversationId) === session.entry, "stale");
      }
    }
    if (state === "complete") {
      check(!!completion && prepared);
      await this.#docs.put(cut, key(id, "complete"), value);
    } else await this.#docs.put(cut, key(id, state), value);
  }
}
