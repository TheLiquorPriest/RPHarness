// §5.delegation. The signed enrollment remains an operation, never a
// reusable capability. Only this controller can bind a producer to a Pi cut.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ConversationId, SubmissionId, Tx } from "@earendil-works/pi-durable";
import type { AssignmentAuthority, AssignmentLocator, AssignmentMember, Command, AgentRef, AuthorityUse, Ref, SourceMaterial, Start, TrustedRunScope, TrustedScope, WorkAction, WorkLimits } from "../../contract";
import type { ExecutorScope } from "../../contract/executor";
import { KEYS, type Seat } from "../../durable/seat";
import { digest as textDigest } from "../../evidence/storage";
import { type Binding, named, sameScope, validLimits, withAuthority } from "../../harness/authority";
import { base, type createStockWork, type StockWorkDeps } from "../../harness/stock-work";
import type { Speaker } from "../../standing/api";
import type { Member } from "../../work/pi";
import { narrow, attempts, clocks, digest, dispatch, domain, heads, identity, inputOf, locate, memos, owners as taskOwners,
  packets, same, size, type State } from "../../work/records";
import type { Phase } from "../../work/runtime";
import type { journal, Operation } from "./authority-fences";
import { check, snapshot, storeFor, type FolderAuthorityOptions, type FolderController, type FolderEnrollment,
  type FolderGrant, type Pin, type Snapshot } from "./authority-scope";
import type { FolderHost } from "./index";
import type { Site } from "./site";

type Edge = Parameters<StockWorkDeps["edge"]>[1];
export type WorkRequest = Edge & {
  grant: Ref;
  limits: WorkLimits;
  generation?: string;
  agent?: AgentRef;
  permitted: boolean;
  resolved?: boolean;
};
type Request = Operation & { enrollment?: FolderEnrollment; workEdge?: WorkRequest };
type Writer = Parameters<StockWorkDeps["producer"]>[1];
type WorkUse = Extract<AuthorityUse, { kind: "work" }>;
interface Controller {
  host: FolderHost;
  site: Site;
  records: ReturnType<typeof journal>;
  options: FolderAuthorityOptions;
  open(): boolean;
  valid(proof: string): boolean;
  registered(input: FolderEnrollment, proof: string, store: string): Promise<boolean>;
  operation(scope: TrustedScope): Request;
  admitted<T>(call: () => Promise<T>): Promise<T>;
  execute<T>(request: Request, call: () => Promise<T>): Promise<T>;
}

const attachment = Symbol();
export function attachWork(controller: FolderController, access: Controller) {
  Object.defineProperty(controller, attachment, { value: (owners: Owners) => create(access, owners) });
}

type Owners = Pick<StockWorkDeps, "seats" | "settings" | "ready" | "charge" | "pending" | "notice" | "evidence"> & {
  availability(binding: Binding, tx: Tx, key: string, conversation: ConversationId):
    Promise<Pick<Member, "status" | "listeners"> | undefined>;
  // A deliberate ephemeral test installation. Never infer an owner when
  // SQLite or a signed store identity is missing.
  memory?: FolderGrant;
};
interface Roster {
  supervisor: { key: string; node: string; conversation: ConversationId; speaker: Speaker };
  executor: { key: string; node: string; conversation: ConversationId; peer: boolean; owed: boolean };
}
type Subject = Snapshot & { input: FolderEnrollment };
type Acceptance = { owner: Subject; command: Command; route: Roster["supervisor"] };
interface Admission {
  // Populated only in the operation that reads the current Pi head.
  accepted?: Acceptance[];
  supervisor: Subject;
  executor: Subject;
  lifecycle: Subject;
  roster: Roster;
  grant: Ref;
  op: string;
  hash: string;
  pieces: { slot: number; material: string }[];
}
type Material = { source: SourceMaterial; text: string; name: string };
interface Cut {
  admission: Admission;
  state?: State;
  phase?: Phase;
  request?: unknown;
  executor?: ExecutorScope;
  bodies: Material[];
  source: Request;
  launch: boolean;
  seat: Seat;
  allow: Ref[][];
  resolved: Set<string>;
  hold(input: FolderEnrollment): Promise<boolean>;
}

export function workTarget(space: string, id: string, rev: string, action: WorkAction, input: unknown, original?: Ref): Ref {
  return { space, kind: "work", id, rev, digest: digest([action, original, input]) };
}

function address(store: string, grant: Ref) {
  return "authority/work/" + digest([store, grant]);
}
function actor(a: Admission, id: string) {
  if (a.supervisor.facts.scope.principal === id) return a.supervisor;
  if (a.executor.facts.actor === id) return a.executor;
  return a.accepted?.find(x => x.owner.facts.scope.principal === id)?.owner;
}
function subject(a: Admission, s: TrustedScope) {
  if (sameScope(a.supervisor.facts.scope, s)) return a.supervisor;
  if (sameScope(a.executor.facts.scope, s)) return a.executor;
  return a.accepted?.find(x => sameScope(x.owner.facts.scope, s))?.owner;
}

async function taskCut(seat: Seat, writer: Writer, phase: Phase) {
  return seat.harness.commit(async tx => {
    const { assignment, task, key, packet, reporting } = phase;
    const record = await tx.task(task);
    check(record?.kind === "rph.work" && record.version === 1 && record.state.status === "running" &&
      record.conversationId === await taskOwners.get(tx, writer.store) && !record.abortRequested &&
      same(record.input, { assignment, key, alarm: !packet }) &&
      !!(record.state.checkpoint as { reporting?: boolean }).reporting === reporting &&
      (!reporting || packet?.type === "dispatch" || packet?.type === "notice"));
    check((await clocks.get(tx))?.store === writer.store && (!packet || same(await packets.get(tx, key), packet)));
    const state = await heads.get(tx, assignment);
    // A replaced alarm is signalled solely to let Pi retire its old task.
    // The writer checks state.task again before ticking the assignment.
    check(state && state.source === writer.store && state.summary.assignment === assignment &&
      (packet || state.task !== task || state.wake === key));
    if (packet && "dispatch" in packet) {
      const { executor } = packet.dispatch;
      const slot = locate(state, executor.work.piece);
      check(slot?.placement && executor.work.assignment === assignment &&
        same(await attempts.get(tx, executor.submission), executor) && same(slot.placement.executor, executor) &&
        (same(packet.dispatch, dispatch(slot)) || packet.type === "dispatch" &&
          !sameScope(slot.owner, state.scope) && same(packet.dispatch.basis, slot.basis) &&
          same(narrow(slot.limits, packet.dispatch.limits), slot.limits)) &&
        packet.peer === slot.placement.peer);
    }
    return state;
  }, seat.own);
}

