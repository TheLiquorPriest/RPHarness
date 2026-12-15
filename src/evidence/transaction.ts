// §5.delivery, §5.revisions, §5.recovery. These writes join the Pi checkpoint or effect.
// Pi orders commits. Source identity, negative reads and recipients belong to the host.
import type { ContextView, ConversationId, EntryId, Tx } from "@earendil-works/pi-durable";
import type { Basis, Delivery, EffectIntent, EventAck, EvidenceEdge, Receipt, Ref, ReleaseCut, Sequence, SourceMaterial, SourceNote, TrustedScope } from "../contract/evidence";
import { checkView, replaceAtView, type LaidRequest } from "../durable/edits";
import type { ToolAdmission } from "../contract/tools";
import type { WorkEvent, WorkRef } from "../contract/work";
import { check, cut, delivery, dependency, digest, Documents, effect, field, inbox, index, key, note, noteList, outbox, partition, revision, valid, type Access, type EvidenceHost, type Read } from "./storage";

export type StoredSource = { source: Ref; basis: Basis; dependencies: Ref[] };
export type Effect = { intent: EffectIntent; receipt: Receipt };
type Outcome = Omit<Receipt, "op" | "index" | "seq" | "attempt" | "state"> & { state: Exclude<Receipt["state"], "pending"> };
type Observation = Omit<Delivery, "offeredSeq" | "placedSeq" | "visibleSeq" | "sentSeq" | "responseSeq" | "acknowledgedSeq">;
export type StoredNote = { item: SourceNote; seq: Sequence };
export type Field = { total: number; chunk: number; digest: string };
export const refsOf = (basis: Basis): Ref[] => [
  ...basis.sources, ...basis.contracts, ...basis.reads.flatMap((r) => [r.query, r.visibility, r.collection]),
];

export function address(root: string, ref: Ref): string {
  return key(root, ref.space, ref.kind, ref.id, ref.rev, ref.part);
}

export async function fresh(read: Read, root: string, branch: string, ref: Ref): Promise<boolean> {
  const identity = await read<Ref>(revision, key("identity", address(root, ref)));
  if (identity && key(identity) !== key(ref)) return false;
  const stored = await read<StoredSource>(revision, address(root, ref));
  if (stored && key(stored.source) !== key(ref)) return false;
  for (const source of [ref, ...stored?.dependencies ?? []]) {
    if (await read<boolean>(dependency, key(root, branch, "held", source))) return false;
  }
  return true;
}

export class EvidenceTransaction {
  readonly #docs: Documents;
  readonly #root: string;
  readonly #store: string;
  readonly #branch: string;
  readonly #scan: number;

  constructor(private host: EvidenceHost, private scope: TrustedScope, tx: Tx) {
    this.#docs = new Documents(tx);
    this.#store = host.store(scope);
    this.#root = partition(scope, this.#store);
    this.#branch = scope.path.branch;
    this.#scan = host.limits(scope).scan;
  }

