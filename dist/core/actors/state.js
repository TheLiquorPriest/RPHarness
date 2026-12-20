import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { AgentDoc, configure, defineDoc } from "@earendil-works/pi-durable";
export const Actors = defineDoc({
    kind: "rph.actors", version: 1, scope: "session", initial: () => ({ byId: {} }), checkpointWhen: () => true,
});
export const ActorState = defineDoc({
    version: 1, scope: "conversation", history: "latest", fork: "initial", checkpointWhen: () => true,
    kind: "rph.actor.state", initial: () => ({ id: "", name: "", standing: false, stretch: 0 }),
});
export function isActorToolMap(tools) {
    return !!tools && !Array.isArray(tools) && !Array.isArray(tools.remove);
}
export function actorSummary(state, conversationId) {
    const { id, role, name, standing, model, thinkingLevel, sampling, limits } = state;
    return { id, name, conversationId, standing,
        ...(role && { role }), ...(model && { model }), ...(thinkingLevel && { thinkingLevel }),
        ...(sampling && { sampling }), ...(limits && { limits }) };
}
// Only registration may add a roster entry. Configuring a helper or a
// conversation replaced by a fork must never promote it to a named seat.
export async function configureSeat(models, tx, id, change, listed) {
    if (change)
        await configure(tx, id, change);
    const agent = await tx.doc(AgentDoc, id);
    const model = agent.model && models?.getModel(agent.model.provider, agent.model.modelId);
    if (model && agent.thinkingLevel !== undefined) {
        const level = clampThinkingLevel(model, agent.thinkingLevel);
        if (level !== agent.thinkingLevel)
            await configure(tx, id, { thinkingLevel: level });
    }
    const state = await tx.doc(ActorState, id);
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
//# sourceMappingURL=state.js.map