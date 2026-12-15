// §5.delegation. Private producer attachment for the turn and job registries.
// A tool compares its effective call with host-held facts, never selects a
// principal, writer, session, mandate or underlying material by reference.
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { AgentOperation, AuthorityUse, Environment, JsonValue, Ref, ToolAdmission, TrustedRunScope,
  WorkAction, WorkLimits } from "../contract";
import type { ProducerPort } from "../contract/producer";
import type { TeamDeps } from "../agents/team";
import type { Seat } from "../durable/seat";
import { digest, key } from "../evidence/storage";
import type { Guidance } from "../files/api";
import { linesOf } from "../tools/base/deps";
import type { ToolText } from "../tools/kit";
import { detachParkedWork, parkedWork, WORK_ANSWERS, workTools, type WorkCall } from "../tools/work";
import type { ScopedWorkTools } from "../tools/work/binding";
import { sectionOf } from "../tools/work/inputs";
import { heads, joins } from "../work/records";
import { custody } from "./stock-producer";
import { named, reference, same, sameScope } from "./authority";
import type { StockEvidence } from "./stock-evidence";
import type { mountStockWork } from "./stock-work-mount";
import { authenticate, handles, requireProof, type workDestination } from "./stock-work-proof";

type WorkUse = Extract<AuthorityUse, { kind: "work" }>;
interface WorkToolGrant {
  use: WorkUse;
  role: AgentOperation;
  access: { kind: "observe" | "supervise" | "continuation" } | { kind: "control"; intent: Ref };
  permits(phase: "admit" | "write" | "return"): boolean;
  steer?: { recipient: string; body: Ref };
  answer?: { question: Ref; choice: Ref };
  transfer?: { recipient: string; limits: WorkLimits & { acceptance: Ref } };
  cut?: Ref;
}
export interface WorkToolFacet {
  enter<T>(input: { name: string; args: JsonValue; admission: ToolAdmission; task: number; callId: string },
    run: (grant: WorkToolGrant) => Promise<T>): Promise<T>;
  cleanup<T>(input: { task: number; callId: string; invocation: string; op: string; assignment: string; join: string },
    run: (pin: { scope: TrustedRunScope; use: WorkUse; op: string }) => Promise<T>): Promise<T>;
}

function method(call: WorkCall): WorkAction {
  switch (call.name) {
    case "work_list": return "list";
    case "work_result": return "result";
    case "work_read": {
      const s = sectionOf(call.args);
      return s === "pieces" ? "read" : typeof s === "string" ? s : "details";
    }
    case "work_wait": return "join";
    case "work_watch": return call.args.mode === "unsubscribe" ? "unsubscribe" : "subscribe";
    case "work_detach": return "detach";
    case "work_answer": return "answer";
    case "work_steer": return "steer";
    case "work_cancel": return "cancel";
    case "work_resume": return "resume";
    case "work_retry": return "retry";
    case "work_transfer": return "transfer";
  }
}

type Holding = () => Seat | undefined;
type Active = Parameters<Parameters<StockEvidence["record"]>[2]>[0];
export type StockWorkTools = ReturnType<typeof mountWorkTools>;

