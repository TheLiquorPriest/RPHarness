// §5.revisions. Authenticated folder calls are scoped to one asynchronous
// operation. The host never exposes the controller, key or actor as a port.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes } from "node:crypto";
import type {
  AuthorityPort, AuthorityUse, HostUserScope, OwnerCandidate, OwnerScope, StockTraceRecord, StreamPiece,
  TrustedScope, WorkEvent, WorkLimits,
} from "../../contract";
import { commandDigest, digest, named, reference, same, sameScope } from "../../harness/authority";
import { folderProducer } from "./authority-producer";
import { journal, type Operation, participant } from "./authority-fences";
import { receiptKeys } from "./authority-receipts";
import { attachWork, type WorkRequest } from "./authority-work";
import {
  check, databases, destination, type FolderAuthorityOptions, type FolderController, type FolderEnrollment,
  type FolderGrant, type Pin, snapshot, storeFor,
} from "./authority-scope";
import type { Appender } from "./disk";
import type { FolderHost } from "./index";
import type { Site } from "./site";
import { deltasPath, tracePath } from "./trace";

function within(request: WorkLimits, maximum: WorkLimits) {
  const budget = request.budgetLimit;
  return request.lifetime === maximum.lifetime && request.rightsLimit.every(r => maximum.rightsLimit.includes(r)) &&
    Object.values(budget).every(v => Number.isFinite(v) && v >= 0) &&
    Object.entries(maximum.budgetLimit).every(([k, v]) => {
      const wanted = budget[k as keyof typeof budget];
      return wanted !== undefined && wanted <= v;
    });
}

type Request = Operation & { enrollment?: FolderEnrollment; workEdge?: WorkRequest };
type Registration = { proof: string; revoked: boolean; generation: string; retired: string[] };

// Private to the two construction sites. Neither the controller nor the
// original operation records cross this seam.
const install = Symbol();
type Attach = (receipt: NonNullable<FolderAuthorityOptions["receipt"]>,
  recover: (scope: TrustedScope, op: string, index: number) => Promise<unknown>) => { ready: Promise<void>; close(): void };
export function folderWriter(port: AuthorityPort) {
  return (port as AuthorityPort & { [install]?: Attach })[install];
}