function verifyState(a: Admission, state: State) {
  const { facts, input } = a.supervisor;
  check(state.source === facts.store && sameScope(state.scope, facts.scope) && same(state.summary.origin, facts.origin) &&
    state.session === facts.scope.session && state.slots.length === a.pieces.length && state.slots.length <= facts.limits.pieces);
  for (const [i, slot] of state.slots.entries()) {
    const owner = subject(a, slot.owner);
    check(owner && owner !== a.executor && slot.view.assignment === state.summary.assignment &&
      slot.input.slot === a.pieces[i].slot && slot.view.slot === slot.input.slot && slot.input.reportTo === owner.facts.scope.principal &&
      same(slot.basis, facts.basis) && slot.input.target === input.delegation!.recipient.id);
    if (!slot.placement) continue;
    const route = a.roster.executor;
    const { executor: id, work, submission, ...scope } = slot.placement.executor;
    check(same(slot.grant, owner === a.supervisor ? a.grant : owner.facts.scope.grant) &&
      slot.reported === owner.facts.scope.generation && sameScope(scope, a.executor.facts.scope) && id === a.executor.facts.actor &&
      slot.placement.node === route.node && slot.placement.peer === route.peer && slot.placement.owed === route.owed &&
      slot.placement.expires === Math.min(input.expires, a.executor.input.expires) &&
      work.assignment === state.summary.assignment && work.piece === slot.view.id && work.session === scope.session &&
      work.conversation === String(route.conversation) && same(slot.view.current,
        { submission, piece: work.piece, attempt: work.attempt, generation: scope.generation }));
  }
}

function phaseUse(a: Admission, phase: Phase, state: State) {
  const { packet, reporting, key } = phase;
  const { supervisor, executor } = a;
  let source = supervisor;
  let origin = supervisor.facts.origin;
  let action: WorkAction = "effect";
  let target = executor.facts.actor;
  if (packet?.type === "record") {
    const { event } = packet;
    const publisher = subject(a, packet.scope);
    check(publisher && publisher !== executor && event.work.assignment === phase.assignment &&
      event.sourceStore === supervisor.facts.store && event.generation === packet.scope.generation &&
      same(event.scope, packet.scope.path) && event.audience.includes(packet.scope.principal));
    const use: AuthorityUse = { kind: "evidence", action: "record", target: {
      space: event.scope.space, kind: "event", id: event.id, rev: event.rev, digest: digest(event) } };
    return { source: publisher, origin: event.work, use };
  }
  if (packet?.type === "dispatch") {
    const call = packet.dispatch;
    const slot = locate(state, call.executor.work.piece);
    const owner = slot && subject(a, slot.owner);
    check(owner && owner !== executor && same(slot?.placement?.executor, call.executor) &&
      call.executor.executor === target && call.input.target === target && same(call.basis, supervisor.facts.basis));
    action = reporting ? "settle" : "admit";
    if (reporting) { source = executor; origin = call.executor.work; }
    else source = owner;
  } else if (packet?.type === "notice") {
    const { notice } = packet;
    target = notice.recipient;
    const recipient = actor(a, target);
    const sender = subject(a, packet.scope);
    check(recipient && sender && notice.event.work.assignment === phase.assignment &&
      notice.generation === recipient.facts.scope.generation && notice.event.sourceStore === supervisor.facts.store);
    source = reporting ? recipient : sender;
    origin = notice.event.work;
    action = "deliver";
  } else if (packet?.type === "stop" || packet?.type === "expire") action = "cancel";
  const use: WorkUse = { kind: "work", action, target: workTarget(a.grant.space, target, key, action, phase, a.grant) };
  return { source, origin, use };
}

export function folderWork(controller: FolderController, owners: Owners) {
  return (controller as FolderController & { [attachment]: (owners: Owners) => ReturnType<typeof create> })[attachment](owners);
}

