// §5.delegation. The opener captures only a store identity. Every request and
// every scheduled phase enters a fresh host operation, including on restart.
import type { ConversationId, SubmissionId, TaskId, Tx } from "@earendil-works/pi-durable";
import type { AuthorityUse, Environment, Receipt, Ref, TrustedRunScope, TrustedScope, WorkAction, WorkApi,
  WorkEdge, WorkPort } from "../contract";
import type { ExecutorScope } from "../contract/executor";
import type { WorkBinding, WorkCall } from "../tools/work/binding";
import { Seat, type SeatOptions } from "../durable/seat";
import type { Seats, SeatSettings } from "../durable/seats";
import { ownedInput, queueAdapter, rejoin, type QueueFacts, type Service } from "../work/pi";
import { clocks, digest, domain, identity, memos, same, trusted, type Caller, type WorkHost } from "../work/records";
import { joined, workTask, type Phase } from "../work/runtime";
import { WorkTeams } from "../work/team";
import { createWork } from "../work/service";
import { Refusal } from "../work/waits";
import { named, sameScope, withAuthority, type Binding } from "./authority";

interface Writer {
  user: string;
  chat: string | undefined;
  root: string;
  store: string;
  retryMs: number;
}

type Edge = { scope: TrustedScope } & (
  | { kind: "authorize"; action: WorkAction; edge: WorkEdge }
  | { kind: "recipient"; recipient: string }
  | { kind: "material"; recipient: string; refs: readonly Ref[] }
  | { kind: "basis"; basis: Parameters<WorkPort["checkBasis"]>[1] }
);

export interface StockWorkDeps extends QueueFacts {
  mounted?: {
    current(): boolean;
    attach(binding: Binding, seat: Seat, phase?: Phase): Promise<void>;
    opened(seat: Seat, writer: Writer): void;
  };
  seats(): Seats;
  settings(user: string): Promise<SeatSettings>;
  // A host-owned lookup by the physical writer. No reconstruction of an
  // absent chat or principal from the work request.
  writer(options: SeatOptions): Promise<Writer | undefined>;
  // Expected action and target from the host request, independent of the arguments.
  request(): AuthorityUse | undefined;
  // A scheduling hint for the existing run owner. Rejoin under fresh authority
  // before taking the input. Standing peers retain their existing watcher.
  ready(seat: Seat, conversation: ConversationId, input: SubmissionId): Promise<void>;
  // Re-enter the original producer context under the host's checkpoint pin.
  producer(seat: Seat, writer: Writer, phase: Phase,
    run: (scope: TrustedRunScope, use: AuthorityUse) => Promise<void>): Promise<void>;
  // The exact operation may require a separate grant (e.g. an executor
  // validating its supervisor's current admission edge).
  edge<T>(binding: Binding, edge: Edge, run: () => Promise<T>): Promise<T>;
  // Verify the admitted invocation, target, arguments, role and any mandate
  // incl. payload rights. No transaction or side effects for a read.
  invocation(binding: Binding, seat: Seat, scope: TrustedScope, action: WorkAction, input: unknown, tx?: Tx):
    Promise<{ node: string; task?: TaskId; control?: boolean; executor?: ExecutorScope } | undefined>;
}

interface WorkOperation {
  binding: Binding;
  service: Omit<Service, "runtime" | "install">;
  seat: Seat;
  bind(call: WorkCall, policy: Omit<WorkBinding, "service">): WorkBinding | undefined;
  rejoin(tx: Tx, conversation: ConversationId, id: SubmissionId, verifyOnly?: boolean): ReturnType<typeof rejoin>;
}

function toolBinding(binding: Binding, seat: Seat, service: Service, call: WorkCall,
  policy: Omit<WorkBinding, "service">): WorkBinding | undefined {
  const { lease } = binding;
  const { admission } = call;
  const valid = () => {
    const current = seat.current()?.api;
    return binding.current() && !seat.closing && !call.signal.aborted &&
      sameScope(lease.scope, admission.scope) && same(lease.basis, admission.basis) &&
      same(lease.origin, admission.work) && admission.invocation === lease.checkpoint &&
      same(lease.agent, call.agent) && lease.actor === call.agent.id && lease.run === call.run &&
      (call.task === undefined ? !current && !call.parent :
        !!current && current.taskId === call.task && current.callId === call.callId && same(current.parent, call.parent));
  };
  if (!valid()) return;
  const { list, read, details, events, check, result } = service.work;
  return {
    ...policy,
    service: {
      work: { list, read, details, events, check, result }, continuation: service.continuation,
      pieceDetail: service.pieceDetail, messageDetail: service.messageDetail,
      inTransaction: tx => ({ writes: service.inTransaction(tx).writes })
    },
    async authorize(phase, tx) {
      if (!valid()) return;
      const access = await policy.authorize(phase, tx);
      if (valid()) return access;
    }
  };
}

