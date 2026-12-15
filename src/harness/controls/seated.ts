// The owner addresses a particular seated runner. Pi owns every attempt,
// including the retry wake, threshold compaction and the final request cut.
import type { Draft } from "@earendil-works/chord/delta";
import type { EntryId, GenerationCheckpoint, JsonObject, Tx } from "@earendil-works/pi-durable";
import type { RunOnChange, TrustedScope } from "../../contract";
import { generationPin, type GenerationPin, type RequestGate, type RequestPin, type RetryDelay } from "../../durable/retry";
import type { Holds } from "../../jobs/hold";
import type { Choice } from "./commands";
import { digest, execution, named, scopeOf, validScope } from "./identity";
import type { ControlActor, ControlPorts } from "./ports";

export function bindingKey(scope: TrustedScope, run: string, agent: string) {
  return digest([execution(scope), scope.principal, scope.grant, run, agent]);
}

type RetryProof = { pi: RetryDelay; op: string; event: string };
interface Records {
  retry(tx: Tx, scope: TrustedScope, run: string, agent: string, pin: RetryProof): Promise<() => boolean>;
  doc(tx: Tx, scope: TrustedScope, run: string, agent: string): Promise<Draft<JsonObject>>;
  read(tx: Tx, scope: TrustedScope, run: string, agent: string, ports: ControlPorts):
    Promise<{ choice: Choice; first: boolean; current(): boolean } | undefined>;
  confirm(tx: Tx, choice: Choice): Promise<void>;
}

function sameTask(a: RequestPin, b: RequestPin) {
  return a.conversationId === b.conversationId && a.taskId === b.taskId && a.submissionId === b.submissionId;
}

/** Pi hands the same placed inputs to a new generation after a tool
 * round. A failed, replaced or merely similar submission is not a handoff. */
async function nextRequest(tx: Tx, from: GenerationPin, to: RequestPin) {
  if (sameTask(from, to)) {
    return to.attempt === from.attempt + 1 || (from.phase === "prepare" && to.attempt === from.attempt);
  }
  if (from.phase === "retry" || from.conversationId !== to.conversationId ||
    from.submissionId !== to.submissionId || to.attempt !== 1) return false;
  const prior = await tx.task(from.taskId);
  return prior?.conversationId === from.conversationId && prior.state.status === "terminal" && prior.state.outcome.status === "completed";
}

function requireCut(ok: unknown): asserts ok {
  if (!ok) throw new Error("request_lost");
}

