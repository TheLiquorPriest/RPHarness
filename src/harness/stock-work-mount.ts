// §5.delegation. Mount once on the authenticated Pi writer. An authority
// lookup is always local to a live lease, never selected by a submitted id.
import { LiveDoc, type ConversationId, type GenerationResult, type SubmissionId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { AssignmentLocator, AssignmentMember, Environment, TrustedRunScope } from "../contract";
import type { ExecutorScope } from "../contract/executor";
import { JOBS } from "../durable/jobs";
import { KEYS, type Seat } from "../durable/seat";
import { heardSequence } from "../durable/said";
import { createEvidence } from "../evidence/service";
import { loadGuidance } from "../files";
import { connectFolderAssignments } from "../hosts/folder/authority-work";
import type { Successor } from "../work/team";
import { attempts, clocks, digest, domain, heads, locate, narrow, owners, packets, same, trusted } from "../work/records";
import { Refusal } from "../work/waits";
import { named, reference, sameScope, type Binding } from "./authority";
import { base, createStockWork, phaseAction, type StockWorkDeps } from "./stock-work";

type Writer = Parameters<StockWorkDeps["producer"]>[1];
type Mount = Pick<StockWorkDeps, "seats" | "settings">;
type Stock = NonNullable<ReturnType<typeof createStockWork>>;

function check(test: unknown): asserts test {
  if (!test) throw new Refusal("forbidden");
}

function role(item: AssignmentMember, saved?: { [key: string]: unknown }) {
  return digest([item.agent, item.run, item.parent, item.supervisor, item.custody, item.expires, item.key, item.node,
    saved?.operation, saved?.parent, saved?.level, saved?.session, saved?.cacheSession, saved?.fork, ...(saved?.child ? [saved.child] : [])]);
}

export function mountStockWork(env: Environment, services: Mount) {
  const work = env.work;
  const port = work?.assignments;
  if (port === undefined) return;
  check(port && (port.child === undefined || typeof port.child === "function") &&
    (port.saved === undefined || typeof port.saved === "function" && !!port.child));
  check(port && [port.writer, port.producer, port.edge, port.invocation, port.request, port.member, port.material]
    .every(method => typeof method === "function"));
  const authority = env.authority;
  const writers = new WeakMap<Seat, Writer>();
  const bound = new WeakMap<Binding, Seat>();
  const notices = new WeakMap<Binding, string>();
  const closed = new AbortController();
  const current = () => !closed.signal.aborted && env.work === work && env.authority === authority && work?.assignments === port;
  let stock: Stock;
  const seatOf = (binding: Binding) => {
    const seat = bound.get(binding);
    check(current() && binding.current() && seat && !seat.closing && seat.workTeams &&
      writers.get(seat)?.store === binding.lease.store);
    return seat;
  };
  const local = <T>(context: Parameters<NonNullable<typeof enter>>[0], call: () => Promise<T>) => {
    check(current());
    return enter ? enter(context, call) : call();
  };

  async function route(binding: Binding, id: string, by?: "node") {
    seatOf(binding);
    const item = await local({ binding }, () => port!.member(id, by));
    seatOf(binding);
    if (!item) return;
    const { scope, supervisor, agent, conversation, node, key, parent } = item;
    check(typeof item.peer === "boolean" && typeof item.owed === "boolean" &&
      trusted(scope) && trusted(supervisor) && same(domain(scope), domain(binding.lease.scope)) &&
      same(domain(scope), domain(supervisor)) && named(scope.session) && named(supervisor.session) &&
      named(node) && named(key) && Number.isSafeInteger(conversation) && conversation > 0 &&
      Number.isSafeInteger(parent) && parent > 0 && reference(item.custody, scope.path.space) &&
      Number.isSafeInteger(item.expires) && item.expires > env.clock.now() &&
      (by ? node === id : (agent?.id === id || scope.principal === id)));
    return structuredClone(item);
  }

  async function listeners(binding: Binding, tx: Tx, conversation: ConversationId) {
    const ids: TaskId[] = [];
    let left = binding.lease.limits.scan;
    for (const status of ["sleeping", "running"] as const) {
      const page = await tx.scanTasks({ conversationId: conversation, status, kind: "pi.tool" }, left + 1);
      left -= page.items.length;
      if (left < 0 || page.next) throw new Refusal("overloaded");
      for (const task of page.items) if (heardSequence(task) !== undefined) ids.push(task.id);
    }
    return ids;
  }

  async function verify(binding: Binding, tx: Tx, item: AssignmentMember) {
    const conversation = item.conversation as ConversationId;
    const seat = seatOf(binding);
    if (!await tx.conversation(conversation) || !await tx.conversation(item.parent as ConversationId)) return;
    if (item.peer || item.parent === conversation) {
      const keyed = (await tx.doc(KEYS, item.key, 0)).id;
      if (keyed === conversation) return "ready" as const;
      // A job key names the anchor. The job task owns the conversation
      // where its first agent and that agent's kept children actually live.
      if (item.peer || item.agent || !item.run || !keyed || item.key !== "job:" + item.run) return;
      const job = await tx.doc(JOBS, item.run, { task: 0, conversation: 0 });
      if (job.conversation !== conversation || !job.task) return;
      const task = await tx.task(job.task as TaskId);
      if (task?.kind === "rph.job" && task.conversationId === keyed && same(task.input, { job: item.run }) &&
        !task.abortRequested && !["terminal", "completing"].includes(task.state.status)) return "ready" as const;
      return;
    }
    // Kept helpers created by a tool need not have a named session key.
    // Their parent's saved member is the independent route in that case.
    const owner = await seat.workTeams!.resolve(tx, item);
    seatOf(binding);
    return owner?.status;
  }

  const deps: StockWorkDeps = {
    ...services,
    mounted: {
      current,
      opened: (seat, writer) => writers.set(seat, writer),
      async attach(binding, seat, phase) {
        bound.set(binding, seat);
        const packet = phase?.packet;
        if (phase?.reporting || packet?.type !== "notice" || packet.notice.message || packet.tool !== undefined) return;
        const words = await loadGuidance(env.files, binding.lease.scope).part("work-answers");
        seatOf(binding);
        if (words?.format !== "lines") return;
        const { event, join } = packet.notice;
        const text = words.line(join ? join.state === "ready" ? "ready" : "interrupted" : "page", {
          tool: join ? "work_wait" : "work_watch", data: JSON.stringify({ kind: event.kind, assignment: event.work.assignment,
            piece: event.work.piece, rev: event.rev, state: join?.state, interrupt: join?.interrupt }) });
        if (text) notices.set(binding, text);
      }
    },
    async writer(options) {
      const { owner, user, chat } = options;
      check(owner && named(user) && owner.chat === chat && named(owner.session) && "file" in options &&
        named(options.file) && !options.readOnly && !options.ownCopy);
      const pin = await local({ options }, () => port.writer({ user, chat, session: owner.session }, options.file));
      check(current() && pin);
      return { user, chat, root: owner.session, store: pin.store, retryMs: pin.retryMs };
    },
    request: () => current() ? port.request() : undefined,
    async producer(seat, writer, phase, run) {
      const { packet, task, assignment, key, reporting } = phase;
      const locator: AssignmentLocator = { store: writer.store, task, assignment, checkpoint: key, reporting,
        action: phaseAction(phase), event: packet?.type === "record" ? packet.event : undefined,
        submission: packet && "dispatch" in packet ? packet.dispatch.executor.submission : undefined };
      await seat.harness.commit(async tx => {
        const row = await tx.task(task);
        check(row?.kind === "rph.work" && row.version === 1 && row.state.status === "running" && !row.abortRequested &&
          row.conversationId === await owners.get(tx, writer.store) && same(row.input, { assignment, key, alarm: !packet }) &&
          !!(row.state.checkpoint as { reporting?: boolean }).reporting === reporting &&
          (await clocks.get(tx))?.store === writer.store && (!packet || same(packet, await packets.get(tx, key))));
      }, seat.own);
      await local({ seat, writer, phase }, () => port.producer(structuredClone(locator), run));
    },
    async edge(binding, edge, run) {
      const { use } = binding.lease;
      check(use.kind === "work");
      const action = edge.kind === "authorize" ? edge.action : use.action;
      return local({ binding, edge }, () => port.edge(structuredClone(base(edge.scope)), action, async () => {
        seatOf(binding);
        const value = await run();
        seatOf(binding);
        return value;
      }));
    },
    async invocation(binding, seat, scope, action, input, tx) {
      check(seatOf(binding) === seat);
      const proof = await local({ binding, seat, tx, scope }, () => port.invocation(structuredClone(base(scope)), action,
        structuredClone(input), !!tx));
      if (!proof) return;
      let executor: ExecutorScope | undefined;
      if ("executor" in scope) {
        if (!tx) return;
        executor = await attempts.get(tx, (scope as ExecutorScope).submission);
        if (!executor || !same(executor, scope)) return;
      }
      seatOf(binding);
      return { node: proof.node, control: proof.control, task: proof.task as TaskId | undefined, executor };
    },
    async member(binding, tx, actor, request) {
      const item = await route(binding, actor);
      if (!item || request?.prior || request?.existing || request && item.agent?.id !== actor) return;
      let status = await verify(binding, tx, item);
      if (!status) return;
      const conversation = item.conversation as ConversationId;
      // A new assignment cannot join a different active generation as a
      // steer. Only an authorized delivery may add to that request.
      if (request && (await tx.doc(LiveDoc, conversation)).run) status = "held";
      const observed = await listeners(binding, tx, conversation);
      seatOf(binding);
      const saved = item.agent && !item.peer && item.parent !== conversation
        ? await seatOf(binding).workMember(tx, item.parent as ConversationId, actor) : undefined;
      return { ...item, actor, role: role(item, saved), job: item.agent?.job, conversation, status, listeners: observed };
    },
    async reporter(binding, tx, executor, expected) {
      const item = await route(binding, executor.executor);
      if (!item || !sameScope(item.scope, base(executor)) || !same(item.agent, binding.lease.agent) ||
          item.run !== binding.lease.run || item.run !== executor.work.run || item.agent?.job !== executor.work.job ||
          item.peer || String(item.conversation) !== executor.work.conversation) return false;
      const saved = await seatOf(binding).workMember(tx, item.parent as ConversationId, executor.executor);
      return !!saved && same(saved.ref, item.agent) && saved.conversation === item.conversation &&
        saved.kept === true && saved.over === false && expected === role(item, saved) && binding.current();
    },
    async charge(binding, tx, member, request) {
      const item = await route(binding, member.actor);
      if (!item || !sameScope(item.supervisor, binding.lease.scope) || !sameScope(item.scope, member.scope) ||
        !same(item.custody, member.custody) || item.conversation !== member.conversation ||
        !same(narrow(request.limits, item.limits), request.limits) || request.prior || request.existing ||
        await attempts.get(tx, request.submission)) return false;
      // Existing members already count against the Team. Its shared Budget
      // charges the actual call. The Pi reservation pins the remaining limits.
      const owner = await seatOf(binding).workTeams!.resolve(tx, item, request.limits);
      return !!owner && owner.active() && role(item, owner.data) === member.role && binding.current();
    },
    async acceptance(binding, tx, call, to, ref, limits) {
      const { scope, use } = binding.lease;
      if (use.kind !== "work" || use.action !== "transfer" || to === scope.principal ||
          to === call.executor.executor || call.supervisor !== scope.principal) return;
      const seat = seatOf(binding);
      const current = await route(binding, call.executor.executor);
      if (!current || current.peer || !current.agent || current.conversation.toString() !== call.executor.work.conversation ||
          !sameScope(current.supervisor, scope) || !sameScope(current.scope, base(call.executor)) ||
          !await seat.workTeams!.resolve(tx, current, limits) ||
          seat.isTaken(current.conversation as ConversationId) && !same(limits, call.limits)) return;
      const owner = await route(binding, to);
      if (!owner || owner.agent || owner.peer || owner.scope.principal !== to ||
          !sameScope(owner.supervisor, scope) || !same(owner.custody, ref) ||
          !same(limits, owner.limits) || !same(narrow(limits, call.limits), limits) ||
          owner.parent !== owner.conversation || await verify(binding, tx, owner) !== "ready") return;
      const active = await heads.get(tx, call.executor.work.assignment);
      const slot = active && locate(active, call.executor.work.piece);
      if (!slot || active?.stopped || !sameScope(slot.owner, scope) || !same(slot.grant, call.grant) ||
          !same(slot.placement?.executor, call.executor) || !same(slot.basis, call.basis) ||
          slot.view.rev !== ref.rev || owner.expires < (slot.placement?.expires ?? Infinity) ||
          !same(owner, await route(binding, to))) return;
      return owner.scope;
    },
    async material(binding, tx, recipient, refs, bytes) {
      const value = await local({ binding, tx }, () => port.material(recipient, structuredClone(refs), bytes));
      seatOf(binding);
      return value;
    },
    async speaker(binding, tx, sender) {
      const item = await route(binding, sender);
      if (!item || !await verify(binding, tx, item) || !sameScope(item.scope, binding.lease.scope)) return;
      if (item.agent && same(item.agent, binding.lease.agent) && item.run === binding.lease.run)
        return item.agent.key ? { agent: item.agent, key: item.key } : { helper: item.agent };
      if (!item.agent && !item.peer && item.parent === item.conversation &&
        sender === item.scope.principal && !binding.lease.agent) return { owner: true };
    },
    async queue(binding, tx, node) {
      const item = await route(binding, node, "node");
      if (item && await verify(binding, tx, item)) return item.conversation as ConversationId;
    },
    async pending(binding, tx, node, ids, remaining) {
      const links = new Set<string>();
      for (const id of ids) {
        const sub = await tx.submission(id);
        if (!sub || sub.type === "write" || !sub.requestId) continue;
        const attempt = await attempts.get(tx, sub.requestId);
        if (!attempt) continue;
        const state = await heads.get(tx, attempt.work.assignment);
        const slot = state && locate(state, attempt.work.piece);
        check(slot?.placement && same(attempt, slot.placement.executor) && state?.source === binding.lease.store);
        if (slot.placement.node !== node) links.add(slot.placement.node);
        if (links.size > remaining) throw new Refusal("overloaded");
      }
      seatOf(binding);
      return [...links];
    },
    async notice(binding) {
      seatOf(binding);
      return notices.get(binding);
    },
    evidence(binding, seat) {
      const { lease } = binding;
      const valid = () => current() && binding.current() && !seat.closing;
      function evidence(scope: TrustedRunScope) {
        return createEvidence({
          port: env.evidence!, hold: async () => binding.hold(services.seats(), await services.settings(scope.user)),
          store: () => lease.store, limits: () => lease.limits, cursorKey: lease.cursorKey, now: () => env.clock.now(),
          allows: (s, access) => valid() && sameScope(s, scope) && (access.action === "record" ||
            access.action === "range" && access.field === "result" && lease.use.kind === "work" && lease.use.action === "result"),
          current: (s, basis) => valid() && sameScope(s, scope) && same(basis.scope, lease.basis.scope) &&
            basis.sources.every(ref => lease.basis.sources.some(source => same(source, ref))),
          confirms: () => false, lineage: () => [],
        });
      }
      return {
        parts: tx => evidence(lease.scope).transaction(lease.scope, tx),
        async field(tx, executor, ref, text) {
          const item = await route(binding, executor.executor);
          check(item && sameScope(item.scope, lease.scope) && same(lease.origin, executor.work) &&
            lease.use.kind === "work" && lease.use.action === "settle" && ref.id === executor.submission);
          const state = await heads.get(tx, executor.work.assignment);
          const slot = state && locate(state, executor.work.piece);
          check(state && slot && sameScope(state.scope, item.supervisor) && same(slot.placement?.executor, executor));
          const owner = slot.owner;
          check("session" in owner && named(owner.session));
          await evidence(owner as TrustedRunScope).transaction(owner, tx).field(ref, "result", text);
          seatOf(binding);
        },
        range: (s, ref, req) => evidence(lease.scope).api.range(s, ref, "result", req),
      };
    },
    ready: takeUp,
  };

  const enter = connectFolderAssignments(port, { ...deps, async availability(binding, tx, key, conversation) {
    const item = await route(binding, key);
    if (!item || item.conversation !== conversation) return;
    const status = await verify(binding, tx, item);
    if (status) return { status, listeners: await listeners(binding, tx, conversation) };
  } }, () => stock);
  stock = createStockWork(env, deps)!;

  async function takeUp(seat: Seat, conversation: ConversationId, input: SubmissionId) {
    const writer = writers.get(seat);
    if (!writer || !current() || seat.closing || seat.isTaken(conversation)) return;
    const locator = await seat.harness.commit(async tx => {
      const sub = await tx.submission(input);
      const live = (await tx.doc(LiveDoc, conversation)).run;
      if (sub?.type !== "input" || sub.status !== "placed" || sub.conversationId !== conversation ||
        !sub.notify || !sub.requestId || live?.inputs[0] !== input) return;
      const attempt = await attempts.get(tx, sub.requestId);
      if (!attempt || attempt.work.conversation !== String(conversation)) return;
      return { store: writer.store, assignment: attempt.work.assignment, task: sub.notify.taskId,
        generationTask: live.taskId, checkpoint: sub.notify.key, reporting: false, action: "admit",
        submission: sub.requestId, conversation, input } satisfies AssignmentLocator;
    }, seat.own);
    if (!locator || !current() || !seat.workTeams?.attached(conversation)) return;
    let entered = false;
    const producer = port!.producer;
    await local({ seat, writer }, () => producer.call(port, structuredClone(locator), async (scope, use) => {
      check(!entered && use.kind === "work" && use.action === "admit" && same(use, port!.request()));
      entered = true;
      await stock.withService(scope, "admit", async op => {
        const { binding } = op;
        const { lease } = binding;
        check(op.seat === seat && lease.checkpoint === locator.checkpoint && same(use, lease.use));
        const target = { kind: "generation" as const, task: locator.generationTask, conversation };
        const restarted = await seat.fromRestart(conversation, seat.own) === input;
        const valid = () => current() && binding.current() && !seat.closing;
        const claim = services.seats().claimRecovery(seat, conversation, valid);
        try {
          const owned = () => valid() && (claim.recovery.claim === "local" && !restarted ||
            claim.recovery.check(target) === "owned");
          if (!owned()) {
            if (claim.recovery.check(target) !== "held") return;
            const wait = claim.recovery.until?.(target);
            if (!wait) return;
            const signal = closed.signal;
            const retry = () => {
              if (current() && !seat.closing && claim.recovery.check(target) === "owned")
                void stock.ready(seat, conversation, input).catch(() => seat.activity?.uncertain());
            };
            void wait.then(() => { if (!signal.aborted) retry(); }, () => seat.activity?.uncertain());
            return;
          }
          const accepted = await seat.harness.commit(async tx => {
            const run = (await tx.doc(LiveDoc, conversation)).run;
            const generation = await tx.task(locator.generationTask);
            check(owned() && run?.taskId === locator.generationTask && run.inputs[0] === input &&
              generation?.kind === "pi.generation" && generation.conversationId === conversation &&
              !generation.abortRequested && !["terminal", "completing"].includes(generation.state.status));
            const item = await route(binding, lease.actor);
            check(item && sameScope(item.scope, scope) && item.conversation === conversation && !item.peer &&
              item.agent?.id === lease.actor && same(lease.agent, item.agent) && named(item.run) && lease.run === item.run);
            const placed = await op.rejoin(tx, conversation, input);
            if (!placed) return;
            const member = await seat.workTeams!.resolve(tx, item, placed.limits);
            check(member?.status === "ready" && member.active() && owned() && !seat.isTaken(conversation));
            return { member, item, placed, turns: run.turns, first: run.first };
          }, seat.own);
          if (!accepted) return;
          const { member, item, placed } = accepted;
          const active = () => owned() && member.active() && item.expires > env.clock.now();
          check(active());
          const revalidate = (task = target.task, turns = accepted.turns, held = active, operation = op) => seat.harness.commit(async tx => {
            if (!held()) return false;
            const latest = await route(operation.binding, lease.actor);
            if (!latest || !same(item, latest) || !held()) return false;
            const owner = await seat.workTeams!.resolve(tx, latest, placed.limits);
            const run = (await tx.doc(LiveDoc, conversation)).run;
            const generation = await tx.task(task);
            if (!held() || owner?.team !== member.team || owner.status !== "ready" || !owner.active() ||
              !same(member.data, owner.data) || run?.taskId !== task || run.turns !== turns || run.first !== accepted.first ||
              run.inputs[0] !== input || generation?.kind !== "pi.generation" || generation.conversationId !== conversation ||
              generation.abortRequested || (task !== target.task && generation.state.status !== "running")) return false;
            const verified = await operation.rejoin(tx, conversation, input, true);
            if (!held() || !operation.binding.current() || !same(placed, verified)) return false;
            return task === target.task || same(item, await route(operation.binding, lease.actor)) && held();
          }, seat.own);
          const validate = async () => {
            if (!await revalidate() || !active()) return false;
            claim.admit();
            return true;
          };

          // A tool round keeps the reporter and submission but creates a new
          // generation. Check Pi before asking the issuer to enter that task.
          const owns = (task: TaskId) => active() && writers.get(seat) === writer && port!.producer === producer &&
            (task === target.task || claim.recovery.check({ ...target, task }) === "owned");
          const successor: Successor = async (previous, task, turns, held) => {
            const matches = await seat.harness.commit(async tx => {
              const run = (await tx.doc(LiveDoc, conversation)).run;
              const generation = await tx.task(task);
              if (!held() || run?.taskId !== task || run.turns !== turns || run.first !== accepted.first ||
                run.inputs[0] !== input || generation?.kind !== "pi.generation" || generation.conversationId !== conversation ||
                generation.abortRequested || generation.state.status !== "running") return false;
              const prior = await tx.task(previous);
              if (prior?.kind !== "pi.generation" || prior.conversationId !== conversation || prior.abortRequested ||
                prior.state.status !== "terminal" || prior.state.outcome.status !== "completed") return false;
              const result = prior.state.outcome.result as GenerationResult;
              const entry = await tx.entry(result.entryId);
              const answer = entry?.model?.[0];
              return entry?.kind === "pi.assistant" && entry.byTaskId === previous && entry.conversationId === conversation &&
                answer?.role === "assistant" && answer.content.length <= lease.limits.scan &&
                answer.content.some(part => part.type === "toolCall");
            }, seat.own);
            if (!matches || !held()) return false;
            let calls = 0, verified = false;
            const next = { ...locator, generationTask: task };
            await local({ seat, writer }, () => producer.call(port, structuredClone(next), async (subject, request) => {
              check(++calls === 1 && held() && sameScope(lease.scope, subject) && request.kind === "work" &&
                request.action === "admit" && request.target.id === lease.actor && same(request, port!.request()));
              await stock.withService(subject, "admit", async fresh => {
                const grant = fresh.binding.lease;
                check(held() && fresh.seat === seat && grant.store === writer.store && grant.root === lease.root &&
                  grant.checkpoint === locator.checkpoint && same(grant.limits, lease.limits) &&
                  grant.actor === lease.actor && grant.run === lease.run && same(grant.agent, lease.agent) &&
                  same(grant.origin, lease.origin) && same(grant.use, request) && same(grant.basis, lease.basis));
                check(await revalidate(task, turns, held, fresh) && held());
              });
              verified = held();
            }));
            // A delayed or lost callback cannot detach the original claim.
            return calls === 1 && verified && held() && await revalidate(task, turns, held) && calls === 1;
          };
          const unpin = seat.workTeams!.pin(conversation, placed, target.task, accepted.turns, owns, successor);
          try { await member.team.resume(item, member.data, placed, active, validate); }
          finally { unpin(); }
        } finally { claim.release(); }
      });
    }));
    check(entered);
  }
  return { ...stock, close() { closed.abort(); } };
}