export function mountWorkTools(env: Environment, assignments: ReturnType<typeof mountStockWork>, evidence: StockEvidence | undefined,
  destination: ReturnType<typeof workDestination>) {
  const owner: (ProducerPort & { workTools?: WorkToolFacet }) | undefined = env.authority?.producer;
  const facet = owner?.workTools;
  if (facet === undefined) return;
  const port = env.work?.assignments;
  requireProof(owner && facet && typeof facet.enter === "function" && typeof facet.cleanup === "function" &&
    assignments && port && evidence);
  const live = () => env.authority?.producer === owner && owner.workTools === facet && env.work?.assignments === port;
  const recording = async <T>(expected: TrustedRunScope | undefined, holding: Holding, run: (a: Active, role: AgentOperation) => Promise<T>) => {
    const record = owner.record();
    requireProof(live() && record);
    const stamp = key(record);
    const held = await env.authority?.acquire();
    requireProof(held);
    try {
      const { scope, use } = held;
      requireProof(held.current() && (!expected || sameScope(scope, expected)) && use.kind === "evidence" && use.action === "record");
      const result = await evidence.record(scope, use.target, async active => {
        requireProof(active.seat === holding() && active.binding.current() && custody(held) === custody(active.binding.lease) &&
          stamp === key(owner.record()));
        return run(active, record.role);
      });
      requireProof(live() && held.current() && stamp === key(owner.record()));
      return result;
    } finally { held.release(); }
  };

  const tools = (guidance: Guidance, texts: ReadonlyMap<string, ToolText>, holding: Holding) => {
    const within: ScopedWorkTools["within"] = async (call, run) => {
      const { task, callId, name, args, admission } = call;
      const { scope, invocation, op } = admission;
      const action = method(call);
      requireProof(task && live());
      const id = { task, callId, invocation, op };
      const input = { name, args, task, callId, admission };
      let entered = false;
      return recording(scope, holding, async (active, role) => {
        let answer: { value: Awaited<ReturnType<typeof run>> } | undefined;
        await facet.enter(structuredClone(input), async grant => {
          requireProof(!entered && grant.role === role && grant.use.kind === "work" && grant.use.action === action);
          entered = true;
          const { permits, ...given } = grant;
          const facts = structuredClone(given);
          const stamp = key(facts);
          const { target } = facts.use;
          const { access } = facts;
          requireProof(["supervise", "observe", "continuation", "control"].includes(access.kind) &&
            (access.kind !== "control" || reference(access.intent, scope.path.space) &&
              admission.approvals.some(approval => same(approval, access.intent))) &&
            (!("assignment" in args) || args.assignment === target.id) && (!("rev" in args) || !args.rev || args.rev === target.rev));
          const value = await assignments.withService(scope, action, async operation => {
            const { binding, seat } = operation;
            const { lease } = binding;
            const original = active.binding.lease;
            const codec = handles(lease);
            const { rows, scan, bytes, inputBytes } = lease.limits;
            const limits = { rows, scan, bytes, inputBytes };
            requireProof(seat === active.seat && same(lease.use, facts.use) && original.root === lease.root &&
              original.store === lease.store && same(original.agent, lease.agent) && original.actor === lease.actor &&
              original.run === lease.run && same(original.origin, lease.origin) && same(original.basis, lease.basis) &&
              Object.entries(limits).every(([k, n]) => n <= original.limits[k as keyof typeof limits]));
            if (call.name === "work_result") {
              const value = codec.open(call.args.result);
              requireProof(value?.kind === "result" && same(value.target.result, target));
            }
            const check = (phase: Parameters<typeof permits>[0]) => {
              const { permits: current, ...now } = grant;
              requireProof(live() && active.binding.current() && binding.current() && holding() === seat &&
                current === permits && stamp === key(now) && grant.permits(phase) === true && !call.signal.aborted);
            };
            const verify = async (tx: Tx) => {
              const writer = active.service.transaction(scope, tx);
              await authenticate(tx, writer, original, id, action, target, call);
            };
            const bound = operation.bind(call, {
              ...codec,
              async authorize(phase, tx) {
                check(phase);
                if (tx) await verify(tx);
                else await seat.harness.commit(verify, seat.own);
                const proof = await port.invocation(structuredClone(scope), action, structuredClone(input), !!tx);
                requireProof(proof && named(proof.node) && proof.task === task && !!proof.control === (access.kind === "control"));
                check(phase);
                return { ...access, ...(name === "work_wait" && { waiter: { task, checkpoint: invocation } }) };
              },
              async record(tx, receipt) {
                check("write");
                // Pi forbids table reads after the first task enqueue. The task was
                // checked above in this transaction. Only session documents follow.
                const writer = active.service.transaction(scope, tx);
                const result = await destination.record(tx, writer, active.binding, admission, target, receipt);
                check("write");
                return result;
              },
              async inspect(_kind, piece, ref, remaining) {
                if (piece.assignment !== target.id || !reference(ref, scope.path.space)) return;
                const cap = Math.min(bytes, remaining, lease.limits.preview);
                const material = await env.evidence?.resolve(structuredClone(scope), [structuredClone(ref)], scope.principal);
                if (material?.status !== "resolved" || material.sources.length !== 1) return;
                const found = await port.material(scope.principal, [structuredClone(ref)], cap);
                if (found?.length !== 1) return;
                const { text, source } = found[0];
                const length = Buffer.byteLength(text);
                if (length > cap || !same(material.sources[0], source) || !same(source.source, ref) || digest(text) !== ref.digest ||
                  !Number.isSafeInteger(source.size) || source.size < 1 ||
                  source.unit === "bytes" && source.size !== length || source.unit === "utf16" && source.size !== text.length) return;
                return { text, source: structuredClone(source) };
              },
              async steer() {
                const item = facts.steer;
                if (call.name === "work_steer" && item && named(item.recipient) &&
                  reference(item.body, scope.path.space) && item.body.digest === digest(call.args.text)) return structuredClone(item);
              },
              async answer(_, question) {
                const item = facts.answer;
                if (call.name === "work_answer" && item && same(item.question, question) &&
                  reference(item.choice, scope.path.space) && item.choice.digest === digest(call.args.text)) return structuredClone(item.choice);
              },
              // The mounted assignment service has no acceptance verifier yet.
              async transfer() { return; },
              async cut() {
                const cut = facts.cut;
                if (call.name === "work_resume" && cut && reference(cut, scope.path.space) && call.args.cut === cut.id)
                  return structuredClone(cut);
              },
            });
            requireProof(bound);
            const answer = await run(bound, limits);
            check("return");
            return answer;
          });
          answer = { value };
        });
        requireProof(answer);
        return answer.value;
      });
    };
    return workTools({ texts, within, host: env.id, joined: assignments.joined, refusal: assignments.refusal,
      words: agent => linesOf(guidance.as(agent.definition), WORK_ANSWERS) });
  };

  const cleanup = (holding: Holding): NonNullable<TeamDeps["cancelWork"]> => (options, loop) => {
    const expected = structuredClone({ agent: options.agent, session: options.session, role: options.operation, conversation: loop.conversation });
    const capture = owner.capture();
    return async (callId: string, task: TaskId, value: JsonValue | undefined) => {
      const saved = parkedWork(task, value);
      requireProof(saved && capture && live());
      const { proof: _, ...id } = saved;
      const input = { ...id, callId };
      let entered = false;
      await capture(async () => {
        await recording(undefined, holding, (active, role) => facet.cleanup(structuredClone(input), async pin => {
          const { scope } = active.binding.lease;
          requireProof(expected.role === role && expected.session === owner.record()?.session &&
            same(expected.agent, active.binding.lease.agent) && expected.conversation !== undefined &&
            !entered && sameScope(pin.scope, scope) && named(pin.op) && pin.op !== saved.op &&
            pin.use.kind === "work" && pin.use.action === "detach" && pin.use.target.id === saved.assignment);
          entered = true;
          await assignments.withService(scope, "detach", async operation => {
            const { seat, binding, service } = operation;
            const { lease } = binding;
            const producer = active.binding.lease;
            requireProof(seat === active.seat && same(lease.use, pin.use) && lease.checkpoint === saved.invocation &&
              lease.root === producer.root && lease.store === producer.store && lease.actor === producer.actor &&
              lease.run === producer.run && same(lease.agent, producer.agent) && same(lease.origin, producer.origin) &&
              same(lease.basis, producer.basis));
            await seat.harness.commit(async tx => {
              const writer = active.service.transaction(scope, tx);
              const original = await writer.operation(saved.op);
              const target = original?.targets[0]?.target;
              requireProof(target?.id === saved.assignment && same(target, pin.use.target));
              const { row, cp } = await authenticate(tx, writer, producer, input, "join", target);
              requireProof(row.fact.conversation === expected.conversation && cp.arguments.assignment === saved.assignment && cp.arguments.rev === target.rev &&
                (cp.phase === "parked" || cp.checkpoint !== undefined ? same(cp.checkpoint, value) : cp.phase === "execute") &&
                row.parked && "checkpoint" in row.parked && row.parked.checkpoint === key(value) &&
                same(row.parked.signals, [key(assignments.joined.name, saved.join)]));
              const item = await joins.get(tx, saved.assignment, saved.join);
              requireProof(item && item.caller.tool === task && item.join.checkpoint === saved.invocation &&
                item.join.generation === scope.generation && same(item.scope, scope));
              const head = await heads.get(tx, saved.assignment);
              requireProof(head && head.source === lease.store);
              const result = await detachParkedWork(tx, task, value, async () => ({
                scope, op: pin.op, service, open: handles(lease).open, expectedRev: head.summary.rev,
              }));
              requireProof((result ? result.ok : item.join.state !== "waiting") && live() && holding() === seat && active.binding.current() && binding.current());
            }, seat.own);
          });
        }));
      });
      requireProof(entered);
    };
  };

  return { tools, cleanup };
}
