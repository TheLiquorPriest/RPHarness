import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { AgentDoc, configure, defineDoc, ProviderDoc } from "@earendil-works/pi-durable";
import { isAcpModel } from "../../models/provider.js";
export const Actors = defineDoc({
    kind: "rph.actors", version: 1, scope: "session", initial: () => ({ byId: {} }), checkpointWhen: () => true,
});
export const ActorState = defineDoc({
    version: 1, scope: "conversation", history: "latest", fork: "initial", checkpointWhen: () => true,
    kind: "rph.actor.state", initial: () => ({ id: "", name: "", standing: false, stretch: 0, configGeneration: 0 }),
});
export function isActorToolMap(tools) {
    return !!tools && !Array.isArray(tools) && !Array.isArray(tools.remove);
}
export function actorSummary(state, conversationId) {
    const { id, role, name, standing, model, thinkingLevel, sampling, limits } = state;
    return { id, name, conversationId, standing, configGeneration: state.configGeneration ?? 0,
        ...(state.standingPaused !== undefined && { standingPaused: state.standingPaused }),
        ...(role && { role }), ...(model && { model }), ...(thinkingLevel && { thinkingLevel }),
        ...(sampling && { sampling }), ...(limits && { limits }) };
}
// Only registration may add a roster entry. Configuring a helper or a
// conversation replaced by a fork must never promote it to a named seat.
export async function configureSeat(models, tx, id, change, listed, forceGeneration = false) {
    const agent = await tx.doc(AgentDoc, id);
    const provider = agent.model?.provider, modelId = agent.model?.modelId, effort = agent.thinkingLevel;
    if (change)
        await configure(tx, id, change);
    const model = agent.model && models?.getModel(agent.model.provider, agent.model.modelId);
    // ACP validates effort against the live peer at dispatch (§11.2).
    if (model && !isAcpModel(model) && agent.thinkingLevel !== undefined) {
        const level = clampThinkingLevel(model, agent.thinkingLevel);
        if (level !== agent.thinkingLevel)
            await configure(tx, id, { thinkingLevel: level });
    }
    const state = await tx.doc(ActorState, id);
    state.configGeneration ??= 0;
    if (forceGeneration || provider !== agent.model?.provider || modelId !== agent.model?.modelId ||
        effort !== agent.thinkingLevel)
        state.configGeneration++;
    if (!state.id)
        return model;
    if (agent.model)
        state.model = { ...agent.model };
    else
        delete state.model;
    if (agent.thinkingLevel)
        state.thinkingLevel = agent.thinkingLevel;
    else
        delete state.thinkingLevel;
    if (listed !== false) {
        const { byId } = await tx.doc(Actors);
        const key = "actor:" + state.id;
        if (listed || byId[key]?.conversationId === id)
            byId[key] = actorSummary(state, id);
    }
    return model;
}
// A provider fallback belongs to the same temporary choice. Carry forward
// only a still-current restoration so an intervening durable choice wins.
export async function configureFallback(models, tx, id, model) {
    const state = await tx.doc(ActorState, id);
    const saved = state.restoreDefault;
    const carry = saved && saved.generation === state.configGeneration;
    await configureSeat(models, tx, id, { model });
    if (carry)
        saved.generation = state.configGeneration;
    (await tx.doc(ProviderDoc, id)).sessionId = ProviderDoc.definition.initial().sessionId;
}
// An explicit, run-only swap keeps the original default across successive
// changes. A later durable configuration always wins over a deferred restore.
export async function restoreSeatDefault(tx, id, failedInputs) {
    const state = await tx.doc(ActorState, id);
    const saved = state.restoreDefault;
    if (!saved || (failedInputs && saved.submissionId !== undefined && !failedInputs.has(saved.submissionId)))
        return;
    if (saved.generation === state.configGeneration) {
        if (saved.sampling)
            state.sampling = { ...saved.sampling };
        else
            delete state.sampling;
        await configureSeat(undefined, tx, id, {
            model: saved.model ? { ...saved.model } : null, thinkingLevel: saved.thinkingLevel ?? null,
        }, undefined, true);
        (await tx.doc(ProviderDoc, id)).sessionId = ProviderDoc.definition.initial().sessionId;
    }
    delete state.restoreDefault;
}
//# sourceMappingURL=state.js.map