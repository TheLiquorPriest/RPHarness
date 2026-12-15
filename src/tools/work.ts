// §5.delegation, §6.8. Discoverable supervision for the turn and job registries.
// Pi validates the declarations and runs each direct or nested tool on its task.
// Scope, evidence, operation identity and custody come from trusted registration.
import { equal } from "@earendil-works/pi-schema";
import type { JsonObject, JsonValue, SourceMaterial } from "../contract";
import type { LoopToolCtx, LoopToolResult } from "../loop/types";
import { answer, argumentsOf, type OwnTool } from "./kit";
import { schema } from "./work/data";
import { causeOf, Forbidden, isRead, Unavailable, verify, type Bound, type ScopedWorkTools, type WorkCall, type WorkToolDeps } from "./work/binding";
import { definitions, Invalid, type Request } from "./work/inputs";
import { list, range, read } from "./work/read";
import { write, type Answer } from "./work/write";

export type { Access, Continuation, Handle, WorkBinding, WorkCall, WorkService, WorkToolDeps } from "./work/binding";
export { detachParkedWork, parkedWork } from "./work/write";

export const WORK_TOOLS = definitions.map(d => d.name);
export const WORK_ANSWERS = "work-answers";

function invocation(deps: WorkToolDeps | ScopedWorkTools, request: Request, ctx: LoopToolCtx): WorkCall {
  const { admission, pi, agent, callId, run, signal } = ctx;
  if (!admission) throw new Forbidden();
  const { scope, work, basis, op, invocation } = admission;
  const parent = pi?.api.parent;
  if (!invocation || !op || !work?.assignment || !work.attempt || !scope?.generation || !scope.principal ||
    !scope.grant?.digest || !scope.path?.space || !scope.path.branch || !scope.path.epoch ||
    !Object.hasOwn(scope, "chat") || scope.host !== deps.host || scope.user !== ctx.scope.user ||
    scope.chat !== ctx.scope.chat || scope.session !== ctx.scope.session || scope.turn !== ctx.scope.turn ||
    !equal(scope.path, basis.scope) || (work.run !== undefined && work.run !== run) ||
    (work.session !== undefined && work.session !== scope.session) || work.job !== agent.job ||
    (!!parent !== !!admission.parent) || (parent && parent.key !== "found" && !ctx.scriptMay?.(request.name)) ||
    (!isRead(request.name) && !pi)) throw new Forbidden();
  if (parent?.key === "found" && callId !== parent.callId) throw new Forbidden();
  return { ...request, agent, admission, run, callId: pi?.api.callId ?? callId, signal, task: pi?.api.taskId, parent, resuming: !!pi?.api.wake };
}

async function execute(b: Bound, ctx: LoopToolCtx, sources: SourceMaterial[]): Promise<Answer | Pick<LoopToolResult, "park">> {
  await verify(b, "admit");
  const { name, args } = b.call;
  switch (name) {
    case "work_list": return { key: "page", data: await list(b, args) };
    case "work_read": return { key: "page", data: await read(b, args, sources) };
    case "work_result": {
      const data = await range(b, args, sources);
      return { key: data.provisional ? "partial" : "result", data };
    }
    default:
      if (!ctx.pi) throw new Forbidden();
      return write(b, ctx.pi);
  }
}

async function run(deps: WorkToolDeps | ScopedWorkTools, d: typeof definitions[number], args: JsonValue, ctx: LoopToolCtx): Promise<LoopToolResult> {
  const words = await deps.words(ctx.agent);
  const render = (key: string, data: JsonObject, error = false) =>
    ({ ...answer(words(key, { tool: d.name, data: JSON.stringify(data) }), error), data });
  try {
    ctx.signal.throwIfAborted();
    if ("limits" in deps && Buffer.byteLength(JSON.stringify(args)) > deps.limits.inputBytes) throw new Invalid();
    const parsed = d.parse(args);
    if (!parsed) throw new Invalid();
    const call = invocation(deps, parsed, ctx);
    if ("within" in deps) return await deps.within(call, (binding, limits) =>
      bound({ call, binding, deps: { limits, joined: deps.joined } }));
    const binding = await deps.bind(call);
    if (!binding) throw new Forbidden();
    return await bound({ call, binding, deps });
  } catch (error) {
    if (ctx.signal.aborted) return { content: [], error: true };
    if (error instanceof Invalid) return render("invalid", {}, true);
    if (error instanceof Forbidden) return render("forbidden", {}, true);
    const cause = error instanceof Unavailable ? undefined : deps.refusal(error);
    if (cause) return render(cause === "conflict" ? "conflict" : "refused", { cause: causeOf(cause) }, true);
    return render("unavailable", {}, true);
  }

  async function bound(b: Bound): Promise<LoopToolResult> {
    const { limits } = b.deps;
    if ("within" in deps && Buffer.byteLength(JSON.stringify(args)) > limits.inputBytes) throw new Invalid();
    const sources: SourceMaterial[] = [];
    const result = await execute(b, ctx, sources);
    if (!("key" in result)) return { content: [], park: result.park };
    const { key, data, receipt } = result;
    await verify(b, "return");
    // Host-issued handles and excerpts may be larger than a service row.
    // Never drop the original evidence if a write's projection exceeds the cap.
    if (Buffer.byteLength(JSON.stringify(data)) > limits.bytes) {
      return { ...render("unavailable", { unavailable: "overloaded" }, true), ...(receipt && { receipts: [receipt] }) };
    }
    const failed = !!data.unavailable && !receipt;
    return {
      ...render(failed ? "unavailable" : key, data, failed || result.error),
      ...(receipt && { receipts: [receipt] }), ...(sources.length && { sources }),
    };
  }
}

// Preview has declarations only. No service, admission, seat or material lookup.
export function workTools(deps: WorkToolDeps | ScopedWorkTools | Pick<WorkToolDeps, "texts">): OwnTool[] {
  if ("limits" in deps && !Object.values(deps.limits).every(n => Number.isSafeInteger(n) && n > 0)) throw new Invalid();
  return definitions.map(d => {
    const text = deps.texts.get(d.name);
    const { properties, required } = d.schema;
    return {
      name: d.name, family: "work", tier: isRead(d.name) ? "read" : "write",
      description: text?.description ?? "", describedWith: text?.describedWith,
      parameters: { ...argumentsOf(properties as Record<string, JsonObject>, (required ?? []) as string[], text), additionalProperties: false },
      dataSchema: schema(d.name),
      // Writes use the original authenticated Pi op and the service's durable
      // receipt. An interrupted invocation can only reattach to that operation.
      replay: "safe",
      run: (args, ctx) => "bind" in deps || "within" in deps ? run(deps, d, args, ctx) : Promise.resolve({ content: [], error: true }),
    };
  });
}
