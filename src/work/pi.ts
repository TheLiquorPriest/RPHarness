// §5.delegation. Keep routing receipts in the same session as Pi's queues.
// An address identifies a destination. Only its current custodian can admit.
import { InboxDoc, LiveDoc, type ConversationId, type EntryId, type SubmissionId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { EvidencePort, Ref, SourceMaterial, TrustedRunScope, WorkLimits, WorkRef } from "../contract";
import type { ExecutorScope } from "../contract/executor";
import type { Binding } from "../harness/authority";
import { named, reference, sameScope } from "../harness/authority";
import type { Seat } from "../durable/seat";
import { admitWorkInput, heardSequence, saidDataOf, type SaidData } from "../durable/said";
import { workOutcome } from "../durable/helpers";
import { digest as textDigest } from "../evidence/storage";
import type { EvidenceTransaction } from "../evidence/transaction";
import type { Speaker } from "../standing/api";
import { digest, domain, family, heads, inputOf, locate, messages, narrow, same, size, trusted, type Dispatch,
  type LegacyLink, type Notice, type Slot, type WorkHost } from "./records";
import type { Phase } from "./runtime";
import type { createWork } from "./service";
import { Refusal } from "./waits";

export type Service = ReturnType<typeof createWork>;
export interface Member {
  actor: string;
  role?: string;
  registration?: string;
  run?: string;
  job?: string;
  scope: TrustedRunScope;
  conversation: ConversationId;
  key: string;
  node: string;
  /** Stable identity of the original custody, independent of the supervisor. */
  custody: Ref;
  limits: WorkLimits;
  peer: boolean;
  owed: boolean;
  expires?: number;
  status: "ready" | "held";
  listeners?: readonly TaskId[];
}

type Request = { work: WorkRef; submission: string; limits: WorkLimits; prior?: WorkRef; existing?: LegacyLink };
type QueueBinding = Pick<Binding, "current"> & {
  lease: Pick<Binding["lease"], "scope" | "actor" | "origin" | "limits" | "basis" | "store" | "use">;
};
export interface QueueFacts<B extends QueueBinding = Binding> {
  // Resolve an existing Team member and its remaining aggregate allowance at
  // this cut. These are local, read-only lookups under the host pin.
  member(binding: B, tx: Tx, actor: string, request?: Request): Promise<Member | undefined>;
  // A saved Team role must still match when the asynchronous reporter runs,
  // even after the last call has consumed the remaining budget.
  reporter?(binding: B, tx: Tx, executor: ExecutorScope, role: string): Promise<boolean>;
  // Charge against the owning run's existing aggregate budget. A denial
  // leaves no draft. A successful pin commits with the attempt.
  charge(binding: B, tx: Tx, member: Member, request: Request): Promise<boolean>;
  acceptance(binding: B, tx: Tx, call: Dispatch, to: string, ref: Ref, limits: WorkLimits): Promise<TrustedRunScope | undefined>;
  // Authenticated, bounded original material. Never a transcript or a tool argument.
  material(binding: B, tx: Tx, recipient: string, refs: Ref[], bytes: number):
    Promise<{ source: SourceMaterial; text: string; name: string }[] | undefined>;
  speaker(binding: B, tx: Tx, sender: string): Promise<Speaker | undefined>;
  notice(binding: B, tx: Tx, notice: Notice): Promise<string | undefined>;
  queue(binding: B, tx: Tx, node: string): Promise<ConversationId | undefined>;
  pending(binding: B, tx: Tx, node: string, ids: readonly SubmissionId[], remaining: number): Promise<string[]>;
  // Evidence owns the immutable field, under the verified producer partition.
  evidence(binding: B, seat: Seat): {
    parts(tx: Tx): Pick<EvidenceTransaction, "part">;
    field(tx: Tx, producer: ExecutorScope, ref: Ref, text: string): Promise<void>;
    range: WorkHost["range"];
  };
}

interface Link {
  conversation: ConversationId;
  id: SubmissionId;
  request: string;
  task: TaskId;
  key: string;
  messageRev?: string;
}

const links = family<Link>("admission");
const custody = family<Pick<Member, "conversation" | "custody" | "scope" | "actor" | "node" | "peer" | "key" | "expires" | "owed" | "role" | "registration">>("placement");
const pinned = ({ conversation, custody, scope, actor, node, peer, key, expires, owed, role, registration }: Member) =>
  ({ conversation, custody, scope, actor, node, peer, key, expires, owed, ...(role && { role }), ...(registration && { registration }) });

function matches(binding: QueueBinding, member: Member | undefined, actor: string, now: number): member is Member {
  return !!member && binding.current() && member.actor === actor && trusted(member.scope) &&
    same(domain(member.scope), domain(binding.lease.scope)) && named(member.scope.session) &&
    named(member.scope.generation) && named(member.scope.principal) && named(member.key) && named(member.node) &&
    reference(member.scope.grant, member.scope.path.space) && reference(member.custody, member.scope.path.space) &&
    (member.expires === undefined || Number.isSafeInteger(member.expires) && member.expires > now);
}

function exact(scope: ExecutorScope, other: TrustedRunScope) {
  const { executor, work, submission, ...base } = scope;
  return sameScope(base, other);
}

export function queueAdapter<B extends QueueBinding>(binding: B, seat: Seat, deps: QueueFacts<B>, now: () => number,
  check: () => void, resolveSources: EvidencePort["resolve"], phase?: Phase) {
  const { lease } = binding;
  const { documentBytes, inputBytes, scan } = lease.limits;
  const packet = phase?.packet;
  let admitted: { report: boolean; listeners: { task: TaskId; seq: number }[] } | undefined;

  async function resolve(tx: Tx, target: string, refs: Ref[]) {
    if (!refs.length || refs.length > scan || refs.some(ref => !reference(ref, lease.scope.path.space))) return;
    const access = await resolveSources(lease.scope, refs, target);
    if (access.status !== "resolved" || access.sources.length !== refs.length ||
        access.sources.some(m => !["utf16", "bytes"].includes(m.unit) || m.size > inputBytes)) return;
    const permitted = new Map(access.sources.map(item => [digest(item.source), item]));
    const contents = await deps.material(binding, tx, target, refs, inputBytes);
    if (!contents || contents.length !== refs.length || size(contents) > inputBytes) return;
    for (const [index, ref] of refs.entries()) {
      const { source, text, name } = contents[index];
      if (!same(source.source, ref) || !same(permitted.get(digest(ref)), source) || !named(text) || !named(name) ||
        textDigest(text) !== ref.digest || !Number.isSafeInteger(source.size) ||
        source.size < 1 || source.unit === "utf16" && text.length !== source.size ||
        source.unit === "bytes" && Buffer.byteLength(text) !== source.size) return;
    }
    return contents;
  }

  const reserve: WorkHost["reserve"] = async (tx, scope, input, work, submission, basis, limits, prior, existing) => {
    const member = await deps.member(binding, tx, input.target, { work, submission, limits, prior, existing });
    if (!matches(binding, member, input.target, now()) || !same(basis, lease.basis) ||
        !same(narrow(limits, member.limits), limits) || !await tx.conversation(member.conversation) ||
        !await resolve(tx, input.target, [input.briefRef, ...input.material]) ||
        existing && existing.conversation !== member.conversation || await custody.get(tx, submission)) return null;
    if (!await deps.charge(binding, tx, member, { work, submission, limits, prior, existing })) return null;
    const executor: ExecutorScope = { ...member.scope, executor: member.actor, submission,
      work: { ...work, session: member.scope.session, conversation: String(member.conversation), run: member.run, job: existing?.job ?? member.job } };
    await custody.put(tx, pinned(member), submission);
    return { executor, peer: member.peer, owed: member.owed, node: member.node, expires: member.expires };
  };

  const transfer: WorkHost["transfer"] = async (tx, scope, call, to, acceptance, limits) => {
    if (!reference(acceptance, scope.path.space) || !same(narrow(limits, call.limits), limits)) return null;
    const current = await deps.member(binding, tx, call.executor.executor);
    if (!matches(binding, current, call.executor.executor, now()) ||
        !same(await custody.get(tx, call.executor.submission), pinned(current)) ||
        !await resolve(tx, current.actor, [call.input.briefRef, ...call.input.material])) return null;
    const owner = await deps.acceptance(binding, tx, call, to, acceptance, limits);
    return owner && trusted(owner) && named(owner.session) && owner.principal === to &&
      same(domain(owner), domain(scope)) && reference(owner.grant, scope.path.space) ? owner : null;
  };

  const dependencies: WorkHost["dependencies"] = async (tx, node, remaining) => {
    const conversation = await deps.queue(binding, tx, node);
    const ids: SubmissionId[] = [];
    if (conversation !== undefined) {
      const inputs = (await tx.doc(LiveDoc, conversation)).run?.inputs;
      const inbox = (await tx.doc(InboxDoc, conversation)).items;
      if ((inputs?.length ?? 0) + inbox.length > Math.min(scan, remaining)) throw new Refusal("overloaded");
      if (inputs) ids.push(...inputs);
      for (const item of inbox) if (item.mode !== "write") ids.push(item.id);
    }
    const edges = await deps.pending(binding, tx, node, ids, remaining);
    if (edges.length > remaining || !edges.every(named)) throw new Refusal("overloaded");
    return edges;
  };

  // Resolve a Pi handle before entering its writer. Recheck the independently
  // resolved member and the original custody again *inside* the same commit.
  async function prepare() {
    if (!phase || !packet || phase.reporting || packet.type !== "dispatch" && packet.type !== "notice") return;
    if (packet.type === "notice" && packet.tool !== undefined && packet.notice.join) return;
    const actor = packet.type === "notice" ? packet.notice.recipient : packet.dispatch.executor.executor;
    const route = await seat.harness.commit(tx => deps.member(binding, tx, actor), seat.own);
    if (!matches(binding, route, actor, now())) return;
    return await seat.harness.conversation(route.conversation, seat.own);
  }
  type Handle = Awaited<ReturnType<typeof prepare>>;
  function transport(handle: Handle) {
    async function send(tx: Tx, member: Member, request: string, sender: string,
      data: Pick<SaidData, "text" | "attached" | "wake" | "urgent" | "answer">, messageRev?: string) {
      if (!phase || !handle || handle.id !== member.conversation || !named(data.text) || size(data) > inputBytes) return;
      const from = await deps.speaker(binding, tx, sender);
      if (!from) return;
      const { task, key } = phase;
      const listeners = [];
      if ((member.listeners?.length ?? 0) > scan) return;
      for (const id of member.listeners ?? []) {
        const tool = await tx.task(id);
        if (!tool || tool.kind !== "pi.tool" || tool.conversationId !== member.conversation) continue;
        const seq = heardSequence(tool);
        if (seq !== undefined) listeners.push({ task: id, seq });
      }
      check();
      const id = await admitWorkInput(tx, handle, { ...data, from, id: request, to: member.key, session: member.scope.session,
        turn: member.scope.turn ?? "", at: now() }, { taskId: task, key });
      if (id === undefined) return;
      await links.put(tx, { task, key, request, conversation: handle.id, id, messageRev }, request);
      admitted = { report: packet?.type === "dispatch" || !!messageRev, listeners };
      return id;
    }
    const admit: WorkHost["admit"] = async (tx, call, supervisor) => {
      const { executor, input, limits } = call;
      const { submission, work } = executor;
      if (packet?.type !== "dispatch" || !same(packet.dispatch.executor, executor)) return "unknown";
      if (lease.use.kind !== "work" || lease.use.target.id !== input.target || !sameScope(lease.scope, supervisor) ||
        !same(lease.basis, call.basis)) return "refused";
      const member = await deps.member(binding, tx, input.target, { submission, work, limits, prior: call.prior });
      if (!matches(binding, member, executor.executor, now()) || !same(narrow(limits, member.limits), limits) ||
          !same(await custody.get(tx, submission), pinned(member))) return "refused";
      if (member.status === "held") return "held";
      const content = await resolve(tx, member.actor, [input.briefRef, ...input.material]);
      if (!content) return "refused";
      const [brief, ...material] = content;
      const id = await send(tx, member, submission, call.supervisor, { text: brief.text,
        attached: material.map(({ name, text }) => ({ name, text })), wake: true, urgent: false });
      return id !== undefined ? "admitted" : "unknown";
    };
    const deliver: WorkHost["deliver"] = async (tx, notice) => {
      const { recipient, generation, message } = notice;
      if (packet?.type !== "notice" || packet.notice.id !== notice.id) return "undeliverable";
      if (lease.use.kind !== "work" || lease.use.target.id !== recipient ||
          !same(lease.scope.principal, packet.scope.principal) || lease.scope.generation !== packet.scope.generation)
        return "undeliverable";
      const member = await deps.member(binding, tx, recipient);
      if (!matches(binding, member, recipient, now()) || member.scope.generation !== generation) return "undeliverable";
      if (member.status === "held") return "held";
      const text = message ? (await resolve(tx, recipient, [message.bodyRef]))?.[0].text : await deps.notice(binding, tx, notice);
      if (!text) return "undeliverable";
      const busy = (await tx.doc(LiveDoc, member.conversation)).run !== undefined;
      const id = await send(tx, member, notice.id, message?.from ?? packet.scope.principal, {
        text, attached: [], urgent: notice.priority === "urgent" || notice.mode === "interrupt" && !message, wake: busy || notice.mode !== "interrupt" || !!message,
        answer: message?.kind === "answer"
      }, message?.rev);
      return id !== undefined ? "admitted" : "undeliverable";
    };
    return { admit, deliver };
  }

  async function absent(tx: Tx, executor: ExecutorScope) {
    const { submission } = executor;
    const pin = await custody.get(tx, submission);
    return !!pin && exact(executor, pin.scope) && String(pin.conversation) === executor.work.conversation &&
      !await links.get(tx, submission) && !await tx.submissionByRequest(pin.conversation, submission);
  }

  // abortSubmission and abortTask enter Pi's own writer. Never await either on
  // a transaction. The packet stays durable until this idempotent step returns.
  async function withdraw() {
    if (!packet || (packet.type !== "stop" && packet.type !== "expire")) return;
    const { executor } = packet.dispatch;
    if (lease.use.kind !== "work" || lease.use.target.id !== executor.executor) throw new Refusal("forbidden");
    const proof = await seat.harness.commit(async tx => {
      const state = await heads.get(tx, executor.work.assignment);
      const slot = state && locate(state, executor.work.piece);
      if (!state || state.source !== lease.store || !slot || !same(domain(lease.scope), domain(slot.owner)) ||
        !same(lease.origin, state.summary.origin)) throw new Refusal("attempt");
      const link = await links.get(tx, executor.submission);
      const legacy = slot.existing?.request === executor.submission ? slot.existing : undefined;
      if (!link && !legacy) return;
      const pin = await custody.get(tx, executor.submission);
      if (!pin || pin.peer !== packet.peer || !exact(executor, pin.scope) ||
          String(pin.conversation) !== executor.work.conversation) throw new Refusal("submission");
      const record = await tx.submissionByRequest(pin.conversation, executor.submission);
      if (!record || record.type !== "input" && record.type !== "continue") throw new Refusal("submission");
      if (link ? pin.conversation !== link.conversation || record.id !== link.id ||
          record.notify?.taskId !== link.task || record.notify.key !== link.key :
          legacy?.submission !== record.id || legacy.reporter !== record.notify?.taskId) throw new Refusal("submission");
      return { id: record.id, conversation: pin.conversation };
    }, seat.own);
    if (!proof) return;
    check();
    const stopped = await seat.harness.abortSubmission(proof.id, seat.own, proof.conversation);
    if (stopped !== "already_placed" || packet.peer) return;
    const run = (await seat.harness.snapshot(LiveDoc, proof.conversation, seat.own))?.run;
    if (run?.inputs.length === 1 && run.inputs[0] === proof.id) {
      check();
      await seat.harness.abortTask(run.taskId, seat.own);
    }
  }

  const stop: WorkHost["stop"] = async (tx, call, target) => {
    if (!packet || (packet.type !== "stop" && packet.type !== "expire") || !same(packet.dispatch, call) ||
      packet.peer !== (target === "submission")) throw new Refusal("submission");
    const link = await links.get(tx, call.executor.submission);
    if (link && (await tx.submission(link.id))?.status === "queued") throw new Refusal("busy");
  };

  const evidence = deps.evidence(binding, seat);
  async function placed(tx: Tx, slot: Slot, member: Member, entry: EntryId, request: string, verifyOnly = false) {
    const input = await inputOf(tx, slot);
    const body = await resolve(tx, member.actor, [input.briefRef, ...input.material]);
    const data = saidDataOf(await tx.entry(entry));
    if (!body || !data || data.id !== request || data.to !== member.key || data.text !== body[0].text ||
        !same(data.attached, body.slice(1).map(({ name, text }) => ({ name, text })))) return;
    const writer = evidence.parts(tx);
    const parts = [];
    for (const [index, item] of body.entries()) {
      const name = index === 0 ? "brief" : "material-" + index;
      if (!verifyOnly) await writer.part(member.conversation, entry, name, item.source, item.text);
      parts.push({ name, entry, material: item.source });
    }
    check();
    return parts;
  }
  async function finish(tx: Tx, service: Service) {
    if (!phase || !packet || (packet.type !== "dispatch" && packet.type !== "notice")) throw new Refusal("submission");
    const request = packet.type === "notice" ? packet.notice.id : packet.dispatch.executor.submission;
    const link = await links.get(tx, request);
    if (!link || link.task !== phase.task || link.key !== phase.key || link.request !== request) throw new Refusal("submission");
    const outcome = await workOutcome(tx, link);
    if (!outcome) throw new Refusal("unknown");
    if (packet.type === "notice") {
      const { message, event, recipient, generation } = packet.notice;
      if (!message || !link.messageRev) return;
      const current = await messages.get(tx, message.id);
      if (current?.rev !== link.messageRev || current.state !== "admitted") return;
      if (lease.scope.principal !== recipient || lease.scope.generation !== generation) throw new Refusal("generation");
      const command = { op: phase.key, assignment: phase.assignment, piece: event.work.piece, expectedRev: current.rev };
      await service.message(tx, lease.scope, command, message.id, outcome.state === "completed" ? "sent" : "undeliverable");
      return;
    }
    const { executor } = packet.dispatch;
    const { work } = executor;
    if (!exact(executor, lease.scope) || lease.actor !== executor.executor || !same(work, lease.origin) ||
      String(link.conversation) !== work.conversation) throw new Refusal("attempt");
    const state = await heads.get(tx, work.assignment);
    const slot = state && locate(state, work.piece);
    if (!slot || !same(slot.placement?.executor, executor) || state?.stopped ||
      ["completed", "failed", "cancelled"].includes(slot.view.state)) return;
    const complete = service.inTransaction(tx).executor.settle;
    const pin = await custody.get(tx, request);
    if (!pin || !exact(executor, pin.scope) || pin.conversation !== link.conversation ||
        ((pin.role || deps.reporter) && (!pin.role || !await deps.reporter?.(binding, tx, executor, pin.role)))) {
      await complete(executor, work.piece, work.attempt, { state: "interrupted", cause: "stale" });
      return;
    }
    if (outcome.state === "completed") {
      if (Buffer.byteLength(outcome.text) > documentBytes) {
        await complete(executor, work.piece, work.attempt, { state: "interrupted", cause: "overloaded" });
        return;
      }
      const result = { space: executor.path.space, kind: "result", id: request,
        rev: String(outcome.answer), digest: textDigest(outcome.text) };
      const settled = await complete(executor, work.piece, work.attempt, { state: "completed", result });
      if (settled.ok) await evidence.field(tx, executor, result, outcome.text);
    } else await complete(executor, work.piece, work.attempt, outcome);
  }
  return { reserve, transfer, dependencies, stop, absent, range: evidence.range, prepare, transport,
    withdraw, finish, placed, admitted: () => admitted };
}

export async function ownedInput(tx: Tx, conversation: ConversationId, request: string, id: SubmissionId) {
  const link = await links.get(tx, request);
  const pin = await custody.get(tx, request);
  return link?.id === id && link.conversation === conversation && pin?.conversation === conversation && !pin.peer;
}

/** Existing run take-up uses its placed input, never a supplied actor name. */
export async function rejoin(tx: Tx, binding: Binding, service: Service, deps: QueueFacts,
  placed: ReturnType<typeof queueAdapter>["placed"], conversation: ConversationId, id: SubmissionId, verifyOnly = false) {
  const input = await tx.submission(id);
  if (input?.type !== "input" || !input.requestId || input.conversationId !== conversation ||
    input.status !== "placed" || !input.notify || input.notify.key !== binding.lease.checkpoint ||
    binding.lease.use.kind !== "work" || binding.lease.use.action !== "admit" ||
    binding.lease.use.target.id !== binding.lease.actor) return;
  const link = await links.get(tx, input.requestId);
  const pin = await custody.get(tx, input.requestId);
  if (!link || link.conversation !== conversation || link.id !== id || link.key !== input.notify.key ||
      link.task !== input.notify.taskId || !pin || pin.conversation !== conversation ||
      !sameScope(binding.lease.scope, pin.scope) || pin.actor !== binding.lease.actor) return;
  const member = await deps.member(binding, tx, pin.actor);
  if (!matches(binding, member, pin.actor, service.runtime.host.now()) || member.status !== "ready" ||
      !same(pin, pinned(member))) return;
  const reporter = await tx.task(link.task);
  if (reporter?.kind !== "rph.work" || reporter.state.status === "terminal" ||
      !reporter.input || typeof reporter.input !== "object" || !("key" in reporter.input) || reporter.input.key !== link.key) return;
  const { origin } = binding.lease;
  if ("root" in origin || !origin.piece) return;
  const state = await heads.get(tx, origin.assignment);
  const slot = state && locate(state, origin.piece);
  const executor = slot?.placement?.executor;
  const inputs = (await tx.doc(LiveDoc, conversation)).run?.inputs;
  if (!state || !slot || !executor || executor.submission !== input.requestId || !same(executor.work, origin) ||
      !same(narrow(slot.limits, member.limits), slot.limits) || !same(slot.basis, binding.lease.basis) ||
      state.source !== binding.lease.store || !inputs || inputs.length > binding.lease.limits.scan || !inputs.includes(id) ||
      !["running", "waiting"].includes(slot.view.state) || !await service.runtime.valid(state, slot) || !binding.current()) return;
  const parts = await placed(tx, slot, member, input.entry, link.request, verifyOnly);
  if (!parts) return;
  return { executor, parts, owner: slot.owner, grant: slot.grant, limits: slot.limits, basis: slot.basis, custody: pin.custody, request: link.request,
    notify: input.notify, id };
}
