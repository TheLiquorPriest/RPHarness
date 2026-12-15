// §4.91, §16. Pi Durable supplies bash but no general web tools. The host owns egress,
// isolation and authenticated grants. Check the live definition, lane and exact switch
// inside run as well as at discovery and the gate, including calls made by other tools.
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal, withCancel } from "@earendil-works/chord/context";
import { sleep } from "@earendil-works/chord";
import type { JsonValue, OutsideRequest, Switchable } from "../../contract";
import type { LoopToolCtx, LoopToolResult } from "../../loop/types";
import { answer, argumentsOf, DATA, fieldsOf, type OwnTool } from "../kit";
import { TOOL_SEARCH, TOOL_USE, toolState } from "../search/reach";
import { restrictedBash } from "./bash";
import { type BaseToolsDeps, noticesOf, wordsOf } from "./deps";

type Name = "web_search" | "web_fetch" | "bash";

function current(deps: BaseToolsDeps, thing: Switchable): boolean {
  const live = thing.kind === "command-tool" ? deps.env.bash : deps.env.webFetch;
  return live?.switchable.kind === thing.kind && live.switchable.name === thing.name && live.switchable.target === thing.target;
}

/** A switch for an origin permits paths there. An address below it authorizes that address alone.
 * The approved port must enforce egress policy at connection time and refuse unchecked redirects. */
function approvedUrl(target: string, given: string): string | undefined {
  const url = URL.parse(given);
  const approved = URL.parse(target);
  if (!url || !approved || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || approved.username || approved.password) return;
  const originOnly = target === approved.origin || target === approved.origin + "/";
  if (approved.origin !== url.origin || (!originOnly && approved.href !== url.href)) return;
  return url.href;
}

function pinned({ kind, name, target }: Switchable): Switchable {
  return Object.freeze({ kind, name, target });
}

/** No detached call inherits a previous approval. Failure values never include input, transport
 * diagnostics, a switch target or a shell's paths. Chord cancels the waiter and signals the
 * ports that accept OutsideRequest. WebSearchPort has no cancellation parameter. */
export async function outsideCall(
  deps: BaseToolsDeps, ctx: LoopToolCtx, name: Name, args: JsonValue, switchable: Switchable | undefined,
  run: (request: OutsideRequest, check: () => Promise<void>) => Promise<LoopToolResult>,
): Promise<LoopToolResult> {
  const notices = await noticesOf(deps.guidance);
  const failed = () => answer(notices("failed", { tool: name }), true);
  const { outside, env } = deps;
  const { admission, agent, callId, run: runId } = ctx;
  if (!outside || !admission || !env.approvals) return failed();
  const { scope, op, work } = admission;
  if (!op || !admission.invocation || !work?.assignment || !work.attempt || !scope?.generation || !scope.principal ||
      !scope.path?.space || !scope.path.epoch || !scope.path.branch || !scope.grant?.digest ||
      scope.host !== env.id || scope.user !== ctx.scope.user || !Object.hasOwn(scope, "chat") || scope.chat !== ctx.scope.chat ||
      scope.turn !== ctx.scope.turn || scope.session !== ctx.scope.session || (work.run !== undefined && work.run !== runId) ||
      (work.session !== undefined && work.session !== scope.session) || work.job !== agent.job) return failed();

  const { answerMax: maxBytes, commandTimeout, httpTimeout } = outside.limits;
  const seconds = name === "bash" ? fieldsOf(args)["timeout"] : undefined;
  if (seconds !== undefined && (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0)) return failed();
  const timeoutMs = name === "bash" ? Math.min(commandTimeout, seconds === undefined ? Infinity : seconds * 1000) : httpTimeout;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return failed();

  const caller = withAbortSignal(ctx.signal, ctx.pi?.context ?? BACKGROUND_CONTEXT);
  const timer = withCancel(caller);
  const deadline = new AbortController();
  void sleep(timeoutMs, timer.context).then(() => deadline.abort(), () => {});
  const context = withAbortSignal(deadline.signal, caller);
  const signal = context.abortSignal!;
  const request = { scope, op, agent, signal, maxBytes, timeoutMs };
  const check = async () => {
    signal.throwIfAborted();
    const definition = await deps.guidance.definition(agent.definition, deps.runOf(agent));
    if (!definition) throw new Error();
    const family = name === "bash" ? "bash" : "web";
    if (!definition.tools.includes(name)) {
      if (!definition.tools.includes(TOOL_SEARCH) || !definition.tools.includes(TOOL_USE)) throw new Error();
      if (definition.toolStates ? toolState(definition.toolStates, { name, family }) === "off" : definition.outOfReach.includes(family)) throw new Error();
    }
    const permission = await env.approvals!.permission(ctx.scope, "external");
    if (permission !== "auto" && !(permission === "confirm" && admission.approvals.length > 0)) throw new Error();
    if (await outside.authorize({ admission, agent, run: runId, callId, signal, permission, tool: name, args, switchable }) !== true) throw new Error();
    if (switchable && (await env.switches?.state(scope.user, switchable) !== "on" || !current(deps, switchable))) throw new Error();
    signal.throwIfAborted();
  };
  try {
    await awaitWithContext(check(), context);
    signal.throwIfAborted();
    const result = await awaitWithContext(run(request, check), context);
    signal.throwIfAborted();
    return result;
  } catch {
    return deadline.signal.aborted && !caller.abortSignal?.aborted
      ? answer(notices("timed_out", { tool: name, seconds: timeoutMs / 1000 }), true)
      : failed();
  } finally {
    timer.cancel();
  }
}