function create(c: Controller, owners: Owners) {
  check(c?.open());
  const { host, site, options, records } = c;
  const active = new AsyncLocalStorage<Cut>();
  function cut(binding: Binding) {
    const held = active.getStore();
    const { lease } = binding;
    check(held && binding.current() && held.source === c.operation(lease.scope) &&
      same(held.source.use, lease.use) && held.admission.supervisor.facts.store === lease.store &&
      held.admission.supervisor.facts.root === lease.root);
    return held;
  }
  async function read(user: string, store: string, original: Ref) {
    const a = await records.read<Admission>(user, address(store, original));
    check(a && a.supervisor.facts.store === store && same(original, a.supervisor.facts.scope.grant));
    for (const s of [a.supervisor, a.executor, a.lifecycle]) {
      check(s.facts.scope.user === user && s.facts.store === store);
      if (!Object.hasOwn(s.input, "chat")) s.input.chat = undefined;
      if (!Object.hasOwn(s.facts.scope, "chat")) s.facts.scope.chat = undefined;
    }
    return a;
  }
  function capture(s: TrustedRunScope) {
    const { facts, enrollment, materials, registry, use } = c.operation(s);
    check(enrollment && use.kind === "work" && same(use, enrollment.access));
    return structuredClone({ facts, input: enrollment, materials, registry });
  }
  async function register(start: FolderGrant, custody: FolderGrant, keeper: FolderGrant, roster: Roster, value: Start) {
    const routes = structuredClone(roster);
    const command = structuredClone(value);
    const request = { command, args: null };
    return start.run(async s => {
      const issuing = c.operation(s);
      const supervisor = capture(s);
      const { input, facts } = supervisor;
      const delegation = input.delegation;
      check(input.access.kind === "work" && input.access.action === "start" && delegation && !delegation.submission &&
        s.principal !== delegation.recipient.id && facts.actor !== delegation.recipient.id);
      const speaker = routes.supervisor.speaker;
      check(input.agent ? "agent" in speaker && speaker.key === routes.supervisor.key && same(speaker.agent, input.agent) ||
        "helper" in speaker && same(speaker.helper, input.agent) : same(speaker, { owner: true }));
      check(named(command.op) && same(command.origin, facts.origin) && same(command.basis, facts.basis) &&
        size(request) <= facts.limits.inputBytes && command.pieces.length && command.pieces.length <= facts.limits.pieces &&
        command.pieces.every(p => p.target === delegation.recipient.id && p.reportTo === s.principal) &&
        same(input.access.target, workTarget(input.space, delegation.recipient.id, input.revision, "start", request)));
      return custody.run(async child => {
        const holding = c.operation(child);
        const executor = capture(child);
        const { access } = executor.input;
        check(executor.facts.actor === delegation.recipient.id && child.generation === delegation.generation &&
          child.principal === executor.facts.actor && access.kind === "work" && access.action === "admit" &&
          same(access.target, workTarget(input.space, executor.facts.actor, executor.input.revision, "admit", routes, s.grant)));
        return keeper.run(async life => {
          const lifecycle = capture(life);
          const use = lifecycle.input.access;
          check(use.kind === "work" && use.action === "effect" && life.principal === s.principal && !lifecycle.input.agent &&
            same(use.target, workTarget(input.space, executor.facts.actor, lifecycle.input.revision, "effect", child.grant, s.grant)));
          for (const other of [executor, lifecycle]) {
            const f = other.facts;
            check(f.store === facts.store && f.root === facts.root && same(f.scope.path, s.path) &&
              same(f.origin, facts.origin) && same(f.limits, facts.limits) && f.scope.user === s.user && f.scope.chat === s.chat);
          }
          check(same(executor.facts.basis, facts.basis) && typeof routes.executor.owed === "boolean" &&
            typeof routes.executor.peer === "boolean" && routes.executor.key !== routes.supervisor.key &&
            routes.executor.conversation !== routes.supervisor.conversation && routes.executor.node !== routes.supervisor.node);
          await withAuthority(host, life, use, async binding => {
            const { seat } = await binding.hold(owners.seats(), await owners.settings(s.user));
            for (const route of [routes.supervisor, routes.executor]) {
              check(named(route.key) && named(route.node));
              const keyed = await seat.find(route.key, seat.own);
              if (keyed === route.conversation) continue;
              check(!keyed && route === routes.executor && !route.peer && named(executor.facts.run));
              const saved = await seat.harness.commit(tx => seat.workMember(tx, routes.supervisor.conversation,
                executor.facts.actor), seat.own);
              const parent = saved?.parent;
              check(saved?.conversation === route.conversation && saved.kept === true && saved.over === false &&
                saved.session === child.session && same(saved.ref, delegation.recipient) && parent &&
                typeof parent === "object" && "run" in parent && parent.run === executor.facts.run &&
                "agent" in parent && parent.agent === delegation.recipient.parent);
            }
            const grant: Ref = { space: input.space, kind: "delegation", id: delegation.recipient.id, rev: input.revision,
              digest: digest([facts.store, facts.root, s.grant, child.grant, life.grant, routes]) };
            const a: Admission = { supervisor, executor, lifecycle, roster: routes, grant,
              pieces: command.pieces.map(p => ({ slot: p.slot, material: digest([p.briefRef, ...p.material]) })),
              op: command.op, hash: digest([identity(s), "start", request, undefined]) };
            await records.change<Admission>(s.user, address(facts.store, s.grant), old => {
              check(issuing.current() && holding.current() && binding.current() && (!old || same(old, a)));
              return a;
            });
          });
        });
      });
    });
  }

  function acceptedKey(a: Admission, ref: Ref) {
    return "authority/work-accept/" + digest([a.supervisor.facts.store, a.supervisor.facts.scope.grant, ref]);
  }

  function verifyAcceptance(a: Admission, proof: Acceptance, ref: Ref) {
    const { owner, command, route } = proof;
    const { facts, input } = owner;
    const { access, delegation } = input;
    const { scope, store, root, origin, basis, limits } = a.supervisor.facts;
    const to = facts.scope.principal;
    check(delegation?.submission && named(command.op) && named(command.piece) && named(command.assignment) &&
      command.piece === delegation.submission.piece && named(command.expectedRev) &&
      same(input.delegation?.recipient, a.supervisor.input.delegation!.recipient) &&
      delegation.generation === a.executor.facts.scope.generation &&
      same(narrow(delegation.limits, a.supervisor.input.delegation!.limits), delegation.limits) &&
      !facts.agent && to !== scope.principal && to !== a.executor.facts.actor && facts.actor === to &&
      same(facts.scope.grant, ref) && same(domain(scope), domain(facts.scope)) &&
      same(scope.path, facts.scope.path) && store === facts.store && root === facts.root &&
      same(facts.origin, origin) && same(facts.basis, basis) && same(facts.limits, limits) &&
      route.key === facts.scope.session && named(route.node) && route.node !== a.roster.executor.node &&
      route.node !== a.roster.supervisor.node && route.conversation !== a.roster.executor.conversation &&
      route.conversation !== a.roster.supervisor.conversation && same(route.speaker, { owner: true }) &&
      access.kind === "work" && access.action === "transfer" && input.revision === command.expectedRev &&
      same(access.target, workTarget(scope.path.space, delegation.recipient.id, input.revision,
        "transfer", { command, to, route }, scope.grant)));
  }

  // Record only the receiving principal's independent consent. The outgoing
  // request and Pi revision still have to win the original command CAS.
  async function accept(ticket: FolderGrant, original: Ref, value: Command, destination: Roster["supervisor"]) {
    const [ref, command, route] = structuredClone([original, value, destination] as const);
    return ticket.run(async s => {
      const owner = capture(s);
      const a = await read(s.user, owner.facts.store, ref);
      const proof = { owner, command, route };
      verifyAcceptance(a, proof, s.grant);
      check(owner.input.access.kind === "work");
      await withAuthority(host, s, owner.input.access, async binding => {
        const { seat } = await binding.hold(owners.seats(), await owners.settings(s.user));
        const state = await originalState(a, seat, command.assignment);
        const slot = state && locate(state, command.piece!);
        check(slot?.placement && slot.view.rev === command.expectedRev && !state?.stopped &&
          same(slot.view.current, owner.input.delegation!.submission) &&
          sameScope(slot.owner, a.supervisor.facts.scope) &&
          await seat.find(route.key, seat.own) === route.conversation && binding.current());
        await records.change<Acceptance>(s.user, acceptedKey(a, s.grant), old => {
          check(binding.current() && (!old || same(old, proof)));
          return proof;
        });
      });
      return structuredClone(s.grant);
    });
  }

  async function consent(a: Admission, ref: Ref) {
    const existing = a.accepted?.find(x => same(x.owner.facts.scope.grant, ref));
    if (existing) return existing;
    const proof = await records.read<Acceptance>(a.supervisor.facts.scope.user, acceptedKey(a, ref));
    check(proof);
    if (!Object.hasOwn(proof.owner.input, "chat")) proof.owner.input.chat = undefined;
    if (!Object.hasOwn(proof.owner.facts.scope, "chat")) proof.owner.facts.scope.chat = undefined;
    verifyAcceptance(a, proof, ref);
    (a.accepted ??= []).push(proof);
    return proof;
  }

  async function originalState(a: Admission, seat: Seat, assignment?: string) {
    const { scope, limits, checkpoint } = a.supervisor.facts;
    const reader = { seat, reads: limits.nodes, bytes: limits.documentBytes, verify: [] };
    const memo = await memos.read(reader, domain(scope), scope.principal, a.op);
    if (!assignment && !memo) return;
    check(memo && (!assignment || assignment === memo.assignment) && memo.hash === a.hash &&
      memo.proof === digest([identity(scope), scope.session, checkpoint]));
    const state = await heads.read(reader, memo.assignment);
    check(state && state.summary.assignment === memo.assignment);
    check(state.slots.length <= limits.pieces);
    for (const slot of state.slots) if (!sameScope(slot.owner, scope)) {
      const proof = await consent(a, slot.owner.grant);
      check(proof.command.assignment === memo.assignment &&
        same(proof.owner.input.delegation!.submission, slot.view.current) &&
        same(proof.owner.input.delegation!.limits, slot.limits) && sameScope(proof.owner.facts.scope, slot.owner));
    }
    verifyState(a, state);
    return state;
  }

  async function material(a: Admission, allow: Ref[][]) {
    const { facts, materials } = a.supervisor;
    const result: Material[] = [];
    let left = facts.limits.inputBytes;
    for (const source of materials) {
      const r = source.source;
      if (!allow.some(refs => refs.some(ref => same(ref, r)))) continue;
      check(r.kind === "file" && source.unit === "bytes" && source.size <= left);
      const file = await host.files.readBytes(facts.scope, r.id, { offset: 0, length: left });
      check(file.status === "bytes" && file.path === r.id && file.size === file.data.length &&
        file.size === source.size && file.hash === r.rev);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file.data);
      check(textDigest(text) === r.digest);
      result.push({ name: r.id, text, source });
      left -= file.size;
    }
    return result;
  }

  // Authenticate originals before a transaction. Retain each independent
  // hold through Pi publication. Only a proven loss leaves cleanup alone.
  async function enter<T>(a: Admission, seat: Seat, state: State | undefined,
    origin: Operation["facts"]["origin"], who: Subject, checkpoint: string, use: AuthorityUse,
    extra: Pick<Cut, "phase" | "request" | "executor"> & { cleanup?: boolean }, run: (scope: TrustedRunScope) => Promise<T>,
    outer?: Binding) {
    const releases: Pin[] = [];
    const current: (() => boolean)[] = [];
    async function hold(input: FolderEnrollment) {
      const pin = await options.hold(structuredClone(input));
      if (!pin) return false;
      releases.push(pin);
      current.push(() => pin.current() && host.clock.now() < input.expires);
      return pin.current();
    }
    async function pin(subject: Subject) {
      const { input, facts } = subject;
      const proof = facts.scope.grant.digest;
      if (host.clock.now() >= input.expires || !await c.registered(input, proof, facts.store)) return false;
      const hold = await options.hold(structuredClone(input));
      check(hold);
      releases.push(hold);
      const valid = () => hold.current() && c.valid(proof) && host.clock.now() < input.expires &&
        same(options.limits(facts.scope), facts.limits) && same(options.registry(facts.scope), subject.registry);
      check(hold.current());
      const now = await snapshot(site, host, options, input);
      if (!same(now.facts, facts) || !same(now.materials, subject.materials) || !valid()) return false;
      current.push(valid);
      return true;
    }
    try {
      check(await pin(a.lifecycle));
      const original = !state || state.slots.some(slot => sameScope(slot.owner, a.supervisor.facts.scope)) ||
        who === a.supervisor && !extra.phase && !extra.cleanup;
      let launch = (!original || await pin(a.supervisor)) && await pin(a.executor);
      for (const proof of a.accepted ?? []) {
        const { route, owner } = proof;
        launch = launch && await pin(owner) && await seat.find(route.key, seat.own) === route.conversation;
      }
      const phase = extra.phase;
      check(launch || phase || extra.cleanup);
      const allow: Ref[][] = [];
      if (launch && use.kind === "work") {
        if (use.action === "start") {
          const { command } = extra.request as { command: Start };
          for (const p of command.pieces) allow.push([p.briefRef, ...p.material]);
        }
        if (use.action === "transfer" || use.action === "admit" && (phase || extra.executor)) {
          const target = phase?.packet?.type === "dispatch" ? phase.packet.dispatch.executor : extra.executor;
          const piece = use.action === "transfer" ? (extra.request as { command: Command }).command.piece : target?.work.piece;
          const slot = state && piece ? locate(state, piece) : undefined;
          check(slot?.placement && (use.action === "transfer" || same(slot.placement.executor, target)));
          const input = await seat.harness.commit(tx => inputOf(tx, slot), seat.own);
          const refs = [input.briefRef, ...input.material];
          check(a.pieces.find(p => p.slot === input.slot)?.material === digest(refs));
          allow.push(refs);
        }
        if (phase?.packet?.type === "notice" && !phase.reporting && phase.packet.notice.message)
          allow.push([phase.packet.notice.message.bodyRef]);
      }
      const bodies = allow.length ? await material(a, allow) : [];
      if (phase || extra.cleanup || extra.executor) {
        const request = structuredClone(launch ? who.input : a.lifecycle.input);
        delete request.delegation;
        check(use.kind === "work" || use.kind === "evidence");
        check(await hold({ ...request, checkpoint, origin, access: use }));
      }
      let live = true;
      const source: Request = {
        facts: { ...who.facts, checkpoint, origin,
          ...(extra.executor && who === a.executor && who.facts.run && { agent: a.supervisor.input.delegation!.recipient }) }, registry: who.registry, use,
        materials: [],
        event: phase?.packet?.type === "record" ? phase.packet.event : undefined,
        current() {
          if (live && (!outer || outer.current()) && current.every(valid => valid())) return true;
          live = false;
          return false;
        },
        async refresh() { return source.current(); },
      };
      const cut: Cut = { ...extra, admission: a, state, source, bodies, launch, seat, allow, hold, resolved: new Set() };
      try { return await c.execute(source, () => active.run(cut, () => run(structuredClone(who.facts.scope)))); }
      finally { live = false; }
    } finally { for (const hold of releases.reverse()) hold.release(); }
  }

  async function run<T>(ticket: FolderGrant, original: Ref, data: unknown,
    call: (s: TrustedRunScope) => Promise<T>) {
    const input = structuredClone(data);
    const ref = structuredClone(original);
    return ticket.run(async s => {
      const request = capture(s);
      const use = request.input.access;
      check(use.kind === "work" && size(input) <= request.facts.limits.inputBytes);
      const { action, target } = use;
      const a = await read(s.user, request.facts.store, ref);
      const wake = action === "admit" && input && typeof input === "object" && "c" in input && "key" in input;
      return withAuthority(host, s, use, async binding => {
        const { seat } = await binding.hold(owners.seats(), await owners.settings(s.user));
        const payload = input as { command?: { assignment?: string; op: string }; assignment?: string; c?: { assignment: string };
          work?: { assignment: string }; conversation?: ConversationId; id?: SubmissionId; submission?: string };
        const assignment = action === "start" ? undefined :
          Array.isArray(input) ? input[1] : payload.command?.assignment ?? payload.work?.assignment ?? payload.assignment ?? payload.c?.assignment;
        check(named(assignment) || action === "start");
        const state = await originalState(a, seat, assignment);
        const who = action === "admit" && !wake ? a.executor : actor(a, s.principal);
        check(who && (who !== a.executor || action === "admit" && !wake));
        const { facts } = who;
        if (facts.agent && (action === "steer" || action === "answer"))
          check(same(request.input.delegation, who.input.delegation));
        check(request.facts.root === facts.root && request.facts.actor === facts.actor &&
          same({ ...s, grant: facts.scope.grant }, facts.scope) && same(request.facts.origin, facts.origin) &&
          same(request.facts.basis, facts.basis) && same(request.facts.agent, facts.agent) && request.facts.run === facts.run &&
          (action !== "start" || same(s.grant, ref)) &&
          same(target, workTarget(s.path.space, a.grant.id, request.input.revision, action, input, action === "start" ? undefined : ref)));
        if (action === "transfer") {
          const { command, args } = input as { command: Command; args: [string, WorkLimits & { acceptance: Ref }] };
          check(who === a.supervisor && Array.isArray(args) && args.length === 2 && args[1]?.acceptance);
          const { acceptance, ...ceilings } = args[1];
          const proof = await consent(a, acceptance);
          const slot = state && command.piece && locate(state, command.piece);
          check(slot && same(command, proof.command) && args[0] === proof.owner.facts.actor &&
            same(slot.view.current, proof.owner.input.delegation!.submission) &&
            same(ceilings, proof.owner.input.delegation!.limits) && same(narrow(slot.limits, ceilings), ceilings));
        }
        let executor: ExecutorScope | undefined;
        if (action === "admit" && !wake) {
          const placed = state?.slots.find(slot => slot.view.current?.submission === payload.submission)?.placement;
          check(placed && payload.id && payload.conversation === a.roster.executor.conversation);
          executor = placed.executor;
          const sub = await seat.harness.commit(tx => tx.submission(payload.id!), seat.own);
          check(sub?.type === "input" && sub.status === "placed" && sub.requestId === executor.submission &&
            sub.conversationId === payload.conversation && sub.notify?.key === request.facts.checkpoint);
        }
        return enter(a, seat, state, executor?.work ?? facts.origin, who, request.facts.checkpoint,
          use, { request: input, executor }, call, binding);
      });
    });
  }

  // A recheck may wake a stale parked task. The wake is not an admission.
  // A producer must reacquire its own generation before it can send.
  async function recheck(keeper: FolderGrant, ref: Ref, assignment: string, stock: NonNullable<ReturnType<typeof createStockWork>>) {
    return keeper.run(async s => {
      const ctx = c.operation(s);
      const a = await read(s.user, ctx.facts.store, ref);
      check(named(assignment) && sameScope(s, a.lifecycle.facts.scope));
      await withAuthority(host, s, ctx.use, async binding => {
        const { seat } = await binding.hold(owners.seats(), await owners.settings(s.user));
        const state = await originalState(a, seat, assignment);
        check(state);
        const request = { assignment };
        const use: WorkUse = { kind: "work", action: "effect",
          target: workTarget(ref.space, a.grant.id, state.summary.rev, "effect", request, a.grant) };
        await enter(a, seat, state, a.supervisor.facts.origin, a.supervisor, ctx.facts.checkpoint, use,
          { request, cleanup: true }, scope => stock.withService(scope, "effect", ({ service }) =>
            seat.harness.commit(tx => service.recheck(tx, scope, assignment), seat.own)), binding);
      });
    });
  }

  // Only an independently held lifecycle registration can inspect the
  // original command acknowledgement. No command or reader is installed.
  async function recover<T>(keeper: FolderGrant, original: Ref,
    inspect: (scope: TrustedRunScope, op: string, index: number) => Promise<T>, acceptance?: Ref) {
    const index = 0;
    return keeper.run(async s => {
      const ctx = c.operation(s);
      const a = await read(s.user, ctx.facts.store, original);
      check(sameScope(s, a.lifecycle.facts.scope));
      const { facts } = a.supervisor;
      let { op } = a;
      let { checkpoint } = facts;
      if (acceptance) {
        const ref = structuredClone(acceptance);
        const { owner, command } = await consent(a, ref);
        op = command.op;
        const input = { command, args: [owner.facts.actor, { ...owner.input.delegation!.limits, acceptance: ref }] };
        checkpoint = await withAuthority(host, s, ctx.use, async binding => {
          const { seat } = await binding.hold(owners.seats(), await owners.settings(s.user));
          const { scope, limits } = facts;
          const reader = { seat, reads: limits.nodes, bytes: limits.documentBytes, verify: [] };
          const memo = await memos.read(reader, domain(scope), scope.principal, op);
          check(memo?.assignment === command.assignment && named(memo.transferCheckpoint) &&
            memo.hash === digest([identity(scope), "transfer", input, undefined]) && binding.current());
          return memo.transferCheckpoint;
        });
      }
      const source: Request = { ...a.supervisor, facts: { ...facts, checkpoint }, materials: [], use: { kind: "recover", op, index },
        current: ctx.current, refresh: ctx.refresh };
      return c.execute(source, () => inspect(structuredClone(source.facts.scope), op, index));
    });
  }

  const deps: StockWorkDeps = {
    seats: owners.seats, settings: owners.settings, ready: owners.ready, pending: owners.pending,
    notice: owners.notice, evidence: owners.evidence,
    async writer(options) {
      const { owner, chat } = options;
      check(c.open() && owner && owner.chat === chat && named(owner.session));
      const root = owner.session;
      const user = options.user ?? owners.memory?.scope.user;
      check(named(user));
      const scope = { user, chat, session: root };
      site.serves(scope);
      const store = await storeFor(site, host, scope, root);
      if ("file" in options) {
        check(!owners.memory && !options.readOnly && !options.ownCopy && options.file === await host.durable!.file(
          chat === undefined ? { user, session: root } : { user, chat }));
      } else {
        check(owners.memory && owners.memory.store === store);
        await owners.memory.run(async s => { check(c.operation(s).facts.root === root && s.user === user && s.chat === chat); });
      }
      const limits = c.options.limits(scope);
      check(validLimits(limits));
      return { user, root, chat, store, retryMs: limits.retryMs };
    },
    request() {
      const held = active.getStore();
      return held && !held.phase && held.source.current() && c.operation(held.source.facts.scope) === held.source
        ? structuredClone(held.source.use) : undefined;
    },
    async producer(seat, writer, phase, execute) {
      await c.admitted(async () => {
        const task = await taskCut(seat, writer, phase);
        const a = await read(writer.user, writer.store, task.scope.grant);
        const state = await originalState(a, seat, phase.assignment);
        check(state && sameScope(state.scope, task.scope));
        check(writer.chat === seat.chat && writer.chat === state.scope.chat &&
          (writer.chat !== undefined || writer.root === a.supervisor.facts.root));
        const { source, use, origin } = phaseUse(a, phase, state);
        const executor = phase.reporting && phase.packet?.type === "dispatch" ? phase.packet.dispatch.executor : undefined;
        await enter(a, seat, state, origin, source, phase.key, use, { phase, executor }, s => execute(s, use));
      });
    },

    async edge(binding, edge, invoke) {
      const op = cut(binding);
      const { admission: a, source, state, launch, phase } = op;
      const { use } = source;
      check(use.kind === "work");
      const who = "executor" in edge.scope && same(op.executor, edge.scope) ? a.executor : subject(a, edge.scope);
      check(who && (who !== a.executor || sameScope(who.facts.scope, source.facts.scope)));
      const delegation = a.supervisor.input.delegation!;
      const grant = who === a.supervisor || who === a.executor ? a.grant : who.facts.scope.grant;
      const limits = who.input.delegation?.limits ?? delegation.limits;
      // A retired executor can submit its receipt. The independent admit
      // check will reject the result and the service records it as stale.
      const permitted = launch || phase?.reporting === true && (
        phase.packet?.type === "dispatch" && edge.kind === "authorize" && edge.action === "settle" ||
        phase.packet?.type === "notice" && (edge.kind === "authorize" && edge.action === "deliver" ||
          edge.kind === "recipient" && edge.recipient === phase.packet.notice.recipient));
      let pin: WorkRequest = { ...structuredClone(edge), grant, limits, permitted };
      if (edge.kind === "authorize") {
        const { action, edge: value } = edge;
        const second = action === "admit" && who !== a.executor &&
          ["transfer", "admit", "settle", "steer", "answer", "deliver", "effect", "resume", "join"].includes(use.action);
        const delivery = action === "deliver" && ["steer", "answer", "deliver"].includes(use.action);
        const slot = value.submission && state && locate(state, value.submission.piece);
        const accepting = use.action === "transfer" && second && who !== a.supervisor &&
          same(who.input.delegation?.submission, value.submission);
        const replay = action === "transfer" && use.action === "transfer" && who === a.supervisor;
        const initial = !state && use.action === "start" && action === "join" && who === a.supervisor &&
          !!(op.request as { command: Start }).command.join;
        const original = value.submission ? initial || !!slot && same(slot.view.current, value.submission) &&
          slot.input.target === value.target : action === "start" && !state;
        if (slot && who !== a.executor && !accepting && !replay && !sameScope(slot.owner, who.facts.scope))
          pin.permitted = false;
        check((action === "admit" ? second : initial || delivery || action === use.action && who.facts.actor === source.facts.actor) &&
          same(value.origin, a.supervisor.facts.origin) && same(value.basis, a.supervisor.facts.basis) &&
          value.target === delegation.recipient.id && original &&
          (action === "deliver" ? delivery && value.recipient === (phase?.packet?.type === "notice" ?
            phase.packet.notice.recipient : delegation.recipient.id) : value.recipient === undefined ||
            action === "subscribe" && value.recipient === who.facts.scope.principal));
      } else if (edge.kind === "recipient") {
        const member = actor(a, edge.recipient);
        check(member);
        pin = { ...pin, generation: member.facts.scope.generation,
          agent: member === a.executor ? delegation.recipient : member.facts.agent };
      } else if (edge.kind === "material") {
        check(launch && edge.recipient === a.executor.facts.actor && op.allow.some(refs => same(refs, edge.refs)) &&
          edge.refs.every(ref => op.bodies.some(m => same(m.source.source, ref))));
      } else check(same(edge.basis, a.supervisor.facts.basis));
      const action = edge.kind === "authorize" ? edge.action : use.action;
      const target = edge.kind === "recipient" || edge.kind === "material" ? edge.recipient : grant.id;
      const origin = sameScope(who.facts.scope, source.facts.scope) ? source.facts.origin : who.facts.origin;
      const access: WorkUse = { kind: "work", action, target: workTarget(grant.space, target, grant.rev, action,
        [edge, source.use, source.facts.checkpoint], grant) };
      if (pin.permitted) {
        const request = structuredClone(launch ? who.input : a.lifecycle.input);
        delete request.delegation;
        pin.permitted = await op.hold({ ...request, checkpoint: source.facts.checkpoint, origin, access });
      }
      let live = true;
      const child: Request = {
        ...source, facts: { ...who.facts, checkpoint: source.facts.checkpoint, origin },
        materials: edge.kind === "material" && pin.permitted ? a.supervisor.materials : [],
        use: access,
        workEdge: pin,
        current: () => live && source.current(),
        async refresh() { return child.current(); },
      };
      try {
        const result = await c.execute(child, invoke);
        if (pin.kind === "material" && pin.resolved && child.current())
          op.resolved.add(digest([pin.recipient, pin.refs]));
        return result;
      } finally { live = false; }
    },
    async invocation(binding, seat, s, action, input, tx) {
      const op = cut(binding);
      const { source, admission: a, phase, executor, state } = op;
      if (op.seat !== seat || source.use.kind !== "work" || source.use.action !== action) return;
      if (executor && !same(s, executor)) return;
      if (!executor && !sameScope(s, source.facts.scope)) return;
      if (phase) {
        if (!tx || !phase.reporting || !phase.packet) return;
        if (phase.packet.type === "dispatch" && executor) {
          const { command, args } = input as { command: unknown; args: unknown[] };
          const work = executor.work;
          if (action !== "settle" || args[0] !== work.attempt ||
            !same(command, { op: digest([work, "settle"]), assignment: work.assignment, piece: work.piece, expectedRev: work.attempt }) ||
            !same(await attempts.get(tx, executor.submission), executor)) return;
        } else if (phase.packet.type === "notice") {
          const { c, key, stage } = input as { c: { op: string; assignment: string; piece: string }; key: string; stage: string };
          const { notice } = phase.packet;
          if (action !== "deliver" || !notice.message || key !== notice.message.id || c.op !== phase.key ||
            c.assignment !== phase.assignment || c.piece !== notice.event.work.piece || !["sent", "undeliverable"].includes(stage)) return;
        } else return;
      } else if (!tx && state && input && typeof input === "object" && "refusal" in input &&
          typeof input.refusal === "string" && ["start", "read", "details", "join", "events", "check", "detach"].includes(action)) {
        const slot = locate(state, input.refusal);
        if (!slot || slot.view.state !== "refused" || slot.placement || !sameScope(s, slot.owner) ||
            !same(input, { refusal: slot.view.id, assignment: state.summary.assignment })) return;
      } else if (!same(op.request, input)) {
        if (action !== "read" && action !== "events" && action !== "check" && action !== "result") return;
        if (!state || !input || typeof input !== "object" || !("assignment" in input) || "work" in input ||
          input.assignment !== state.summary.assignment || !("rev" in input) ||
          !("status" in input || "state" in input)) return;
      } else if (tx && input && typeof input === "object" && "command" in input) {
        const { op } = input.command as { op: string };
        const memo = await memos.get(tx, domain(s), s.principal, op);
        if (memo && memo.proof !== digest([identity(s), source.facts.scope.session, source.facts.checkpoint])) return;
      }
      if (tx && state && !sameScope((await heads.get(tx, state.summary.assignment))!.scope, a.supervisor.facts.scope)) return;
      const successor = a.accepted?.find(x => sameScope(x.owner.facts.scope, source.facts.scope));
      const route = successor?.route ?? (source.facts.actor === a.executor.facts.actor ? a.roster.executor : a.roster.supervisor);
      return { node: route.node, executor };
    },
    async member(binding, tx, id, request) {
      const op = cut(binding);
      const { admission: a, launch, state } = op;
      const member = actor(a, id);
      if (!member || !launch || op.source.use.kind !== "work" ||
        !["start", "admit", "deliver"].includes(op.source.use.action)) return;
      const route = member === a.executor ? a.roster.executor : a.roster.supervisor;
      if ((await tx.doc(KEYS, route.key, 0)).id !== route.conversation || !await tx.conversation(route.conversation)) return;
      const delegation = a.supervisor.input.delegation!;
      if (request && (member !== a.executor || request.existing || request.prior ||
        state && (!same(locate(state, request.work.piece!)?.placement?.executor.work, request.work) ||
          locate(state, request.work.piece!)?.view.current?.submission !== request.submission))) return;
      const status = await owners.availability(binding, tx, route.key, route.conversation);
      if (!status || !["ready", "held"].includes(status.status)) return;
      return { ...route, actor: id, scope: structuredClone(member.facts.scope), custody: structuredClone(member.facts.scope.grant),
        limits: structuredClone(delegation.limits), peer: member === a.executor && a.roster.executor.peer,
        owed: member === a.executor && a.roster.executor.owed, status: status.status, listeners: status.listeners,
        expires: Math.min(a.supervisor.input.expires, member.input.expires) };
    },
    async charge(binding, tx, member, request) {
      const op = cut(binding);
      check(!op.phase && op.source.use.kind === "work" && op.source.use.action === "start" &&
        op.launch && member.actor === op.admission.executor.facts.actor);
      return await owners.charge(binding, tx, member, request) && binding.current();
    },
    async acceptance() { return undefined; },
    async material(binding, _tx, recipient, refs, bytes) {
      const op = cut(binding);
      if (!op.launch || op.admission.executor.facts.actor !== recipient || !op.resolved.delete(digest([recipient, refs]))) return;
      const items = refs.map(ref => op.bodies.find(m => same(m.source.source, ref)));
      if (items.some(item => !item) || size(items) > bytes) return;
      return structuredClone(items as Material[]);
    },
    async speaker(binding, _tx, sender) {
      const { admission: a, launch, phase } = cut(binding);
      if (launch && phase && !phase.reporting && (phase.packet?.type === "dispatch" || phase.packet?.type === "notice") &&
        sender === a.supervisor.facts.scope.principal) return structuredClone(a.roster.supervisor.speaker);
    },
    async queue(binding, tx, node) {
      const { roster } = cut(binding).admission;
      const route = [roster.executor, roster.supervisor].find(r => r.node === node);
      if (route && (await tx.doc(KEYS, route.key, 0)).id === route.conversation) return route.conversation;
    },
  };
  async function takeUp<T>(seat: Seat, locator: AssignmentLocator, callback: (s: TrustedRunScope, use: AuthorityUse) => Promise<T>) {
    return c.admitted(async () => {
      const state = await seat.harness.commit(tx => heads.get(tx, locator.assignment), seat.own);
      check(state && state.source === locator.store && locator.action === "admit" && !locator.reporting);
      const a = await read(state.scope.user, locator.store, state.scope.grant);
      const current = await originalState(a, seat, locator.assignment);
      const executor = current?.slots.find(s => s.view.current?.submission === locator.submission)?.placement?.executor;
      const who = a.executor;
      check(executor && who.facts.actor === executor.executor && a.roster.executor.conversation === locator.conversation &&
        same(executor.grant, who.facts.scope.grant) && !a.roster.executor.peer);
      const use: WorkUse = { kind: "work", action: "admit",
        target: workTarget(a.grant.space, who.facts.actor, locator.checkpoint, "admit", locator, a.grant) };
      return enter(a, seat, current, executor.work, who, locator.checkpoint, use,
        { executor, request: locator }, s => callback(s, use));
    });
  }

  function route(binding: Binding, id: string, by?: "node"): AssignmentMember | undefined {
    const { admission: a, launch, phase } = cut(binding);
    const { supervisor, executor } = a.roster;
    const child = by ? executor.node === id : a.executor.facts.actor === id;
    const receiver = a.accepted?.find(x => (by ? x.route.node : x.owner.facts.actor) === id);
    if (receiver && launch) {
      const { owner, route } = receiver;
      return structuredClone({ ...route, parent: route.conversation, supervisor: a.supervisor.facts.scope,
        scope: owner.facts.scope, custody: owner.facts.scope.grant, limits: owner.input.delegation!.limits,
        expires: owner.input.expires, peer: false, owed: false });
    }
    if (!child && (by ? supervisor.node !== id : a.supervisor.facts.scope.principal !== id)) return;
    if (!launch && !phase?.reporting) return;
    const member = child ? a.executor : a.supervisor;
    const delegation = a.supervisor.input.delegation!;
    const { key, node, conversation } = child ? executor : supervisor;
    return structuredClone({ key, node, conversation, parent: supervisor.conversation,
      supervisor: a.supervisor.facts.scope, scope: member.facts.scope, custody: member.facts.scope.grant,
      agent: child ? delegation.recipient : member.facts.agent, run: member.facts.run, limits: delegation.limits,
      peer: child && executor.peer, owed: child && executor.owed,
      expires: Math.min(a.supervisor.input.expires, a.executor.input.expires) });
  }
  return { deps, register, accept, run, recover, recheck, takeUp, route };
}