  #allow(access: Access): void {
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
    const seq = String(BigInt(await this.#docs.read<Sequence>(index, id) ?? "0") + 1n) as Sequence;
    await this.#docs.put(index, id, seq, true);
    return seq;
  }

  // Validate the host's current stamp as well as local invalidation. Never enter a host
  // async validator or snapshot on Pi's mutation line.
  async verify(basis: Basis): Promise<void> {
    check(key(basis.scope) === key(this.scope.path), "stale");
    check(basis.sources.length + basis.contracts.length + basis.reads.length * 3 <= this.#scan, "overloaded");
    const refs = refsOf(basis);
    check(refs.length <= this.#scan, "overloaded");
    for (const ref of refs) {
      check(ref.space === this.scope.path.space && await fresh(this.#docs.read, this.#root, this.#branch, ref), "stale");
    }
    check(this.host.current(this.scope, basis) === true, "stale");
  }

  // Store the transitive read set at derivation, so a withdrawal fences all descendants
  // immediately, even if the caller has only visited the first refresh page.
  async source(source: Ref, basis: Basis, edges: readonly Omit<EvidenceEdge, "recordedSeq">[] = []): Promise<void> {
    this.#record({ source, basis, edges });
    check(source.space === this.scope.path.space && !!source.digest && !!source.rev);
    await this.verify(basis);
    const dependencies = new Map<string, Ref>();
    const direct = refsOf(basis);
    check(edges.length <= this.#scan, "overloaded");
    for (const edge of edges) {
      check(key(edge.to) === key(source));
      if (edge.strength === "direct" && edge.relation !== "possible_match") direct.push(edge.from);
    }
    for (const ref of direct) {
      const parent = await this.#docs.read<StoredSource>(revision, address(this.#root, ref));
      check(!parent || key(ref) === key(parent.source));
      for (const item of [ref, ...parent?.dependencies ?? []]) {
        check(item.space === source.space && address(this.#root, item) !== address(this.#root, source));
        dependencies.set(key(item), item);
        check(dependencies.size <= this.#scan, "overloaded");
      }
    }
    for (const item of dependencies.values()) {
      check(!await this.#docs.read(dependency, key(this.#root, this.#branch, "held", item)), "stale");
    }
    const id = address(this.#root, source);
    await this.#docs.put(revision, key("identity", id), source);
    const stored: StoredSource = { source, basis, dependencies: [...dependencies.values()] };
    await this.#docs.put(revision, id, stored);
    for (const ref of dependencies.values()) {
      const list = key(this.#root, this.#branch, "derived", ref);
      if (await this.#docs.put(dependency, key(list, source), true)) await this.#docs.append(list, source);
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
    check(stored && key(stored.source) === key(next) && !await fresh(this.#docs.read, this.#root, this.#branch, previous));
    check(await fresh(this.#docs.read, this.#root, this.#branch, next));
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
    check(!!name && ref.space === this.scope.path.space && text.isWellFormed());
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

  async note(reader: string, item: SourceNote, text: string): Promise<Sequence> {
    this.#record({ reader, item });
    const origin = this.host.lineage(this.scope, reader)[0];
    check(origin && origin.through === undefined && !!origin.incarnation && item.source.space === this.scope.path.space &&
      item.note.space === this.scope.path.space && origin.author === item.author && origin.session === item.session &&
      key(origin.path) === key(this.scope.path) && key(item.scope) === key(origin.path) && digest(text) === item.source.digest);
    check(await fresh(this.#docs.read, this.#root, this.#branch, item.source), "stale");
    const list = noteList(this.#root, reader, origin, item.source);
    const id = key(list, item.note);
    const old = await this.#docs.read<StoredNote>(note, id);
    if (old) return old.seq;
    const seq = await this.#next();
    await this.#docs.put(note, id, { item, seq });
    await this.#docs.append(list, { item, seq });
    return seq;
  }

  async claim(work: WorkRef, request: string, recipient: string, conversation: ConversationId, view: ContextView) {
    this.#record({ work, request, recipient, conversation });
    check(!!request && !!recipient);
    await checkView(this.#docs.tx, conversation, view);
    const id = key(this.#root, "request", this.scope.path, this.scope.generation, work, recipient, request);
    check(await this.#docs.put(delivery, id, conversation), "uncertain");
  }

  async observe(work: WorkRef, item: Observation): Promise<Delivery> {
    this.#record({ work, item });
    check(item.source.space === this.scope.path.space && !!item.request && !!item.recipient && !!item.id);
    const group = key(this.#root, this.scope.path, this.scope.generation, work, item.recipient);
    const id = key(group, item.request, item.id);
    const stage = key(id, item.status);
    const old = await this.#docs.read<Delivery>(delivery, stage);
    await this.#docs.put(delivery, key(stage, "identity"), item);
    if (old) return old;
    const prior = await this.#docs.read<Delivery>(delivery, id);
    check(prior ? key(prior.source, prior.conversation, prior.mode) === key(item.source, item.conversation, item.mode) : item.status === "offered");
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
    await this.#docs.put(delivery, stage, row);
    await this.#docs.put(delivery, id, row, true);
    await this.#docs.append(group, row);
    await this.#docs.append(key(group, item.request), row);
    await this.enqueue({ id: stage, work, kind: "delivery", rev: item.source.rev, audience: [item.recipient], causeId: item.id, payloadRef: item.source });
    return row;
  }

  async enqueue(input: Pick<WorkEvent, "id" | "work" | "kind" | "rev" | "audience" | "causeId" | "payloadRef">): Promise<WorkEvent> {
    this.#record(input);
    const { generation, path } = this.scope;
    const id = key(this.#store, "event", input.id);
    await this.#docs.put(outbox, key(id, "identity"), { input, generation, path, root: this.#root });
    const previous = await this.#docs.read<WorkEvent>(outbox, id);
    if (previous) return previous;
    const event: WorkEvent = { ...input, scope: path, generation, sourceStore: this.#store, seq: await this.#next(), at: this.host.now() };
    await this.#docs.put(outbox, id, event);
    await this.#docs.append(key(this.#root, path, generation, "pending"), event);
    return event;
  }

  async acknowledge(event: WorkEvent, ack: EventAck, position: number): Promise<void> {
    this.#allow({ action: "publish", event });
    check(event.id === ack.id && event.seq === ack.seq && event.sourceStore === ack.sourceStore &&
      event.generation === ack.generation && (ack.status === "recorded" || ack.status === "duplicate"));
    const list = key(this.#root, this.scope.path, this.scope.generation, "pending");
    check(key(await this.#docs.read(index, key(list, position))) === key(event));
    const id = key(list, "ack");
    const last = await this.#docs.read<number>(outbox, id) ?? 0;
    if (position <= last) return;
    check(position === last + 1);
    await this.#docs.put(outbox, id, position, true);
  }

  // Return the ack to the producer only after the enclosing commit resolves.
  async receive(event: WorkEvent, apply: (tx: Tx) => Promise<void>): Promise<EventAck> {
    this.#allow({ action: "receive", event });
    const { sourceStore, generation, id, seq } = event;
    check(generation === this.scope.generation && key(event.scope) === key(this.scope.path) && /^(0|[1-9]\d*)$/.test(seq));
    const identity = key(event, this.#root);
    const byId = await this.#docs.put(inbox, key("id", sourceStore, id), identity);
    const bySeq = await this.#docs.put(inbox, key("seq", sourceStore, seq), identity);
    check(byId === bySeq);
    if (byId) await apply(this.#docs.tx);
    return { sourceStore, generation, id, seq, status: byId ? "recorded" : "duplicate" };
  }

  // Pi retains the actual arguments in the protected tool task. This row binds them to
  // the approved operation without copying them or the switch target to ordinary logs.
  async invocation(admission: ToolAdmission, fact: {
    tool: string; task: number; conversation: ConversationId; identity: string; call: string; argsDigest: string;
  }) {
    this.#record({ admission, fact });
    check(key(admission.scope) === key(this.scope) && !!admission.invocation && !!admission.op, "forbidden");
    check(admission.intents.length <= this.#scan, "overloaded");
    const { invocation, parent, op, work, approvals, fences } = admission;
    await this.#docs.put(effect, key(this.#root, "invocation", invocation),
      { ...fact, invocation, parent, op, work, approvals, fences });
  }

  async reserve(intent: EffectIntent): Promise<{ created: boolean; receipt: Receipt }> {
    this.#allow({ action: "receipt", intent });
    check(intent.actor === this.scope.principal && !!intent.op && !!intent.argsDigest && Number.isSafeInteger(intent.index) && intent.index >= 0);
    const id = key(this.#store, "intent", intent.op, intent.index);
    const found = await this.#docs.read<Effect>(effect, id);
    if (found) {
      check(await this.#docs.read(effect, key(id, "owner")) === this.#root);
      check(key(found.intent) === key(intent));
      return { created: false, receipt: found.receipt };
    }
    this.#allow({ action: "effect", intent });
    await this.verify(intent.basis);
    const receipt: Receipt = {
      op: intent.op, index: intent.index, attempt: intent.origin.attempt, state: "pending",
      changes: [], prior: [], resultRefs: [], seq: await this.#next(),
    };
    await this.#docs.put(effect, id, { intent, receipt });
    await this.#docs.put(effect, key(id, "owner"), this.#root);
    return { created: true, receipt };
  }

  async finish(intent: EffectIntent, expected: Sequence, outcome: Outcome): Promise<Receipt> {
    this.#allow({ action: "effect", intent });
    const id = key(this.#store, "intent", intent.op, intent.index);
    const found = await this.#docs.read<Effect>(effect, id);
    check(found && key(found.intent) === key(intent));
    check(await this.#docs.read(effect, key(id, "owner")) === this.#root);
    if (found.receipt.seq !== expected) {
      check(await this.#docs.read(effect, key(id, "outcome", expected)) === key(outcome));
      return found.receipt;
    }
    const prior = found.receipt.state;
    if (prior === "pending" || prior === "staged") {
      if (!["uncertain", "refused", "conflict", "declined"].includes(outcome.state)) await this.verify(intent.basis);
    } else if (prior === "uncertain") check(!!outcome.destinationRef);
    else check(["committed", "applied", "placed"].includes(prior) && ["reversed", "superseded", "placed"].includes(outcome.state) && prior !== outcome.state);
    const receipt: Receipt = { ...outcome, op: intent.op, index: intent.index, attempt: found.receipt.attempt, seq: await this.#next() };
    await this.#docs.put(effect, key(id, expected), found);
    await this.#docs.put(effect, key(id, "outcome", expected), key(outcome));
    await this.#docs.put(effect, id, { intent, receipt }, true);
    await this.enqueue({ id: key(id, receipt.seq), work: intent.origin, kind: "effect", audience: [intent.actor], rev: receipt.seq, causeId: intent.op, payloadRef: receipt.destinationRef });
    return receipt;
  }

  async release(value: ReleaseCut): Promise<void> {
    this.#record(value);
    check(key(value.scope) === key(this.scope.path) && !!value.prepare && !!value.lead);
    const id = key(this.#root, "cut", value.prepare);
    const { state, completion, ...positions } = value;
    const prepared = await this.#docs.read(cut, key(id, "prepared"));
    if (state === "prepared" && !prepared) {
      check(value.sessions.length <= this.#scan && value.high === await this.high(), "stale");
      for (const session of value.sessions) {
        check(!!session.incarnation && !!session.key && Number.isSafeInteger(session.conversation) &&
          await this.#docs.tx.latestEntryId(session.conversation as ConversationId) === session.entry, "stale");
      }
    }
    await this.#docs.put(cut, id, positions);
    if (state === "complete") {
      check(!!completion && prepared);
      await this.#docs.put(cut, key(id, "complete"), value);
    } else await this.#docs.put(cut, key(id, state), value);
  }
}