export function outsideTools(deps: BaseToolsDeps): OwnTool[] {
  const { env } = deps;
  if (!deps.outside || !env.switches || !env.approvals) return [];
  const tools: OwnTool[] = [];
  const fetch = env.webFetch;
  if (typeof fetch?.fetch === "function" && fetch.switchable?.kind === "http-tool" && fetch.switchable.name === "web_fetch" && approvedUrl(fetch.switchable.target, fetch.switchable.target)) {
    const switchable = pinned(fetch.switchable);
    const own = deps.texts.get("web_fetch");
    tools.push({
      name: "web_fetch", family: "web", tier: "external", reading: true, switchable,
      description: own?.description ?? "",
      parameters: { ...argumentsOf({ url: DATA.string }, ["url"], own), additionalProperties: false },
      dataSchema: DATA.object({ status: DATA.count, text: DATA.string, truncated: DATA.boolean }, ["status", "text", "truncated"]),
      run: (args, ctx) => outsideCall(deps, ctx, "web_fetch", args, switchable, async (request) => {
        const fields = fieldsOf(args);
        const raw = fields["url"];
        const url = typeof raw === "string" && approvedUrl(switchable.target, raw);
        if (!url || Object.keys(fields).length !== 1 || env.webFetch !== fetch) throw new Error();
        const { status, text, truncated } = await fetch.fetch(request, url);
        if (!Number.isInteger(status) || status < 200 || status >= 300 || typeof text !== "string" || typeof truncated !== "boolean" ||
            text.length > request.maxBytes || Buffer.byteLength(text) > request.maxBytes) throw new Error();
        const data = { status, text, truncated };
        return { ...answer((await wordsOf(deps.guidance))("fetch_result", data)), data };
      }),
    });
  }
  const bash = env.bash;
  if (typeof bash?.restricted === "function" && bash.switchable?.kind === "command-tool" && bash.switchable.name === "bash" && bash.switchable.target.trim()) {
    const switchable = pinned(bash.switchable);
    const own = deps.texts.get("bash");
    tools.push({
      name: "bash", family: "bash", tier: "external", switchable, touches: () => ["host"],
      description: own?.description ?? "",
      parameters: { ...argumentsOf({ command: DATA.string, timeout: { type: "number", exclusiveMinimum: 0 } }, ["command"], own), additionalProperties: false },
      dataSchema: DATA.object({ exitCode: DATA.count, output: DATA.string, truncated: DATA.boolean }, ["exitCode", "output", "truncated"]),
      run: (args, ctx) => outsideCall(deps, ctx, "bash", args, switchable, async (request, check) => {
        const fields = fieldsOf(args);
        const command = fields["command"];
        if (typeof command !== "string" || !command.trim() || Object.keys(fields).some((key) => key !== "command" && key !== "timeout") || env.bash !== bash) throw new Error();
        const data = await restrictedBash(bash, request, command, async () => {
          await check();
          if (env.bash !== bash) throw new Error();
        });
        if (data.exitCode !== 0) return answer((await noticesOf(deps.guidance))("command_exit", { tool: "bash", code: data.exitCode }), true);
        return { ...answer((await wordsOf(deps.guidance))("bash_result", data)), data };
      }),
    });
  }
  return tools;
}