export function attachAuthority(host: FolderHost, site: Site, appender: Appender, options: FolderAuthorityOptions) {
  check(options.key instanceof Uint8Array && options.key.length >= 32);
  const secret = Uint8Array.from(options.key);
  const records = journal(host.store, secret);
  const context = new AsyncLocalStorage<Request>();
  const active = new Set<Request>();
  const revoked = new Set<string>();
  let closed = false;
  let writing = 0;
  let pending = 0;
  let scanning = false;
  let barred = false;
  let startup: Promise<void> | undefined;
  let receipt = options.receipt;
  const shutdown = new AsyncLocalStorage<{ scope: HostUserScope; current(): boolean }>();
  const open = () => !closed && !!host.durable && !host.durable.readOnly;
  function operation(s: TrustedScope) {
    const ctx = context.getStore();
    check(ctx && ctx.current() && sameScope(s, ctx.facts.scope));
    return ctx;
  }
  const fences = participant(records, operation, open, facts => storeFor(site, host, facts.scope, facts.root));
  async function admitted<T>(fn: () => Promise<T>, mode?: "recover") {
    if (!mode && startup) await startup;
    check(open() && !barred && !writing && (!scanning || mode === "recover"));
    ++pending;
    try { return await fn(); } finally { --pending; }
  }
  async function mutate<T>(fn: () => Promise<T>) {
    if (startup) await startup;
    check(open() && !barred && !pending && !active.size);
    ++writing;
    try { return await fn(); } finally { --writing; }
  }
  const { givePrompt, turnLeft, close } = host;
  const { write } = host.files;
  host.files.write = (...args) => mutate(() => write(...args));
  host.givePrompt = (...args) => mutate(() => givePrompt(...args));
  host.turnLeft = (...args) => mutate(() => turnLeft(...args));

  async function execute<T>(ctx: Request, call: () => Promise<T>) {
    active.add(ctx);
    try {
      check(await ctx.refresh());
      return await context.run(ctx, call);
    } finally { active.delete(ctx); }
  }

  type Original = Awaited<ReturnType<typeof fences.resume>>;
  function recovery(entry: Original): Request {
    const { op, index } = entry.use.intent;
    check(entry.facts.scope.host === host.id);
    const ctx: Request = {
      facts: entry.facts, materials: [], registry: entry.registry,
      use: { kind: "recover", op, index }, original: entry.use,
      current: () => open() && active.has(ctx),
      async refresh() { return ctx.current(); },
    };
    return ctx;
  }

  async function* outstanding(user: string, scan: number, store?: string) {
    for await (const keys of receiptKeys(site, user, scan)) {
      const batch: { op: string; index: number }[] = [];
      for (const key of keys) {
        const entry = await fences.inspect(user, key, store);
        if (!entry) continue;
        const ctx = recovery(entry);
        // Older attachments rely on the inventory provider to verify Pi
        // confirmation. Without a receipt, startup must include every candidate.
        const read = receipt;
        const settled = read ? await execute(ctx, () => fences.settled(ctx, entry, read)) :
          store === undefined && !!(entry.refusal || (entry.decision && entry.decision.state !== "unresolved"));
        const { op, index } = entry.use.intent;
        if (!settled) batch.push({ op, index });
      }
      check(open());
      yield batch;
    }
  }

  async function enroll(input: FolderEnrollment, admission: Pin): Promise<FolderGrant> {
    const enrolled = await snapshot(site, host, options, input);
    const { facts } = enrolled;
    const { scope, store, basis } = facts;
    const { access, expires, user, generation, principal } = input;
    const proof = scope.grant.digest;
    const key = "authority/grants/" + digest([store, input.grant]);
    const valid = () => open() && !revoked.has(proof) && Number.isSafeInteger(expires) && host.clock.now() < expires;
    await records.change<Registration>(user, key, old => {
      check(valid() && admission.current() && (!old || (old.revoked ? !old.retired.includes(generation) : old.proof === proof)));
      return { generation, proof, revoked: false, retired: old?.retired ?? [] };
    });
    async function fresh() {
      if (!valid()) return false;
      const entry = await records.read<Registration>(user, key);
      return entry?.proof === proof && !entry.revoked && valid() && same(await snapshot(site, host, options, input), enrolled);
    }
    async function run<T>(use: AuthorityUse, call: () => Promise<T>, fields?: Pick<Request, "candidate" | "event">) {
      return admitted(async () => {
        const hold = await options.hold(structuredClone(input));
        check(hold);
        try {
          let stale = false;
          const ctx: Request = {
            ...enrolled, ...fields, use, enrollment: input,
            facts: fields?.candidate ? { ...facts, scope: Object.assign({}, facts.scope, { intent: fields.candidate.scope.intent }) } : facts,
            current() {
              try {
                if (!stale && active.has(ctx) && valid() && hold.current() &&
                  same(options.limits(structuredClone(scope)), facts.limits) &&
                  same(options.registry(structuredClone(scope)), enrolled.registry)) return true;
              } catch { /* Unknown authority cannot become current again. */ }
              stale = true;
              return false;
            },
            async refresh() {
              try { if (ctx.current() && await fresh() && ctx.current()) return true; } catch { /* Fail closed. */ }
              stale = true;
              return false;
            },
          };
          return await execute(ctx, call);
        } finally { hold.release(); }
      });
    }
    return {
      scope: structuredClone(scope), basis: structuredClone(basis), store,
      async revoke() {
        check(open() && !barred);
        revoked.add(proof);
        await records.change<Registration>(user, key, old => {
          check(old?.proof === proof);
          return old.revoked ? old : { ...old, revoked: true, retired: [...old.retired, generation] };
        });
      },
      async run(call) {
        check(access.kind !== "command" && access.kind !== "effect");
        return run(access, () => call(structuredClone(scope)));
      },
      async press(command, supplied, call) {
        const variant = structuredClone(command);
        const control = structuredClone(supplied);
        check(access.kind === "command" && access.action === variant.kind && access.op === control.op &&
          access.target.id === destination(variant, control, generation) && access.target.rev === control.expectedRev &&
          control.epoch === scope.path.epoch && control.turn === scope.turn &&
          control.attempt === scope.path.attempt && control.run === facts.run);
        const intent = { space: scope.path.space, kind: "command", id: control.op, rev: control.expectedRev, digest: digest([scope, control, variant]) };
        const owner: OwnerScope = { ...scope, intent };
        const candidate: OwnerCandidate = { scope: owner, variant, control, argsDigest: commandDigest({ scope: owner, variant, control }) };
        return run(access, async () => {
          const ctx = operation(owner);
          await records.change<string>(user, "authority/commands/" + digest([scope.host, user, scope.chat ?? null, scope.path.space, principal, control.op]), old => {
            check(ctx.current() && (old === undefined || old === candidate.argsDigest));
            return candidate.argsDigest;
          });
          check(await ctx.refresh());
          return call(structuredClone(candidate));
        }, { candidate });
      },
      async effect(value, call) {
        const intent = structuredClone(value);
        check(access.kind === "effect" && intent.actor === principal && same(intent.origin, facts.origin) && same(intent.basis, basis) &&
          intent.target === access.target && intent.op === access.op && intent.index === access.index && intent.argsDigest === access.argsDigest &&
          intent.kind === access.action && enrolled.registry.actions.includes(access.action));
        return run({ kind: "effect", action: access.action, bindingRev: access.bindingRev, intent, local: true }, async () => {
          await fences.begin(operation(scope));
          return call(structuredClone(scope));
        });
      },
      async publish(value, call) {
        const event = structuredClone(value);
        check(access.kind === "evidence" && (access.action === "record" || access.action === "publish") &&
          access.target.id === event.id && access.target.rev === event.rev && access.target.digest === digest(event));
        return run(access, () => call(structuredClone(scope)), { event });
      },
      async barrier(observe) {
        if (startup) await startup;
        check(!barred && !pending && !writing && !active.size && !input.agent && valid());
        barred = true;
        let pin: Pin | undefined;
        let authenticated: Pin | undefined;
        let observing = true;
        try {
          authenticated = await options.hold(structuredClone(input));
          check(authenticated && authenticated.current() && await fresh());
          await host.trace.flush();
          for await (const batch of outstanding(user, facts.limits.scan)) check(!batch.length);
          const files = await databases(site, user);
          pin = await options.inventory(user, [...files]);
          check(pin && same(files, await databases(site, user)) && await fresh());
          const blocked = pin;
          const owner = { host: host.id, user, generation, principal, grant: scope.grant };
          const actor = authenticated;
          const current = () => observing && valid() && actor.current() && blocked.current();
          check(current());
          return await shutdown.run({ scope: owner, current }, () => observe(structuredClone(owner)));
        } finally {
          observing = false;
          try { pin?.release(); } finally {
            try { authenticated?.release(); } finally { barred = false; }
          }
        }
      },
    };
  }

  const controller: FolderController = {
    enroll(value) {
      const input = structuredClone(value);
      return admitted(async () => {
        const pin = await options.hold(structuredClone(input));
        check(pin);
        try {
          check(pin.current());
          return await enroll(input, pin);
        } finally { pin.release(); }
      });
    },
    async *pending(user, store, scan) {
      site.serves({ user });
      check(open() && named(store) && !barred && !writing && !pending && !active.size);
      scanning = true;
      ++pending;
      try { yield* outstanding(user, scan, store); } finally { --pending; scanning = false; }
    },
    recover(user, store, op, index, apply) {
      return admitted(async () => {
        site.serves({ user });
        const entry = await fences.resume(user, store, op, index);
        const ctx = recovery(entry);
        return execute(ctx, async () => {
          ctx.decision = await fences.verify(ctx, entry);
          check(ctx.current());
          return apply(structuredClone(entry.facts.scope));
        });
      }, "recover");
    },
    disconnect() {
      closed = true;
      fences.close();
      secret.fill(0);
    },
  };
  host.close = async () => { controller.disconnect(); await close(); };
  host.authority = {
    producer: folderProducer(() => context.getStore(), (ctx, run) => context.run(ctx, run), ctx => open() && active.has(ctx)),
    async acquire() {
      const ctx = context.getStore();
      if (!ctx || !await ctx.refresh()) return;
      const { facts, use } = ctx;
      // Recovery has no reader. Never derive a usable store signing key.
      const cursorKey = use.kind === "recover" ? randomBytes(32) :
        createHmac("sha256", secret).update(digest(["cursor", facts.store, facts.scope.user])).digest();
      let released = false;
      const current = () => !released && ctx.current();
      return {
        ...structuredClone(facts), use: structuredClone(use), cursorKey, current,
        release() { released = true; cursorKey.fill(0); },
        held({ pinned: proofs, ...fence }) {
          if (!current() || !ctx.pin) return false;
          const { pinned, ...expected } = ctx.pin;
          return same(fence, expected) && pinned.every(ref => proofs.some(proof => same(proof, ref)));
        },
        confirmed(intent, receipt) {
          return current() && ctx.decision?.state === "committed" && same(ctx.decision.receipt, receipt) &&
            same(ctx.original?.intent ?? (use.kind === "effect" ? use.intent : null), intent);
        },
      };
    },
    inventory(scope) {
      if (closed) return "closed";
      const barrier = shutdown.getStore();
      if (!open() || !barrier || !same(scope, barrier.scope)) return "forbidden";
      return barrier.current() ? "ready" : "stale";
    },
  };
  const attach: Attach = (read, recover) => {
    check(open() && !startup && !pending && !active.size && !writing && !barred);
    receipt = read;
    startup = (async () => {
      for (const user of site.users) {
        // Discovery has no caller to supply a bound. Read one signed record
        // at a time, then use the original producer's bound for that store.
        const seen = new Set<string>();
        for await (const keys of receiptKeys(site, user, 1)) {
          for (const key of keys) {
            const entry = await fences.inspect(user, key);
            check(entry);
            const { store, limits } = entry.facts;
            if (seen.has(store)) continue;
            seen.add(store);
            for await (const batch of controller.pending(user, store, limits.scan)) {
              for (const { op, index } of batch) {
                try { await controller.recover(user, store, op, index, s => recover(s, op, index)); }
                catch { /* Undecided or unreachable. The original still blocks the barrier. */ }
              }
            }
          }
        }
      }
    })();
    return { ready: startup, close: controller.disconnect };
  };
  Object.defineProperty(host.authority, install, { value: attach });
  host.owner = {
    async authorize(candidate, phase) {
      try {
        const ctx = operation(candidate.scope);
        if (!ctx.candidate || (phase !== "admission" && (phase !== "effect" || !ctx.admitted)) ||
          !await ctx.refresh() || !same(ctx.candidate, candidate) || !sameScope(ctx.candidate.scope, candidate.scope)) return false;
        ctx.admitted = true;
        return true;
      } catch { return false; }
    },
  };
  host.contracts = fences.port;
  // File polling carries only an id and answer. Paired approvals go through
  // press with the full ApprovalTarget and the existing decisions API.
  host.answering = () => { check(false); };
  const { permission, asked, settled } = host.approvals!;
  host.approvals = { permission, asked, settled };
  attachPorts(host, site, appender, operation, records, () => context.getStore());
  attachWork(controller, {
    host, site, records, options, admitted, execute, open, operation,
    async registered(input, proof, store) {
      const key = "authority/grants/" + digest([store, input.grant]);
      const entry = await records.read<Registration>(input.user, key);
      check(entry);
      return !entry.revoked && entry.proof === proof && entry.generation === input.generation && !revoked.has(proof);
    },
    valid: proof => open() && !revoked.has(proof),
  });
  options.connect(controller);
}

