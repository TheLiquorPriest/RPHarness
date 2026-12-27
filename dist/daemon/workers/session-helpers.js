import { copyJson } from "@earendil-works/chord/json";
import { contentText } from "@earendil-works/pi-ai/utils/text";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { NOOP_TELEMETRY_CONTEXT } from "@earendil-works/pi-telemetry";
import { AgentDoc, defineExtension, GenerationTask, hook, InboxDoc, LiveDoc, section, ToolTask, UsageDoc } from "@earendil-works/pi-durable";
import { autoTitleFromText, contextInventory, isRawMachineTitle } from "../../context/index.js";
import { sessionKindLabel } from "rp-harness/contracts";
import { ActorState, bindRunEpoch, clearWaitEdge, isActorHeldInTx, Rooms, RunEpochRegistry, signalWaiters, visibleRoom, waitForAdmission, Waiters, WaitGraph } from "../../core/index.js";
import { resolveEffectiveActorId } from "../../core/actors/registry.js";
import { configureSeat } from "../../core/actors/state.js";
import { mapping } from "../../guidance/index.js";
import { clampThinkingLevel, createRetryExtension } from "../../models/index.js";
import { acpThinkingLevels, canonicalModel, isAcpModel } from "../../models/provider.js";
import { canonicalizeActorId, canonicalRoom, seatId } from "../../multiplex/adapter/ids.js";
import { thinkingAtDispatch } from "../../prompts/zones/requests.js";
import { recordCodemodeRunSpan, recordToolCallSpan, RPH_SPAN_NAMES } from "../../telemetry/index.js";
import { createAcpGenerationExtension } from "./actor-acp.js";
function resolveModel(models, ref) {
    return ref ? models.getModel(ref.provider, ref.modelId) : undefined;
}
export function normalizeEnsureActor(input) {
    const { id, actorId, model, systemPrompt, ...fields } = input;
    const resolvedId = canonicalizeActorId(id ?? actorId ?? "");
    if (!resolvedId)
        throw new Error("actor_id");
    return { id: resolvedId, ...fields, agent: {
            ...(systemPrompt !== undefined && { instructions: systemPrompt }),
            ...(model !== undefined && { model: model && canonicalModel(model) }),
        } };
}
export async function readyModel(session, id, ctx, host) {
    const { harness, models } = session;
    const agent = await harness.snapshot(AgentDoc, id, ctx);
    if (!agent?.model)
        return;
    const ref = canonicalModel(agent.model);
    const level = agent.thinkingLevel;
    let model = resolveModel(models, ref);
    const levels = model && acpThinkingLevels(model);
    // A stale public catalog must not rewrite the saved selection or prevent
    // opening the session. Refresh once and let ACP validate at dispatch.
    if ((!model || (level !== undefined && levels?.length && !levels.includes(level))) &&
        await host?.hydrate(ref, ctx, session.mux.id))
        model = resolveModel(models, ref);
    if (model && isAcpModel(model))
        return model;
    if (model && level !== undefined && clampThinkingLevel(model, level) !== level)
        return harness.commit(tx => configureSeat(models, tx, id), ctx);
    return model;
}
// Resolve saved choices against the loaded host before resuming Pi Durable.
// Only the root inherits the startup model when its saved provider is gone.
export async function warmSessionModels(session, rootId, initialAgent, actors, ctx, host) {
    let rootModel = await readyModel(session, rootId, ctx, host);
    if (!rootModel && initialAgent.model) {
        const { model, thinkingLevel } = initialAgent;
        const target = resolveModel(session.models, model);
        const models = target && isAcpModel(target) ? undefined : session.models;
        await session.harness.commit(tx => configureSeat(models, tx, rootId, { model, thinkingLevel }), ctx);
        rootModel = await readyModel(session, rootId, ctx, host);
    }
    await Promise.all((actors ?? []).filter(actor => actor.id !== "lead").map(async (actor) => {
        const conversation = await session.actors.find(actor.id, ctx);
        if (conversation)
            await readyModel(session, conversation.id, ctx, host);
    }));
    return rootModel;
}
async function preemptListen(tx, id, content) {
    const actor = await tx.doc(ActorState, id);
    const node = "actor:" + canonicalizeActorId(actor.id);
    const edge = (await tx.doc(WaitGraph)).edges[node];
    if (edge?.kind !== "room_listen")
        return false;
    const waiter = (await tx.doc(Waiters)).byNode[node];
    if (!waiter?.taskId || !waiter.room)
        throw new Error("listen_waiter_missing");
    const { taskId, room: { channelId } } = waiter;
    const task = await tx.task(taskId);
    if (task?.conversationId !== id || task.abortRequested ||
        task.state.status === "terminal" || task.state.status === "completing")
        return false;
    const { signalKey } = edge;
    await clearWaitEdge(tx, node, signalKey);
    // Direct input does not advance a room cursor. The interrupted tool is
    // the durable identity of this single wake, outside the channel log.
    await signalWaiters(tx, [{ taskId, signalKey, payload: { kind: "preempted", reason: "urgent_steer",
                message: { id: taskId, roomId: channelId, actorId: "user", delivery: "steer", text: contentText(content), at: Date.now() } } }]);
    return true;
}
export function workerInput(session, images, host) {
    return async ({ conversationId, content, runEpochId, ...options }, ctx) => {
        const { harness, root } = session;
        const conversation = conversationId === undefined || conversationId === root.id ? root :
            await harness.conversation(conversationId, ctx);
        if (!conversation)
            throw new Error("conversation_missing");
        const model = await readyModel(session, conversation.id, ctx, host);
        const fitted = await images.fitInput(content, model);
        ctx.abortSignal?.throwIfAborted();
        const id = conversation.id;
        const submissionId = await conversation.commit(async (tx) => {
            const { requestId, whenBusy, onAbort, entry } = options;
            const { run } = await tx.doc(LiveDoc, id);
            const hold = !run && !options.whenIdle && !options.notify ? await isActorHeldInTx(tx, id, runEpochId) : undefined;
            const steer = run && whenBusy === "steer";
            const existing = requestId !== undefined && (runEpochId !== undefined || hold?.held || steer)
                && await tx.submissionByRequest(id, requestId);
            if (existing) {
                if (existing.type !== "input")
                    throw new Error("request_type_mismatch");
                if (runEpochId !== undefined) {
                    const { epochs } = await tx.doc(RunEpochRegistry);
                    if (!Object.hasOwn(epochs, runEpochId) ||
                        !epochs[runEpochId].submissions.some(s => s.conversationId === id && s.submissionId === existing.id))
                        throw new Error("submission_epoch_mismatch");
                }
                return existing.id;
            }
            const epoch = runEpochId ?? hold?.runEpochId;
            const inbox = (hold?.held || steer) && await tx.doc(InboxDoc, id);
            let admitted;
            if (inbox && (hold?.held || await preemptListen(tx, id, fitted))) {
                // Pi's ordinary idle admission would place immediately. A steer
                // signal is itself a table write, after which admit cannot read.
                // Stage Pi's queued input directly in these two cases only.
                const notify = hold?.held ? await waitForAdmission(tx, id, epoch) : options.notify;
                const item = await tx.createSubmission({ type: "input", conversationId: id, requestId, notify, status: "queued",
                    trace: ctx.telemetry.propagation?.inject(ctx.telemetry) });
                admitted = item.id;
                const queued = { id: admitted, mode: whenBusy === "steer" ? "steer" : "followUp",
                    content: fitted, ...(entry && { entry }), ...(onAbort === "keep" && { onAbort }) };
                inbox.items.push(copyJson(queued, { omitUndefinedProperties: true }));
            }
            else {
                admitted = await conversation.admit(tx, { type: "input", ...options, content: fitted });
            }
            if (epoch !== undefined)
                await bindRunEpoch(tx, id, admitted, epoch);
            return admitted;
        }, ctx);
        harness.resume();
        const submission = await harness.submission(submissionId, ctx);
        if (!submission)
            throw new Error("submission_missing");
        return submission;
    };
}
// Install the real beforeRequest hook even when no fallback is configured.
// Pi pins the generation before dispatch. Only the fallback choice is late.
export function hostRetry(getHarness, host, policy, models) {
    return createRetryExtension(getHarness, policy, host && (async (ctx) => {
        const fallback = host.attempt(ctx.abortSignal)?.fallback ?? policy.fallback;
        if (fallback && !resolveModel(models, fallback))
            await host.hydrate(fallback, ctx);
        return fallback;
    }));
}
function actorStreamOptions(sampling = {}, limits = {}) {
    const { temperature, topP, topK, minP, presencePenalty, frequencyPenalty, repetitionPenalty, seed, stop } = sampling;
    const params = Object.fromEntries(Object.entries({
        top_p: topP, top_k: topK, min_p: minP, presence_penalty: presencePenalty,
        frequency_penalty: frequencyPenalty, repetition_penalty: repetitionPenalty, seed, stop,
    }).filter(([, value]) => value !== undefined));
    // A requested sample length cannot raise either of the seat's ceilings.
    const caps = [sampling.maxTokens, limits.maxTokens, limits.maxOutputTokens].filter(n => n !== undefined);
    return {
        ...(temperature !== undefined && { temperature }),
        ...(Object.keys(params).length && { samplingParams: params }),
        ...(caps.length && { maxTokens: Math.min(...caps) }),
        ...(limits.minAnswerTokens !== undefined && { minAnswerTokens: limits.minAnswerTokens }),
        ...(limits.timeoutMs !== undefined && { timeoutMs: limits.timeoutMs }),
    };
}
export function createActorRuntimeExtension(sessionId, models) {
    const seats = new WeakMap();
    const starts = new WeakMap();
    const actor = async (api, ctx) => seatId((await api.snapshot(ActorState, api.conversationId, ctx))?.id || String(api.conversationId));
    // Apply the telemetry identifier policy to attributes added after projection.
    const identifier = (id) => /^[\w.:/@+~-]+$/.test(id) && !/^(?:sk-|Bearer\b|https?:\/\/|eyJ[\w-]+\.)/i.test(id)
        ? id : "redacted";
    function requestOptions(options) {
        const seat = options?.signal && seats.get(options.signal);
        if (!seat || !options)
            return options;
        const request = { ...options, ...seat.options };
        if (seat.options.samplingParams)
            request.samplingParams = { ...options.samplingParams, ...seat.options.samplingParams };
        const parent = options?.telemetry;
        if (!parent || parent === NOOP_TELEMETRY_CONTEXT)
            return request;
        // Enrich the one span recorded by createRphModels. Pi's provider session
        // ID is a cache key and must never be replaced by a telemetry identifier.
        request.telemetry = {
            propagation: parent.propagation, metrics: parent.metrics,
            addLink: parent.addLink.bind(parent), addEvent: parent.addEvent.bind(parent),
            setAttributes: parent.setAttributes.bind(parent), setStatus: parent.setStatus.bind(parent),
            startSpan: (span, run) => parent.startSpan(span.name !== RPH_SPAN_NAMES.MODEL_CALL ? span :
                { ...span, attributes: { ...span.attributes, sessionId: identifier(sessionId), seatId: identifier(seat.id) } }, run),
        };
        return request;
    }
    const simple = models.streamSimple.bind(models);
    const stream = models.stream.bind(models);
    const normalize = thinkingAtDispatch(models);
    models.streamSimple = (model, context, options) => simple(model, normalize(context, model.provider), requestOptions(options));
    models.stream = (model, context, options) => stream(model, normalize(context, model.provider), requestOptions(options));
    return defineExtension({ name: "rph.actor.runtime", hooks: [
            hook(GenerationTask, {
                async beforeRequest(_, api, ctx) {
                    if (!ctx.abortSignal)
                        return;
                    const state = await api.snapshot(ActorState, api.conversationId, ctx);
                    seats.set(ctx.abortSignal, { id: seatId(state?.id || String(api.conversationId)),
                        thinkingLevel: state?.thinkingLevel, options: actorStreamOptions(state?.sampling, state?.limits) });
                },
            }),
            // Saved seats may select just the core extension names. Bind ACP under
            // the same required name and reuse the snapshot from the preceding hook.
            ...createAcpGenerationExtension(models, signal => seats.get(signal)).hooks ?? [],
            hook(ToolTask, {
                beforeTool(_, api, ctx) { if (ctx.telemetry !== NOOP_TELEMETRY_CONTEXT)
                    starts.set(api, performance.now()); },
                async afterTool(call, outcome, api, ctx) {
                    if (ctx.telemetry === NOOP_TELEMETRY_CONTEXT)
                        return;
                    const started = starts.get(api);
                    const details = outcome.details;
                    const replayedSteps = details && typeof details === "object" && "replayedSteps" in details &&
                        typeof details.replayedSteps === "number" ? details.replayedSteps : 0;
                    const attributes = { sessionId, seatId: await actor(api, ctx), tool: call.name, replayedSteps,
                        durationMs: started === undefined ? 0 : performance.now() - started, isError: outcome.isError === true };
                    await recordToolCallSpan(ctx.telemetry, attributes);
                    if (call.name === "codemode")
                        await recordCodemodeRunSpan(ctx.telemetry, attributes);
                },
            }),
        ] });
}
export function createListWindow(getModels, getHarness) {
    return async (conversationId, callCtx) => {
        const models = getModels();
        const harness = getHarness();
        if (!models || !harness)
            throw new Error("session_unbound");
        const obs = await harness.observeConversation(conversationId, { advance() { }, end() { } }, callCtx);
        try {
            const view = obs.value;
            const inv = contextInventory(view, models);
            const entries = inv.items.map(item => ({
                entryId: item.entryId,
                name: item.role === "toolResult" ? `call:${item.entryId}` : item.role === "user" ? `turn:${item.entryId}` : `work:${item.entryId}`,
                kind: item.kind,
                ...(item.role ? { role: item.role } : {}),
                ...(item.tool ? { tool: item.tool } : {}),
                state: item.omitted ? "let_go" : "carried",
                inContext: item.inContext,
                omitted: item.omitted,
                tokens: item.tokens,
                ...(item.preview ? { preview: item.preview } : {}),
                ...(item.attachment ? { attachment: item.attachment } : {}),
            }));
            return {
                entries,
                ...(inv.tokens !== undefined ? { tokens: inv.tokens } : {}),
                ...(inv.capacity !== undefined ? { capacity: inv.capacity } : {}),
            };
        }
        finally {
            obs.detach();
        }
    };
}
export function createSessionRoomRouter(getSession) {
    const requireSession = () => {
        const bound = getSession();
        if (!bound)
            throw new Error("session_unbound");
        return bound;
    };
    const norm = (who) => canonicalizeActorId(who.startsWith("@") ? who.slice(1) : who);
    return {
        actorId: (api, callCtx) => resolveEffectiveActorId(api, api.conversationId, callCtx),
        say: (actor, args, callCtx) => requireSession().rooms.say(actor, args, callCtx),
        listen: (args, api, callCtx) => requireSession().rooms.listen(args, api, callCtx),
        makeRoom: async (actor, args, callCtx) => {
            const bound = requireSession();
            const existing = (await bound.harness.snapshot(Rooms, callCtx))?.byId["room:" + args.name];
            if (existing && !existing.members.includes(seatId(actor)))
                throw new Error("room_member_required");
            await bound.rooms.addMember(args.name, actor, callCtx);
            for (const member of args.members ?? []) {
                const target = norm(member.who);
                if (target && target !== actor)
                    await bound.rooms.addMember(args.name, target, callCtx);
            }
            for (const part of args.parts ?? []) {
                const current = await bound.rooms.view(args.name, actor, callCtx);
                const ok = await bound.rooms.updatePart(args.name, actor, part.name, part.text, current.revision, callCtx);
                if (!ok)
                    throw new Error("room_part_conflict");
            }
            return canonicalRoom(await bound.rooms.view(args.name, actor, callCtx));
        },
        changeMembers: async (actor, args, callCtx) => {
            const bound = requireSession();
            await bound.rooms.view(args.name, actor, callCtx);
            for (const member of args.add ?? []) {
                const target = norm(member.who);
                if (target)
                    await bound.rooms.addMember(args.name, target, callCtx);
            }
            for (const who of args.remove ?? []) {
                const target = norm(who);
                if (target)
                    await bound.rooms.removeMember(args.name, target, callCtx);
            }
            return canonicalRoom(await bound.rooms.view(args.name, actor, callCtx));
        },
        writePart: async (actor, args, callCtx) => {
            const bound = requireSession();
            const room = await bound.rooms.view(args.window, actor, callCtx);
            let nextText = args.text;
            if (nextText === undefined && args.old !== undefined && args.new !== undefined) {
                const existing = room.parts[args.part] ?? "";
                if (!existing.includes(args.old))
                    throw new Error("part_text_not_found");
                if (!args.all && existing.indexOf(args.old) !== existing.lastIndexOf(args.old)) {
                    throw new Error("part_text_not_unique");
                }
                nextText = args.all ? existing.replaceAll(args.old, args.new) : existing.replace(args.old, args.new);
            }
            if (nextText === undefined)
                throw new Error("part_text_missing");
            const expected = args.revision ?? room.revision;
            const ok = await bound.rooms.updatePart(args.window, actor, args.part, nextText, expected, callCtx);
            if (!ok)
                throw new Error("room_revision_conflict");
            const updated = await bound.rooms.view(args.window, actor, callCtx);
            return { window: args.window, part: args.part, revision: updated.revision };
        },
        listRooms: async (actor, callCtx) => {
            const bound = requireSession();
            const all = (await bound.harness.snapshot(Rooms, callCtx))?.byId ?? {};
            const key = seatId(actor);
            return Object.values(all).filter(room => visibleRoom(room, key)).map(canonicalRoom);
        },
        readRoom: async (actor, name, callCtx) => {
            const bound = requireSession();
            const all = (await bound.harness.snapshot(Rooms, callCtx))?.byId ?? {};
            const direct = all[name] ?? all["room:" + name]
                ?? Object.values(all).find(r => r.id === name || r.id === "room:" + name || r.id.endsWith("/" + name));
            return direct && visibleRoom(direct, seatId(actor)) ? canonicalRoom(direct) : null;
        },
    };
}
export function createFauxActorTagExtension(faux) {
    if (!Array.isArray(faux))
        return [];
    return [defineExtension({
            name: "rph.faux.actor",
            sections: [
                section("rph.faux.actor", async ({ read, conversationId }, callCtx) => {
                    const actor = await read.snapshot(ActorState, conversationId, callCtx);
                    return actor?.id ? `<!-- rph-actor:${actor.id}|${actor.name} -->` : undefined;
                }, { tag: false }),
            ],
        })];
}
export function installFauxProvider(models, fauxSpec) {
    const faux = fauxProvider({ tokensPerSecond: 100000, models: [{ id: "faux-1", name: "Faux Model", reasoning: true }] });
    models.setProvider(faux.provider);
    const model = { provider: faux.provider.id, modelId: faux.models[0].id };
    const echo = context => {
        faux.appendResponses([echo]);
        const content = context.messages.at(-1)?.content;
        return fauxAssistantMessage(typeof content === "string" ? content : "");
    };
    const toFauxMessage = (step) => {
        if (typeof step === "string")
            return fauxAssistantMessage(step);
        if (step.error)
            return fauxAssistantMessage("", { stopReason: "error", errorMessage: step.error });
        const blocks = [];
        if (step.thinking)
            blocks.push({ type: "thinking", thinking: step.thinking });
        if (step.text)
            blocks.push({ type: "text", text: step.text });
        if (step.calls?.length) {
            blocks.push(...step.calls.map(c => fauxToolCall(c.name, c.args, c.id ? { id: c.id } : undefined)));
            return fauxAssistantMessage(blocks, { stopReason: "toolUse" });
        }
        return blocks.length ? fauxAssistantMessage(blocks) : fauxAssistantMessage("");
    };
    if (fauxSpec === true) {
        faux.setResponses(Array.from({ length: 32 }, () => echo));
    }
    else if (fauxSpec.some(s => typeof s !== "string" && s.actor !== undefined)) {
        const queue = [...fauxSpec];
        const routed = context => {
            faux.appendResponses([routed]);
            const sys = context.messages
                .filter(m => m.role === "system")
                .flatMap(m => {
                const parts = [];
                if (typeof m.content === "string" && m.content)
                    parts.push(m.content);
                else if (Array.isArray(m.content)) {
                    for (const b of m.content)
                        if ("text" in b && typeof b.text === "string")
                            parts.push(b.text);
                }
                if ("sections" in m && m.sections && typeof m.sections === "object") {
                    for (const val of Object.values(m.sections)) {
                        if (typeof val === "string")
                            parts.push(val);
                    }
                }
                return parts;
            })
                .join("\n");
            const match = /<!-- rph-actor:([^|]+)\|([^>]*?) -->/.exec(sys);
            const actorId = match?.[1];
            const actorName = match?.[2];
            let idx = (actorId || actorName)
                ? queue.findIndex(s => typeof s !== "string" && s.actor !== undefined && (s.actor === actorId || s.actor === actorName))
                : -1;
            if (idx === -1)
                idx = queue.findIndex(s => typeof s === "string" || s.actor === undefined);
            if (idx === -1)
                return fauxAssistantMessage("");
            const [step] = queue.splice(idx, 1);
            return toFauxMessage(step);
        };
        faux.setResponses(Array.from({ length: Math.max(queue.length + 8, 32) }, () => routed));
    }
    else {
        faux.setResponses(fauxSpec.map(toFauxMessage));
    }
    return model;
}
export async function syncCatalogMetadata(sql, sessionId, patch) {
    if (!sql)
        return;
    try {
        const [row] = await sql `
      SELECT title, kind, created_at FROM rph_catalog_sessions WHERE id = ${sessionId}
    `;
        if (!row)
            return;
        const nextTitle = patch.autoTitleText && isRawMachineTitle(row.title)
            ? autoTitleFromText(patch.autoTitleText, Number(row.created_at), sessionKindLabel(row.kind))
            : row.title;
        const preview = patch.preview ?? null;
        const now = Date.now();
        await sql `
      UPDATE rph_catalog_sessions
      SET title = ${nextTitle},
          preview = COALESCE(${preview}, preview),
          updated_at = GREATEST(updated_at, ${now}),
          conversation_id = COALESCE(${patch.conversationId ?? null}, conversation_id)
      WHERE id = ${sessionId}
    `;
    }
    catch { /* catalog sync is best-effort */ }
}
export async function readConversationSpend(api, ctx, limitUsd) {
    if (!limitUsd || !Number.isFinite(limitUsd) || limitUsd <= 0)
        return undefined;
    const usage = await api.snapshot(UsageDoc, api.conversationId, ctx);
    let currentUsd = 0;
    let tokensUsed = 0;
    for (const bucket of [usage?.models, usage?.tools]) {
        if (!bucket)
            continue;
        for (const item of Object.values(bucket)) {
            currentUsd += item.cost?.total ?? 0;
            tokensUsed += item.totalTokens ?? 0;
        }
    }
    return { currentUsd, limitUsd, tokensUsed };
}
export async function workerSettings(guidance) {
    const config = (await guidance.resolve("config.yml"))?.header;
    const compaction = mapping(config?.compaction) ? config.compaction : {};
    const results = mapping(config?.results) ? config.results : {};
    const calls = mapping(config?.calls) ? config.calls : {};
    const natural = (value) => typeof value === "number" && Number.isInteger(value) && value >= 0;
    const fallback = calls.refusalFallback;
    return {
        compaction: Object.fromEntries(["reserveTokens", "keepRecentTokens", "backgroundTokens"]
            .filter(key => natural(compaction[key])).map(key => [key, compaction[key]])),
        attachments: natural(results.doorTokens) ? { doorTokens: results.doorTokens } : {},
        spendLimitUsd: typeof calls.spendLimitUsd === "number" && Number.isFinite(calls.spendLimitUsd) && calls.spendLimitUsd > 0
            ? calls.spendLimitUsd : undefined,
        retry: {
            ...(natural(calls.retries) ? { retries: calls.retries } : {}),
            ...(natural(calls.refusalRetries) ? { refusalRetries: calls.refusalRetries } : {}),
            ...(natural(calls.retryWaitSeconds) ? { delayMs: calls.retryWaitSeconds * 1000 } : {}),
            ...(mapping(fallback) && typeof fallback.provider === "string" && typeof fallback.modelId === "string"
                ? { fallback: { provider: fallback.provider, modelId: fallback.modelId } } : {}),
        },
    };
}
//# sourceMappingURL=session-helpers.js.map