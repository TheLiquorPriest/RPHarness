// CONTRACT §§5.2, 11.4. Pi Durable resolves the conversation's effective
// tools, executes ToolTask and owns all gates and parks. Pi MCP only carries
// the seat's declarations and results. It never runs a tool implementation.
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { AgentDoc, defineEntry, defineExtension, defineTool, hook, LiveDoc, NestedCallDoc, ToolTask, wrapTool, } from "@earendil-works/pi-durable";
import { McpError, normalizeMcpInputSchema } from "@earendil-works/pi-mcp";
import { compile } from "@earendil-works/pi-schema";
import { ActorState, isActorToolMap } from "../../core/actors/state.js";
import { projectToolForRole } from "../../tools/projection.js";
import { McpDispatcher } from "../mcp-server/protocol.js";
import { invalid, object } from "../rpc.js";
const submit = "submit_structured_output";
const CallEntry = defineEntry("rph.acp.tool_call");
const ResultEntry = defineEntry("rph.acp.tool_result");
function allowed(name, policy) {
    if (!policy)
        return true;
    if (Array.isArray(policy))
        return policy.includes(name);
    return isActorToolMap(policy) ? policy[name] !== "off" : !policy.remove.includes(name);
}
const modelCaller = Symbol("acp.modelCaller");
const admissions = new WeakMap();
// Nested resolution uses Agent.callable. Temporarily extend just the named
// model-only registrations with Pi's wrapTool. A script cannot gain access:
// its child lacks the exact call ID, conversation and owning generation.
// Keep the guard and original park/cancel implementation in the same snapshot.
function admit(registry, callId, admission) {
    const calls = admissions.get(registry) ?? new Map();
    admissions.set(registry, calls);
    const name = "rph.acp.nested";
    const publish = () => {
        const registrations = new Map([...calls.values()].map(({ tool }) => [tool.name, tool]));
        const modelOnly = [...registrations.values()].filter(tool => modelCaller in tool || (tool.callers && !tool.callers.includes("tools")));
        const extension = defineExtension({
            name,
            wraps: modelOnly.map(tool => wrapTool(tool, base => ({ ...base, [modelCaller]: true, callers: ["model", "tools"] }))),
            tools: registrations.has(submit) ? [registrations.get(submit)] : undefined,
            hooks: [hook(ToolTask, {
                    async beforeTool(call, api, context) {
                        if (!call.parent)
                            return;
                        const source = calls.get(call.id);
                        if (!source) {
                            if (call.name === submit || modelOnly.some(tool => tool.name === call.name))
                                return { block: "tool_forbidden" };
                            return;
                        }
                        const actor = await api.snapshot(ActorState, api.conversationId, context);
                        if (source.conversationId !== api.conversationId || source.parentTaskId !== call.parent.taskId ||
                            source.tool.name !== call.name || !allowed(call.name, actor?.tools))
                            return { block: "tool_forbidden" };
                    },
                    afterTool(call, result) {
                        const source = calls.get(call.id);
                        if (source && !result.isError)
                            source.added = result.control?.addTools;
                    },
                })],
        });
        if (calls.size)
            registry.install(extension);
        else
            registry.uninstall(extension);
    };
    calls.set(callId, admission);
    try {
        publish();
    }
    catch (error) {
        calls.delete(callId);
        throw error;
    }
    return () => {
        calls.delete(callId);
        publish();
    };
}
function mcpOutput(result) {
    const { structuredOutput: value, isError, diagnostics } = result;
    const content = [];
    for (const block of !result.structured && Array.isArray(value) ? value : [value]) {
        if (block === undefined)
            continue;
        if (!result.structured && object(block) && block.type === "image" &&
            typeof block.data === "string" && typeof block.mimeType === "string")
            content.push({ type: "image", data: block.data, mimeType: block.mimeType });
        else
            content.push({ type: "text", text: typeof block === "string" ? block :
                    !result.structured && object(block) && block.type === "text" && typeof block.text === "string"
                        ? block.text : JSON.stringify(block) });
    }
    for (const d of diagnostics)
        content.push({ type: "text", text: JSON.stringify(d) });
    return { content, isError, ...(result.structured && value !== undefined && { structuredContent: value }) };
}
async function nested(options, admission, args, signal) {
    const { harness, registry, conversationId, parentTaskId } = options;
    const { name } = admission.tool;
    const key = randomUUID(), parentCallId = "acp:" + parentTaskId;
    const id = parentCallId + "/" + key;
    const call = { type: "toolCall", id, name, arguments: copyJson(args) };
    const release = admit(registry, id, admission);
    try {
        const taskId = await harness.commit(async (tx) => {
            const owner = await tx.task(parentTaskId);
            if (!owner || owner.conversationId !== conversationId || owner.abortRequested || owner.state.status !== "running")
                throw new McpError(-32002, "acp_parent_inactive");
            signal.throwIfAborted();
            if (options.canInvoke && !options.canInvoke())
                throw new McpError(-32002, "acp_parent_inactive");
            const taskId = await tx.createTask(ToolTask, { kind: "nested", parent: parentTaskId, parentCallId, key, call }, { ownership: { kind: "task", taskId: parentTaskId }, conversationId, abandonOnRestart: true });
            const state = await tx.doc(NestedCallDoc, parentTaskId, key, null);
            state.kind = "nested";
            state.taskId = taskId;
            const live = await tx.doc(LiveDoc, conversationId);
            (live.nestedTools ??= []).push({ taskId, parentTaskId, parentCallId, callId: id,
                name, arguments: call.arguments, status: "pending" });
            await tx.appendEntry(CallEntry, conversationId, { data: { taskId, parentTaskId, call } });
            return taskId;
        }, ctx);
        const abort = () => { void harness.abortTask(taskId, ctx).catch(() => console.error("acp_tool_abort_failed")); };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted)
            abort();
        try {
            harness.resume();
            const { state: { outcome } } = await harness.waitForTask(taskId, ctx);
            const result = (await harness.snapshot(NestedCallDoc, parentTaskId, key, ctx))?.result;
            const success = outcome.status === "completed" && result && !result.isError;
            const changed = await harness.commit(async (tx) => {
                const live = await tx.doc(LiveDoc, conversationId);
                if (live.nestedTools) {
                    live.nestedTools = live.nestedTools.filter(slot => slot.taskId !== taskId);
                    if (!live.nestedTools.length)
                        delete live.nestedTools;
                }
                await tx.appendEntry(ResultEntry, conversationId, { data: copyJson({
                        taskId, parentTaskId, callId: id, name, result: result ?? { isError: true, code: outcome.status },
                    }) });
                if (!success || signal.aborted)
                    return false;
                // Pi normally consumes control.addTools at a model round boundary.
                // A nested call has no such boundary. Apply only the permitted adds.
                const actor = await tx.doc(ActorState, conversationId);
                const agent = await tx.doc(AgentDoc, conversationId);
                const additions = new Set(admission.added);
                if (name === "tool_search" && isActorToolMap(actor.tools) && object(result.structuredOutput)) {
                    const match = result.structuredOutput;
                    for (const item of Array.isArray(match.matches) ? match.matches : [match.tool]) {
                        if (object(item) && typeof item.name === "string" && actor.tools[item.name] === "deferred")
                            additions.add(item.name);
                    }
                }
                let changed = false;
                for (const tool of additions) {
                    if (!allowed(tool, actor.tools) || !allowed(tool, agent.tools))
                        continue;
                    const filter = agent.modelTools ??= {};
                    const names = Array.isArray(filter) ? filter : filter.add ??= [];
                    if (!Array.isArray(filter) && filter.remove?.includes(tool))
                        continue;
                    if (!names.includes(tool)) {
                        names.push(tool);
                        changed = true;
                    }
                }
                return changed;
            }, ctx);
            if (changed)
                options.onToolsChanged?.();
            signal.throwIfAborted();
            if (!result || result.taskId !== taskId)
                throw new McpError(-32603, "acp_tool_" + outcome.status);
            if (name === submit && success)
                options.onStructuredOutput?.(result.structuredOutput);
            return mcpOutput(result);
        }
        finally {
            signal.removeEventListener("abort", abort);
        }
    }
    finally {
        release();
    }
}
function describe(tool, actorRole) {
    const projected = projectToolForRole(tool, actorRole);
    return { name: tool.name, description: projected.description,
        inputSchema: normalizeMcpInputSchema(projected.parameters),
        ...(tool.namespace && { _meta: { namespace: tool.namespace.name } }),
        ...(tool.structuredOutputSchema && { outputSchema: tool.structuredOutputSchema }) };
}
class RegistrySeatDispatcher extends McpDispatcher {
    async dispatch(...args) {
        const response = await super.dispatch(...args);
        const input = args[0];
        if (object(input) && (input.method === "initialize" || input.method === "server/discover") &&
            response && "result" in response && object(response.result))
            Object.assign(response.result, { capabilities: { tools: { listChanged: true } } });
        return response;
    }
}
export function createRegistrySeatDispatcher(options) {
    const { registry, harness, conversationId, parentTaskId, structuredOutputSchema: schema } = options;
    const check = schema !== undefined ? compile(schema).check : undefined;
    // Stateless MCP header checks are synchronous. Use the role for this seat's
    // latest catalog, including the initial binding before its first tools/list.
    let actorRole = options.actorRole;
    const active = async () => {
        options.signal?.throwIfAborted();
        const conversation = await harness.conversation(conversationId, ctx);
        if (!conversation)
            throw new McpError(-32002, "conversation_missing");
        const [agent, actor, state] = await Promise.all([conversation.agent(ctx),
            harness.snapshot(ActorState, conversationId, ctx), harness.snapshot(AgentDoc, conversationId, ctx)]);
        const selected = state?.modelTools;
        const loaded = new Set(Array.isArray(selected) ? selected : selected?.add);
        const policy = actor?.tools;
        const permitted = (name) => allowed(name, policy) && allowed(name, state?.tools) &&
            (!isActorToolMap(policy) || policy[name] !== "deferred" || loaded.has(name));
        actorRole = actor?.role ?? actor?.id ?? options.actorRole;
        return { tools: agent.tools.filter(tool => tool.name !== submit && permitted(tool.name)), actorRole,
            canSubmit: permitted(submit) };
    };
    // MCP requires an object argument even for scalar and array results.
    const direct = object(schema) && (schema.type === "object" || object(schema.properties));
    const structured = check && normalizeMcpInputSchema(direct ? schema : {
        type: "object", properties: { value: schema }, required: ["value"], additionalProperties: false,
    });
    const validateArgs = structured && compile(structured);
    function validatedValue(args) {
        const value = direct ? args : args.value;
        if (validateArgs?.check(args) && check?.(value))
            return value;
    }
    const submission = defineTool({
        name: submit, parameters: {}, description: submit, callers: ["tools"], structuredOutputSchema: {},
        async execute(args, api) {
            const source = admissions.get(registry)?.get(api.callId);
            const value = object(args) ? source?.validatedValue?.(args) : undefined;
            if (value === undefined || source?.conversationId !== api.conversationId)
                return { isError: true, output: [{ type: "text", text: "schema_invalid" }] };
            return { structuredOutput: copyJson(value), output: [{ type: "text", text: JSON.stringify(value) }] };
        },
    });
    const inFlight = new Set();
    async function invoke(admission, args, signal) {
        // Include the durable result and live-slot cleanup in the wait. A
        // cancelled reacquisition must never strand a completed nested call.
        const run = () => nested(options, admission, args, signal);
        const work = options.yieldPermit ? options.yieldPermit(run) : run();
        inFlight.add(work);
        try {
            return await work;
        }
        finally {
            inFlight.delete(work);
        }
    }
    const actions = {
        inputSchema(name) {
            if (name === submit && structured)
                return structured;
            const tool = registry.snapshot().tools().findLast(entry => entry.tool.name === name)?.tool;
            return tool && projectToolForRole(tool, actorRole).parameters;
        },
        async listTools(cursor) {
            if (cursor !== undefined)
                invalid();
            const catalog = await active();
            const tools = catalog.tools.map(tool => describe(tool, catalog.actorRole));
            if (structured && catalog.canSubmit)
                tools.push({ name: submit, inputSchema: structured });
            return { tools };
        },
        async callTool(name, args, invocation) {
            const signal = options.signal ? AbortSignal.any([options.signal, invocation.signal]) : invocation.signal;
            signal.throwIfAborted();
            if (options.canInvoke && !options.canInvoke())
                throw new McpError(-32002, "acp_parent_inactive");
            const { tools, canSubmit } = await active();
            signal.throwIfAborted();
            if (name === submit && structured && canSubmit) {
                if (validatedValue(args) === undefined)
                    throw new McpError(-32602, "schema_invalid");
                return invoke({ conversationId, parentTaskId, tool: submission, validatedValue }, args, signal);
            }
            const tool = tools.find(tool => tool.name === name);
            if (!tool)
                throw new McpError(-32602, "tool_forbidden");
            return invoke({ conversationId, parentTaskId, tool }, args, signal);
        },
        async listResources() { throw new McpError(-32601, "method_missing"); },
        async readResource() { throw new McpError(-32601, "method_missing"); },
    };
    // The shared dispatcher awaits its registry. Its constructor is typed
    // nominally to the static registry, while the live catalog reads Pi async.
    return Object.assign(new RegistrySeatDispatcher(actions), {
        async drain() { await Promise.allSettled(inFlight); },
    });
}
//# sourceMappingURL=registry.js.map