// Only the in-process folder adapter needs Pi context for its signed journal.
// No transaction, seat or control capability is a property of the host port.
type App = ReturnType<typeof create>;
type Stock = NonNullable<ReturnType<typeof createStockWork>>;
type Local =
  | { options: import("../../durable/seat").SeatOptions }
  | { seat: Seat; writer: Writer; phase?: Phase }
  | { binding: Binding; seat?: Seat; tx?: Tx; edge?: Edge; scope?: TrustedScope };

const connected = Symbol();
class Installed implements AssignmentAuthority {
  readonly #local = new AsyncLocalStorage<Local>();
  #app?: App;
  #stock?: () => Stock;
  readonly #make: (owners: Owners) => App;
  constructor(controller: FolderController) {
    this.#make = owners => folderWork(controller, owners);
    Object.defineProperty(controller, connected, { value: () => this.#application() });
  }

  static connect(port: Installed, owners: Owners, stock: () => Stock) {
    check(!port.#app);
    port.#app = port.#make(owners);
    port.#stock = stock;
    const enter = <T>(local: Local, fn: () => Promise<T>) => port.#local.run(local, fn);
    return enter;
  }

  #application(): Application {
    check(this.#app && this.#stock);
    const { register, accept, run, recover, recheck } = this.#app;
    const stock = this.#stock();
    return { register, accept, run, recover: (keeper: FolderGrant, ref: Ref, acceptance?: Ref) => recover(keeper, ref, stock.recover, acceptance),
      recheck: (keeper: FolderGrant, ref: Ref, assignment: string) => recheck(keeper, ref, assignment, stock),
      withService: stock.withService };
  }

  #current() {
    const local = this.#local.getStore();
    check(local && this.#app);
    if ("binding" in local) check(local.binding.current());
    return { local, app: this.#app };
  }

  async writer(owner: { user: string; chat: string | undefined; session: string }, file: string) {
    const { local, app } = this.#current();
    check("options" in local && "file" in local.options && file === local.options.file);
    const result = await app.deps.writer(local.options);
    check(result && result.user === owner.user && result.chat === owner.chat && result.root === owner.session);
    return { store: result.store, retryMs: result.retryMs };
  }
  request() {
    const use = this.#app?.deps.request();
    return use?.kind === "work" ? use : undefined;
  }
  async producer<T>(locator: AssignmentLocator, run: (s: TrustedRunScope, use: AuthorityUse) => Promise<T>) {
    const { local, app } = this.#current();
    check("writer" in local && locator.store === local.writer.store);
    if (!local.phase) return app.takeUp(local.seat, locator, run);
    const { phase } = local;
    check(locator.task === phase.task && locator.checkpoint === phase.key &&
      locator.assignment === phase.assignment && locator.reporting === phase.reporting);
    let result!: T;
    await app.deps.producer(local.seat, local.writer, phase, async (s, use) => { result = await run(s, use); });
    return result;
  }
  async edge<T>(scope: TrustedScope, action: WorkAction, run: () => Promise<T>) {
    const { local, app } = this.#current();
    check("binding" in local && local.edge && sameScope(base(local.edge.scope), scope) &&
      (local.edge.kind !== "authorize" || action === local.edge.action));
    return app.deps.edge(local.binding, local.edge, run);
  }
  async invocation(scope: TrustedScope, action: WorkAction, input: unknown, writing: boolean) {
    const { local, app } = this.#current();
    check("binding" in local && local.seat && local.scope && sameScope(scope, base(local.scope)) && !!local.tx === writing);
    const result = await app.deps.invocation(local.binding, local.seat, local.scope, action, input, local.tx);
    if (result) return { node: result.node, task: result.task, control: result.control };
  }
  async member(id: string, by?: "node") {
    const { local, app } = this.#current();
    check("binding" in local);
    return app.route(local.binding, id, by);
  }
  async material(recipient: string, refs: Ref[], bytes: number) {
    const { local, app } = this.#current();
    check("binding" in local && local.tx);
    return app.deps.material(local.binding, local.tx, recipient, refs, bytes);
  }
}

export function installFolderAssignments(host: FolderHost, controller: FolderController) {
  check(host.work && !host.work.assignments);
  host.work.assignments = new Installed(controller);
}

export function connectFolderAssignments(port: AssignmentAuthority, owners: Owners, stock: () => Stock) {
  if (!(port instanceof Installed)) return;
  return Installed.connect(port, owners, stock);
}

type Application = {
  register: App["register"];
  accept: App["accept"];
  run: App["run"];
  withService: Stock["withService"];
  recover(keeper: FolderGrant, original: Ref, acceptance?: Ref): ReturnType<Stock["recover"]>;
  recheck(keeper: FolderGrant, original: Ref, assignment: string): Promise<void>;
};

export function folderAssignments(controller: FolderController) {
  const get = (controller as FolderController & { [connected]?: () => Application })[connected];
  check(get);
  return get();
}