function requireWork(test: unknown): asserts test {
  if (!test) throw new Refusal("forbidden");
}

export function base(scope: TrustedScope): TrustedScope {
  if (!("executor" in scope)) return scope;
  const { executor, submission, work, ...rest } = scope as ExecutorScope;
  return rest;
}

export function phaseAction(phase: Phase): WorkAction | "record" {
  const { packet, reporting } = phase;
  switch (packet?.type) {
    case "dispatch": return reporting ? "settle" : "admit";
    case "notice": return "deliver";
    case "stop": case "expire": return "cancel";
    case "record": return "record";
    default: return "effect";
  }
}

export function createStockWork(env: Environment, deps: StockWorkDeps) {
  if (!env.work && !env.authority) return;
  requireWork(env.authority && env.work && env.durable && !env.durable.readOnly && env.owner && env.approvals &&
    env.contracts && env.evidence && env.trace.record && env.trace.stream && deps);
  const port = env.work;
  const evidence = env.evidence;
  const owner = {};
  const current = () => env.work === port && env.evidence === evidence && (deps.mounted?.current() ?? true);

  async function build(binding: Binding, seat: Seat, phase?: Phase) {
    const { lease } = binding;
    const { use, limits, scope, store } = lease;
    const check = () => requireWork(current() && binding.current() && seat.workWriter(owner, store, scope.user, lease.root) && seat.chat === scope.chat);
    check();
    if (deps.mounted) {
      await deps.mounted.attach(binding, seat, phase);
      check();
    }
    const now = () => deps.seats().clock?.now() ?? deps.seats().now();

    const caller: WorkHost["caller"] = async (s, action, input, tx) => {
      check();
      if (!trusted(s) || !same(domain(s), domain(scope)) || use.kind !== "work") return null;
      // A read can page a detail, and a detach must verify the original park.
      // Never expand the set of permitted writes in this operation.
      const adoption = tx && use.action === "admit" && action === "start" && input && typeof input === "object" &&
        "existing" in input && input.existing;
      if (use.action !== action && !adoption && !(!tx && action === "read" && use.action === "join") &&
        !(!tx && action === "details" && ["list", "read", "join", "detach"].includes(use.action)) &&
        !(tx && use.action === "detach" && action === "join" && input && typeof input === "object" && "key" in input)) return null;
      const child = tx && (action === "effect" || action === "cancel") && input && typeof input === "object" && "parent" in input;
      if (!child && !sameScope(base(s), scope)) return null;
      if (tx) {
        const clock = await clocks.get(tx);
        if (clock && clock.store !== store) return null;
      }
      if (action === "start" && input && typeof input === "object" && "command" in input) {
        const command = input.command as { origin?: unknown; basis?: unknown };
        if (!same(lease.origin, command.origin) || !same(lease.basis, command.basis)) return null;
      }
      const proof = await deps.invocation(binding, seat, s, action, input, tx);
      if (!proof || !named(proof.node)) return null;
      if ("executor" in s && (!proof.executor || !same(proof.executor, s) ||
        proof.executor.executor !== lease.actor || !same(lease.origin, proof.executor.work))) return null;
      if (proof.task !== undefined && tx && input && typeof input === "object" && "command" in input) {
        const task = await tx.task(proof.task);
        if (!task || task.kind !== "pi.tool" || task.state.status === "terminal" || task.state.status === "completing") return null;
      }
      check();
      return { node: proof.node, tool: proof.task, control: proof.control === true, checkpoint: lease.checkpoint,
        session: scope.session, work: "root" in lease.origin ? undefined : lease.origin } satisfies Caller;
    };

    const access = async <T>(edge: Edge, read: () => Promise<T>) => {
      check();
      requireWork(trusted(edge.scope) && same(domain(scope), domain(edge.scope)));
      const value = await deps.edge(binding, edge, read);
      check();
      return value;
    };
    const adapter = queueAdapter(binding, seat, deps, now, check, (s, refs, recipient) =>
      access({ kind: "material", scope: s, recipient, refs }, () => evidence.resolve(s, refs, recipient)), phase);
    const handle = await adapter.prepare();
    check();
    const { admit, deliver } = adapter.transport(handle);
    const host: WorkHost = {
      writer: { store, check, absent: adapter.absent, reporting: !!phase?.reporting }, cursorKey: lease.cursorKey, now,
      limits: { ...limits, activeBytes: limits.documentBytes, rawBytes: limits.documentBytes, rawReads: limits.nodes },
      async hold(s) {
        check();
        requireWork(sameScope(base(s), scope) && !phase);
        const held = await binding.hold(deps.seats(), await deps.settings(scope.user));
        requireWork(held.seat === seat);
        return held;
      },
      caller, preflight: async (s, action, input) => !!await caller(s, action, input),
      reserve: adapter.reserve, transfer: adapter.transfer, dependencies: adapter.dependencies,
      stop: adapter.stop, range: adapter.range, deliver,
      admit: (tx, call, supervisor) => admit(tx, call, base(supervisor)),
      port: {
        authorize: (s, edge, action, ceilings) => access({ kind: "authorize", scope: s, edge, action },
          () => port.authorize(base(s), edge, action, ceilings)),
        resolveRecipient: (s, recipient) => access({ kind: "recipient", scope: s, recipient },
          () => port.resolveRecipient(base(s), recipient)),
        checkBasis: (s, basis) => access({ kind: "basis", scope: s, basis }, () => port.checkBasis(base(s), basis)),
        async record(s, event) {
          check();
          requireWork(use.kind === "evidence" && use.action === "record" && use.target.id === event.id && use.target.rev === event.rev &&
            use.target.digest === digest(event) && sameScope(base(s), scope) &&
            same(lease.origin, event.work) && event.sourceStore === store && event.generation === s.generation &&
            same(event.scope, s.path) && event.audience.includes(s.principal));
          return port.record(scope, event);
        }
      }
    };
    const service = createWork(host);
    return { service, check, adapter };
  }

  async function ready(seat: Seat, conversation: ConversationId, input: SubmissionId) {
    if (seat.closing || seat.isTaken(conversation)) return;
    const owned = await seat.harness.commit(async tx => {
      const sub = await tx.submission(input);
      if (sub?.type !== "input" || sub.status !== "placed" || sub.conversationId !== conversation ||
          !sub.notify || !sub.requestId) return false;
      const task = await tx.task(sub.notify.taskId);
      if (task?.kind !== "rph.work" || task.state.status === "terminal" || !task.input ||
          typeof task.input !== "object" || !("key" in task.input) || task.input.key !== sub.notify.key) return false;
      return ownedInput(tx, conversation, sub.requestId, input);
    }, seat.own);
    if (owned && !seat.closing && !seat.isTaken(conversation)) await deps.ready(seat, conversation, input);
  }

  async function open(options: SeatOptions) {
    const { work: _, ...ordinary } = options;
    if ("readOnly" in options && options.readOnly || "ownCopy" in options && options.ownCopy) return Seat.open(ordinary);
    requireWork(current());
    const writer = await deps.writer(ordinary);
    requireWork(current() && writer && Object.hasOwn(writer, "chat") && writer.chat === options.chat &&
      named(writer.store) && named(writer.root) && named(writer.user) &&
      (!options.user || writer.user === options.user) && (options.chat !== undefined || options.owner?.session === writer.root) &&
      Number.isSafeInteger(writer.retryMs) && writer.retryMs > 0);
    const work: NonNullable<SeatOptions["work"]> = { user: writer.user, root: writer.root, store: writer.store, owner, task: seat => {
      if (deps.mounted) {
        deps.mounted.opened(seat, writer);
        work.teams = new WorkTeams(seat, (conversation, input) => ready(seat, conversation, input));
      }
      seat.onUnclaimed((conversation, input) => {
        void ready(seat, conversation, input).catch(() => {
          if (!seat.closing) env.log.warn("work_unclaimed");
        });
      });
      return workTask(writer.retryMs, async (phase, execute) => {
        let entered = false;
        await deps.producer(seat, writer, structuredClone(phase), async (scope, use) => {
          requireWork(!entered);
          entered = true;
          const action = phaseAction(phase);
          requireWork(action === "record" ? use.kind === "evidence" && use.action === "record"
            : use.kind === "work" && use.action === action);
          await withAuthority(env, scope, use, async binding => {
            requireWork(binding.lease.store === writer.store && scope.user === writer.user && scope.chat === writer.chat &&
              (scope.chat !== undefined || binding.lease.root === writer.root) && binding.lease.checkpoint === phase.key);
            const { service, adapter, check } = await build(binding, seat, phase);
            await adapter.withdraw();
            check();
            await execute({ engine: service.runtime, admitted: adapter.admitted, finish: tx => adapter.finish(tx, service) });
          });
        });
        requireWork(entered);
      });
    } };
    return Seat.open({ ...ordinary, work });
  }

  async function withService<T>(scope: TrustedScope, action: WorkAction, run: (operation: WorkOperation) => Promise<T>) {
    requireWork(current());
    const use = deps.request();
    requireWork(trusted(scope) && use?.kind === "work" && use.action === action);
    return withAuthority(env, base(scope), use, async binding => {
      const held = await binding.hold(deps.seats(), await deps.settings(scope.user));
      const { seat } = held;
      const { service, check, adapter } = await build(binding, seat);
      const { runtime: _, install: _install, ...privateService } = service;
      const value = await run({ binding, service: privateService, seat,
        bind: (call, policy) => toolBinding(binding, seat, service, call, policy),
        rejoin: (tx, conversation, id, verifyOnly) => {
          check();
          requireWork(action === "admit");
          return rejoin(tx, binding, service, deps, adapter.placed, conversation, id, verifyOnly);
        }
      });
      check();
      return value;
    });
  }

  // Only confirm the original committed checkpoint. Recovery cannot obtain
  // a work service, open a command, see a result or launch its submission.
  async function recover(scope: TrustedRunScope, op: string, index: number) {
    return withAuthority(env, scope, { kind: "recover", op, index }, async binding => {
      const { lease } = binding;
      const { seat } = await binding.hold(deps.seats(), await deps.settings(scope.user));
      requireWork(current() && seat.workWriter(owner, lease.store, scope.user, lease.root));
      const read = { seat, reads: lease.limits.nodes, bytes: lease.limits.documentBytes, verify: [] };
      if ((await clocks.read(read))?.store !== lease.store) return;
      const memo = await memos.read(read, domain(scope), scope.principal, op);
      if (!memo || memo.proof !== digest([identity(scope), scope.session, lease.checkpoint]) || !binding.current()) return;
      const { receipt } = memo.reply as { receipt: Receipt };
      if (receipt.op !== op || receipt.index !== index) return;
      return { op, index, state: receipt.state, attempt: receipt.attempt, seq: receipt.seq };
    });
  }

  const work: WorkApi = {
    start: (s, ...args) => withService(s, "start", b => b.service.work.start(s, ...args)),
    read: (s, ...args) => withService(s, "read", b => b.service.work.read(s, ...args)),
    list: (s, ...args) => withService(s, "list", b => b.service.work.list(s, ...args)),
    details: (s, ...args) => withService(s, "details", b => b.service.work.details(s, ...args)),
    events: (s, ...args) => withService(s, "events", b => b.service.work.events(s, ...args)),
    check: (s, ...args) => withService(s, "check", b => b.service.work.check(s, ...args)),
    result: (s, ...args) => withService(s, "result", b => b.service.work.result(s, ...args)),
    subscribe: (s, ...args) => withService(s, "subscribe", b => b.service.work.subscribe(s, ...args)),
    unsubscribe: (s, ...args) => withService(s, "unsubscribe", b => b.service.work.unsubscribe(s, ...args)),
    join: (s, ...args) => withService(s, "join", b => b.service.work.join(s, ...args)),
    detach: (s, ...args) => withService(s, "detach", b => b.service.work.detach(s, ...args)),
    transfer: (s, ...args) => withService(s, "transfer", b => b.service.work.transfer(s, ...args)),
    steer: (s, ...args) => withService(s, "steer", b => b.service.work.steer(s, ...args)),
    answer: (s, ...args) => withService(s, "answer", b => b.service.work.answer(s, ...args)),
    cancel: (s, ...args) => withService(s, "cancel", b => b.service.work.cancel(s, ...args)),
    resume: (s, ...args) => withService(s, "resume", b => b.service.work.resume(s, ...args)),
    retry: (s, ...args) => withService(s, "retry", b => b.service.work.retry(s, ...args))
  };
  return { work, open, ready, withService, recover, joined, refusal: (error: unknown) => error instanceof Refusal ? error.cause : undefined };
}