function attachPorts(host: FolderHost, site: Site, appender: Appender, operation: (s: TrustedScope) => Request,
  records: ReturnType<typeof journal>, traceContext: () => Request | undefined) {
  async function record(scope: TrustedScope, event: WorkEvent) {
    const ctx = operation(scope);
    const { facts } = ctx;
    const { id, seq, generation, sourceStore } = event;
    check(ctx.event && await ctx.refresh() && same(ctx.event, event) && sourceStore === facts.store &&
      generation === scope.generation && same(event.scope, scope.path) && same(event.work, facts.origin) &&
      named(id) && /^(0|[1-9][0-9]*)$/.test(seq) && event.audience.includes(scope.principal) &&
      (!event.payloadRef || reference(event.payloadRef, scope.path.space)));
    let duplicate = false;
    await records.change<WorkEvent>(scope.user, "authority/events/" + digest([sourceStore, generation, id]), prior => {
      check(ctx.current() && (!prior || same(prior, ctx.event)));
      duplicate = !!prior;
      return ctx.event!;
    });
    return { generation, sourceStore, id, seq, status: duplicate ? "duplicate" as const : "recorded" as const };
  }
  host.evidence = {
    async resolve(scope, refs, recipient) {
      try {
        const ctx = operation(scope);
        check(ctx.use.kind !== "recover" && refs.length <= ctx.facts.limits.scan && await ctx.refresh());
        if (ctx.workEdge) check(ctx.workEdge.permitted && ctx.workEdge.kind === "material" &&
          ctx.workEdge.recipient === recipient && same(ctx.workEdge.refs, refs));
        else check(recipient === ctx.facts.actor);
        const sources = refs.map(ref => ctx.materials.find(m => same(m.source, ref)));
        if (sources.some(m => !m)) return { status: "missing" };
        if (ctx.workEdge) ctx.workEdge.resolved = true;
        return { status: "resolved", sources: structuredClone(sources.map(m => m!)) };
      } catch { return { status: "forbidden" }; }
    },
    async validate(scope, basis) {
      try {
        const ctx = operation(scope);
        check(ctx.use.kind !== "recover" && (!ctx.workEdge || ctx.workEdge.permitted && ctx.workEdge.kind === "basis") &&
          await ctx.refresh() && same(basis, ctx.facts.basis) && sameScope(scope, ctx.facts.scope));
        return { status: "current" };
      } catch { return { status: "forbidden", cause: "forbidden" }; }
    },
    async publish(scope, event) {
      const { use } = operation(scope);
      check(use.kind === "evidence" && use.action === "publish");
      return record(scope, event);
    },
  };
  host.work = {
    async authorize(scope, edge, action, limits) {
      try {
        const ctx = operation(scope);
        if (ctx.workEdge) {
          const pin = ctx.workEdge;
          check(pin.permitted && pin.kind === "authorize" && pin.action === action && same(pin.edge, edge) &&
            within(limits, pin.limits) && await ctx.refresh());
          return { allowed: true, grant: structuredClone(pin.grant), limits: structuredClone(limits) };
        }
        const grant = ctx.enrollment?.delegation;
        check(grant && await ctx.refresh() && ctx.use.kind === "work" && ctx.use.action === action &&
          ctx.use.target.id === edge.target && same(edge.origin, ctx.facts.origin) && same(edge.basis, ctx.facts.basis) &&
          (edge.recipient === undefined || edge.recipient === grant.recipient.id || edge.recipient === ctx.facts.actor) &&
          same(edge.submission ?? null, grant.submission ?? null) && within(limits, grant.limits));
        return { allowed: true, grant: structuredClone(ctx.facts.scope.grant), limits: structuredClone(limits) };
      } catch { return { allowed: false, reason: "forbidden" }; }
    },
    async resolveRecipient(scope, ref) {
      try {
        const ctx = operation(scope);
        if (ctx.workEdge) {
          const pin = ctx.workEdge;
          check(pin.permitted && pin.kind === "recipient" && pin.recipient === ref && named(pin.generation) && await ctx.refresh());
          return { resolved: true, recipient: ref, generation: pin.generation, agent: structuredClone(pin.agent) };
        }
        const grant = ctx.enrollment?.delegation;
        check(ctx.use.kind === "work" && grant && await ctx.refresh());
        if (ref === ctx.facts.actor) {
          return { resolved: true, recipient: ref, generation: ctx.facts.scope.generation, agent: structuredClone(ctx.facts.agent) };
        }
        check(grant.recipient.id === ref);
        return { resolved: true, recipient: ref, generation: grant.generation, agent: structuredClone(grant.recipient) };
      } catch { return { resolved: false, reason: "forbidden" }; }
    },
    checkBasis: host.evidence.validate,
    async record(scope, event) {
      const { use } = operation(scope);
      check(use.kind === "evidence" && use.action === "record");
      return record(scope, event);
    },
  };
  function accepts(record: StockTraceRecord | StreamPiece) {
    try {
      const ctx = traceContext();
      if (!ctx?.current() || ctx.use.kind === "recover") return false;
      const { scope, run, agent } = ctx.facts;
      const { user, chat, session, turn } = scope;
      return record.run === run && same(record.path, scope.path) && record.generation === scope.generation &&
        same(record.scope, { user, chat, session, turn }) && ("event" in record
          ? same(record.agent ?? null, agent ?? null) && (!record.work || same(record.work, ctx.facts.origin))
          : !!agent && agent.id === record.agent && agent.key === record.key);
    } catch { return false; }
  }
  host.trace.record = record => {
    if (!accepts(record)) return;
    // This sink is the host's index. Full bodies, arguments and nested tool
    // results remain on the authenticated Pi reader, never in the host log.
    const { scope, run, seq, at, path, generation, attempt, revision, event } = record;
    const item = event.kind === "tool_started" || event.kind === "tool_update" || event.kind === "tool_ended"
      ? { kind: event.kind, callId: event.callId, invocation: event.invocation,
        ...(event.kind === "tool_ended" && { resultRef: event.resultRef?.id ?? null }) }
      : { kind: event.kind };
    appender.line(tracePath(site, scope), { scope, run, seq, at, path, generation, attempt, revision,
      agent: record.agent?.id, event: item });
  };
  host.trace.stream = piece => {
    if (!accepts(piece)) return;
    const { scope, run, agent, at, path, generation, attempt, call, key, fromSeq, toSeq, text, textAt, thinking, thinkingAt } = piece;
    appender.line(deltasPath(site, scope, run), { scope, run, agent, at, path, generation, attempt, call, key,
      fromSeq, toSeq, text, textAt, thinking, thinkingAt });
  };
}