export function bindActor(actor: ControlActor, owner: object, ports: ControlPorts, holds: Holds, closing: () => boolean,
  active: () => boolean, track: <T>(promise: Promise<T>) => Promise<T>, records: Records) {
  const { seat, runner, trace } = actor;
  const { agent, conversation } = runner;
  requireCut(conversation !== undefined);
  const { run } = trace;
  const scope = scopeOf(actor.scope);
  const pin = ports.activation(scope);
  requireCut(validScope(scope) && pin && named(pin.lifetime) && !pin.signal.aborted && !closing()
    && trace.scope.user === scope.user && trace.scope.chat === scope.chat);
  const binding = bindingKey(scope, run, agent.id);
  const docOf = (tx: Tx) => records.doc(tx, scope, run, agent.id);
  const read = (tx: Tx) => records.read(tx, scope, run, agent.id, ports);
  let released = false;
  let reserved = false;
  let floor: EntryId | undefined;
  let saved = Promise.resolve();
  function resolve(on: Required<RunOnChange>) {
    const selected = actor.resolve({ ...on });
    if (!selected || !selected.current()) return;
    const { route } = selected;
    if (route.connection !== on.connection || route.model.id !== on.model || route.thinkingLevel !== on.effort ||
      typeof route.streamFn !== "function") return;
    return selected;
  }
  const gate: RequestGate = {
    owner, binding,
    current() {
      const next = ports.activation(scope);
      return !released && actor.current?.() !== false && active() && !closing() && !pin.signal.aborted && next?.signal === pin.signal && next.lifetime === pin.lifetime;
    },
    held() {
      const hold = holds.of(run);
      return hold.held || !!holds.boundReasons(run)?.length || !!hold.agent?.(agent, trace.scope)?.held ||
        !!trace.hold?.held || !!trace.hold?.agent?.(agent, trace.scope)?.held;
    },
    supports: on => !!resolve(on),
    reserved: () => reserved,
    settled: () => saved,
    floor: () => floor,
    async prepare(tx, request, claimed) {
      reserved = false;
      const actual = await generationPin(tx, conversation);
      requireCut(actual?.phase === "prepare" && sameTask(actual, request) && actual.attempt === request.attempt && claimed());
      const doc = await docOf(tx);
      const retry = doc.retry ? JSON.parse(JSON.stringify(doc.retry)) as RetryProof : undefined;
      const again = retry && sameTask(retry.pi, request) && request.attempt === retry.pi.attempt + 1;
      const allowed = again ? await records.retry(tx, scope, run, agent.id, retry) : () => true;
      const selected = await read(tx);
      const choice = selected?.choice;
      const first = selected?.first;
      const on = choice?.on;
      const target = on && resolve(on);
      const route = target?.route;
      if (choice) {
        requireCut(choice.pi && (!first || await nextRequest(tx, choice.pi, request))
          && route && route.model.id === choice.on.model && selected.current());
      }
      const handoff = runner.requestRoute(trace, route);
      requireCut(handoff);
      // The cut precedes Pi's model lookup. A later press can affect only
      // another request, never rewrite an already selected checkpoint.
      reserved = !!choice;
      const reset = doc.reset as unknown as { task: number; cutoff: EntryId } | undefined;
      floor = reset?.task === request.taskId ? reset.cutoff : undefined;
      let cutoff: EntryId | undefined;
      let verified: (() => boolean) | undefined;
      return {
        current: () => allowed() && (!selected || selected.current()) && (!target || target.current()),
        ...(route && on ? { on: { model: route.model, thinkingLevel: on.effort } } : {}),
        async verify(tx) {
          const actual = await generationPin(tx, conversation);
          const checkpoint = (await tx.task(request.taskId))?.state.checkpoint as GenerationCheckpoint;
          requireCut(actual?.phase === "request" && sameTask(actual, request) && actual.attempt === request.attempt
            && checkpoint.phase === "request");
          cutoff = checkpoint.cutoff;
          const granted = again ? await records.retry(tx, scope, run, agent.id, retry) : () => true;
          if (choice && route) {
            const latest = await read(tx);
            requireCut(latest && latest.first === first && digest(latest.choice) === digest(choice)
              && checkpoint.model.provider === route.model.provider && checkpoint.model.modelId === route.model.id
              && checkpoint.thinkingLevel === choice.on.effort);
            verified = () => claimed() && latest.current() && granted() && target?.current() === true;
          } else verified = () => claimed() && granted();
          requireCut(verified());
        },
        start() {
          requireCut(verified && verified() && cutoff);
          if (!on && !again) return;
          requireCut(handoff.activate(first === true, verified, call => {
            // A request refused by the runner's own limits emits no start.
            // Only the actual call proves use, even when it later fails.
            if (!first && !again) {
              reserved = false;
              return;
            }
            if (first && handoff.changed) floor = cutoff;
            saved = track(seat.harness.commit(async tx => {
              const doc = await docOf(tx);
              if (again && doc.retry && digest(doc.retry) === digest(retry)) delete doc.retry;
              if (first && choice) {
                requireCut(!doc.used && digest(doc.choice) === digest(choice));
                await records.confirm(tx, choice);
                doc.used = true;
                if (handoff.changed) doc.reset = { task: request.taskId, cutoff: cutoff! };
              }
            }, seat.own).then(() => {
              reserved = false;
              if (again && allowed()) actor.event({ kind: "tried_again", how: "now", call });
              if (first && on && selected.current()) actor.event({ kind: "runs_on", call, ...on });
            }));
          }));
        },
      };
    },
  };
  const detach = seat.bindRequests(conversation, run, agent, trace.scope, gate);
  return () => {
    detach();
    released = true;
  };
}
